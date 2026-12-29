// Manual, per-slot cosmetic filtering for the expired-trial preview.
(() => {
    if (window !== top || chrome.extension.inIncognitoContext) return;
    const lifetime = new AbortController();
    const text = key => chrome.i18n.getMessage(key);
    const onSite = host => location.hostname === host || location.hostname.endsWith('.' + host);
    const cnn = onSite('cnn.com');
    const fox = onSite('foxnews.com') || onSite('foxweather.com');
    const cbc = onSite('cbc.ca');
    const globalNews = onSite('globalnews.ca');
    const guardian = onSite('theguardian.com');
    // Display-ad containers from the bundled cosmetic rules. Leave wallpaper
    // and native-content formats alone when matching CBC's CSS modules.
    const cbcDisplay = '.ad-risingstar-container,div:is([class^="adContainer-"],[class*=" adContainer-"]):is(' +
        '[class*="intercept-"],[class*="bigbox-"],[class*="risingstar-"],[class*="in-read-"],[class*="load-more-"])';
    const publisherSelectors = [
        '.trc_rbox .videoCube.syndicatedItem',
        ...(cnn ? ['.ad-slot[data-ad-label-text]'] : []),
        ...(fox ? ['.ad-container[class*="ad-h-" i][class*="ad-w-" i]'] : []),
        ...(cbc ? [cbcDisplay] : []),
        ...(globalNews ? ['.c-ad'] : []),
        ...(guardian ? ['.top-fronts-banner-ad-container'] : []),
    ].join(',');
    const namedGoogleSlot = 'div[id^="div-gpt-ad-"],div[id^="dfp-ad-"]';
    const googleSlot = 'ins.adsbygoogle[data-ad-slot],ins.adsbygoogle[data-ad-status],div[data-google-query-id],' + namedGoogleSlot;
    const frames = 'iframe[id^="google_ads_iframe_"],iframe[id^="aswift_"],iframe[src*="doubleclick.net/"],iframe[src*="googlesyndication.com/"],iframe[src*="adnxs.com/"]';
    const publisherPlacement = cnn ? '.ad[id^="ad_"]' : fox ? '.ad.gam[id]' :
        globalNews ? '.c-ad__unit' : guardian ? '.js-ad-slot' : cbc ? googleSlot : '';
    const baseCandidates = [publisherSelectors, googleSlot, frames].join(',') +
        (publisherPlacement && !cbc ? ',:is(' + publisherSelectors + ') ' + publisherPlacement : '');
    let cosmeticSlots = '';
    let candidates = baseCandidates;
    const excluded = 'dialog,nav,form,video,[role="dialog"],[inert],' +
        '[contenteditable="true" i],[contenteditable=""],[contenteditable="plaintext-only" i]';
    const preview = 'data-talon-banner-preview';
    const entries = new Map();
    const controls = new WeakMap();
    const sheet = new CSSStyleSheet();
    const hiddenAttr = 'data-talon-banner-collapsed';
    const layout = new CSSStyleSheet();
    // Only provide a containing block when the publisher has no positioning
    // rule. A media query or a later class change must still be able to pin
    // the slot. Removing the control also removes this default.
    const anchors = new CSSStyleSheet();
    anchors.replaceSync(':where(:has(> [' + preview + '][data-talon-external-row])) { position: relative; }');
    const reducedShelf = '.article-list.small-shelf:has(> article[' + hiddenAttr + ']):not(:has(> article:nth-of-type(4)))';
    layout.replaceSync('[' + hiddenAttr + '] { display: none !important; }' +
        '[data-talon-hide-status] { position:absolute!important; width:1px!important; height:1px!important; overflow:hidden!important; clip-path:inset(50%)!important; }' +
        (cnn ? '.header__wrapper-outer:has(.ad-slot-header__wrapper[' + hiddenAttr + ']) { min-height: 0 !important; }' : '') +
        // The shelf also creates a decorative grid item. Limit the remaining
        // story tracks to two across and let them stack at narrow widths.
        (fox ? reducedShelf + ' { grid-template-columns: repeat(auto-fit, minmax(min(100%, max(18rem, 40%)), 1fr)) !important; }' +
            reducedShelf + ' > .ad-container { grid-column: 1 / -1 !important; }' : ''));
    const widgetShells = new Map();
    const shellMarks = new Map();
    const hiddenIds = new Set();
    let hiddenReservations = new WeakMap();
    let cachedHides = new WeakSet();
    let suspended = false;
    let revision = 0;
    let enabled = false;
    let pendingEligibility;
    let offer;
    let offerEntry;
    let dismissOffer;
    const offerFadeMs = 300;
    let stopActivationTimer;
    let disposeReview;
    const controlEvents = ['click','auxclick','dblclick','keydown','keyup',
        'pointerdown','pointerup','mousedown','mouseup','touchstart','touchend'];
    let focusMarker;
    let policyTimer;

    function retire() {
        if (lifetime.signal.aborted) return;
        lifetime.abort();
        ++revision;
        enabled = false;
        clearTimeout(policyTimer);
        clearPreview();
    }
    function hasContext() {
        if (lifetime.signal.aborted) return false;
        if (chrome.runtime?.id) return true;
        retire();
        return false;
    }
    async function send(request) {
        if (!hasContext()) return null;
        try {
            return await chrome.runtime.sendMessage(request);
        } catch (error) {
            // Reloading an unpacked extension can throw synchronously from an
            // old document, before sendMessage even returns a Promise.
            if (!chrome.runtime?.id || /extension context invalidated/i.test(error?.message)) retire();
            return null;
        }
    }

    function isAdFrame(frame) {
        if (frame.closest(googleSlot) && /^(?:google_ads_iframe_|aswift_)/.test(frame.id)) return true;
        try {
            const url = new URL(frame.getAttribute('src') || '', location.href);
            return /^https?:$/.test(url.protocol) &&
                /(^|\.)(doubleclick\.net|googlesyndication\.com|adnxs\.com)$/.test(url.hostname) &&
                /^\/(?:pagead\/|gampad\/|safeframe\/|simgad\/|ttj(?:\/|$)|ifrm(?:\/|$))/.test(url.pathname);
        } catch { return false; }
    }
    // A third-party frame can share a parent with an article, form or other embed.
    // Only promote a generic wrapper if every visible-content branch is ad-owned.
    function isAdLabel(node) {
        // A CBC label can include the publisher's own Report button.
        // Do not absorb an arbitrary sibling link or control into the ad.
        if (cbc && node.matches('.ad-label-wrapper') &&
            node.childElementCount === 1 && node.firstElementChild.matches('button') &&
            !node.firstElementChild.childElementCount &&
            /^advertisement\s+report$/i.test(node.textContent.trim())) return true;
        return node.matches('.ad-label,.advertisement-label,.ad-slot__label,p,span,small') && !node.childElementCount &&
            !node.matches('[role],[tabindex],[contenteditable],[onclick],a,button') && /^(?:ad|advertisement)s?$/i.test(node.textContent.trim());
    }
    // A rich-media ad can render beside its delivery iframe inside the same
    // provider-owned container. Match the frame/container pair before treating
    // that subtree as a creative; keep checking the slot's other children.
    function isCreativeContainer(node) {
        if (!node.matches('div[id^="google_ads_iframe_"][id$="__container__"]') ||
            !node.closest(googleSlot)) return false;
        return [...node.children].some(frame => frame.localName === 'iframe' &&
            frame.id + '__container__' === node.id);
    }
    function adOnly(node, depth = 0, single = false) {
        if (depth > 5) return false;
        let branches = 0;
        for (const child of node.childNodes) {
            if (child.nodeType === Node.TEXT_NODE && child.textContent.trim()) return false;
            if (child.nodeType !== Node.ELEMENT_NODE || child.hasAttribute(preview) ||
                child.matches('script,style,noscript,link')) continue;
            if (isAdLabel(child)) continue;
            if (single && ++branches > 1) return false;
            if (child.matches('iframe') && isAdFrame(child)) continue;
            if (isCreativeContainer(child)) continue;
            if (child.matches('div,ins') && ((single && !child.matches('[role],[tabindex],[contenteditable]')) || child.matches(googleSlot) ||
                child.matches('[id^="google_ads_iframe_"],[id^="aswift_"]') ||
                child.querySelector(frames)) && adOnly(child, depth + 1, single)) continue;
            return false;
        }
        return true;
    }
    function identify(node) {
        if (!node.isConnected || node.isContentEditable || node.closest(excluded)) return;
        const publisher = (cbc && node.closest('.ad-risingstar-container')) || node.closest(publisherSelectors);
        if (publisher && (cbc || globalNews || guardian) && !publisher.matches('.videoCube')) {
            // Keep ownership on the inner slot even if the reservation is
            // initially empty around it. A later sibling must stay usable.
            const inner = node.closest(publisherPlacement) || publisher.querySelector(publisherPlacement);
            if (inner && publisher.contains(inner) && !inner.closest(excluded) &&
                adOnly(inner, 0, true)) return inner;
            if (!inner && cbc && adOnly(publisher, 0, true)) return publisher;
        } else if (publisher && (cnn || fox) && !publisher.matches('.videoCube')) {
            // These layout wrappers may gain an article beside the ad.
            // Track the inner placement so reservedShell can release the
            // surrounding space as soon as it contains other content.
            const inner = node.closest(publisherPlacement) || publisher.querySelector(publisherPlacement);
            if (inner && publisher.contains(inner) && !inner.closest(excluded) &&
                adOnly(inner, 0, true)) return inner;
            if (!inner && fox && adOnly(publisher, 0, true)) return publisher;
        } else if (publisher) return publisher;
        // A paid rule identifies a potential ad container. Require one
        // ad-owned branch (or an empty reservation) before offering a button.
        let paidSlot;
        for (let box = cosmeticSlots && node.closest(cosmeticSlots); box; box = box.parentElement?.closest(cosmeticSlots)) {
            if (box.matches('div,aside,ins,li,section') && adOnly(box, 0, true)) paidSlot = box;
        }
        if (paidSlot) return paidSlot;
        if (node.matches('iframe') && !isAdFrame(node)) return;
        let tagged = node.closest(googleSlot);
        if (tagged && adOnly(tagged)) {
            for (let outer = tagged.parentElement?.closest(googleSlot); outer && adOnly(outer);
                outer = outer.parentElement?.closest(googleSlot)) tagged = outer;
            return tagged;
        }
        if (node.matches('iframe') && node.parentElement?.matches('div,ins') &&
            adOnly(node.parentElement)) return node.parentElement;
    }
    function incidental(node) {
        return node === focusMarker || node === offer || controls.has(node) ||
            node.nodeType === Node.COMMENT_NODE ||
            (node.nodeType === Node.TEXT_NODE && !node.textContent.trim()) ||
            (node.nodeType === Node.ELEMENT_NODE && (node.matches('script,style,noscript,link') ||
                isAdLabel(node)));
    }
    function isReservationLabel(node) {
        // Ignore an ad's own noninteractive feedback only when climbing
        // from a confirmed slot. It cannot qualify an outer box as a
        // second placement or authorize hiding a standalone control.
        if (node.nodeType !== Node.ELEMENT_NODE || !node.matches('div,span,p,small') ||
            !node.matches('.ad-feedback-link-container,.ad-feedback,.ad-label,.advertisement-label,.ad-slot__label,.ads__title') ||
            node.matches('[role],[tabindex],[contenteditable],[onclick]') ||
            node.querySelector(':not(div,span,small),[role],[tabindex],[contenteditable],[onclick]')) return false;
        return /^(?:(?:ad|advertisement)s?(?:\s+feedback)?)?$/i.test(node.textContent.trim());
    }
    function reservationSelector(forControl = false) {
        return '.ad-wrapper,.ad-wrap,.ad-container,.ad-shell,.ad-slot,.ad-slot-container,.advertisement,.zone__ads,.container__ads,.pre-content,.freestar-ads' +
            ',div:is([class$="banner-ad-container"],[class*="banner-ad-container "])' +
            (cnn ? ',.ad-slot-header__container,.ad-slot-header,.ad-slot-header__wrapper' : '') +
            (cbc ? ',.sectionContainer-main,.sectionContainer-wrapper,section.sectionContainer' : '') +
            (globalNews ? ',.c-posts__ad,.l-headerAd,.l-section__widget' + (forControl ? '' : ',.c-ad') : '') +
            (cbc && !forControl ? ',' + cbcDisplay : '') +
            ',:is(div,aside,section,li,ins):is(' + self.talonAdReservationSelector + ')' +
            (cosmeticSlots ? ',:is(div,aside,ins,li,section):is(' + cosmeticSlots + ')' : '');
    }
    function reservedShell(slot, scope, hidden) {
        let shell = slot;
        const wrapper = reservationSelector();
        let branch = slot;
        let blocked = false;
        for (let parent = branch.parentElement; parent; parent = parent.parentElement) {
            // Follow the clicked slot through empty layout wrappers. The
            // automatic cleaner also recognizes names like rail-ad-slot.
            const layout = parent.matches('div,aside,section,li,ins');
            const interactive = layout && parent.matches('[tabindex],[contenteditable],[onclick],[role="button"],[role="link"]');
            const reservation = parent.matches(wrapper) || (layout && (
                parent.matches('[data-ad],[data-ad-client],[data-advertisement],[data-ad-container]') ||
                /(?:^|[\s_-])(?:ad[-_](?:slot|shell|container|wrapper|wrap)|advertisement|advert[-_]container)(?:$|[\s_-])/i
                    .test(parent.id + ' ' + parent.className)
            ));
            if (!reservation && !parent.matches('div')) break;
            blocked ||= interactive || ![...parent.childNodes].every(node =>
                node === branch || hidden?.has(node) || incidental(node) || isReservationLabel(node));
            if (blocked) {
                // A live feedback action can predate the hide. Watch the
                // nearest affected ad wrapper but never collapse through
                // that action. A later mutation must pass the full check.
                if (!scope) break;
                if (reservation) {
                    scope.reservation = parent;
                    break;
                }
                continue;
            }
            branch = parent;
            if (reservation) shell = parent;
        }
        return shell;
    }
    function offsetPlacement(style) {
        return style.position === 'relative' &&
            [style.top, style.bottom, style.left, style.right].some(value => parseFloat(value));
    }
    // Placement uses the store's ad reservation. Keep this independent
    // of the wider search for empty space after a manual hide.
    function controlAnchor(slot) {
        const publisher = (cbc && slot.closest('.ad-risingstar-container')) || slot.closest(publisherSelectors);
        // A publisher can add another independent placement to the same
        // reservation. Keep each button beside the ad it actually hides.
        const shared = publisher && publisher !== slot && publisherPlacement &&
            [...publisher.querySelectorAll(publisherPlacement)].some(other =>
                !slot.contains(other) && !other.contains(slot));
        let shell = publisher && !shared && !publisher.querySelector('article,nav,form,video,h1,h2,h3,h4,h5,h6,[role="heading"]')
            ? publisher : slot;
        const wrapper = reservationSelector(true);
        let branch = shell;
        for (let parent = branch.parentElement; parent; parent = parent.parentElement) {
            const reservation = parent.matches(wrapper);
            if (!reservation && !parent.matches('div:not([class]):not([id])') &&
                !(parent.matches('div') && parent.parentElement?.closest(wrapper))) break;
            if (![...parent.childNodes].every(node => node === branch || incidental(node))) break;
            branch = parent;
            if (reservation) shell = parent;
        }
        // A zero-size reservation can't host a row. A visible inner
        // placement can still host its own store control.
        return shell !== slot && (shell.offsetWidth < 36 || shell.offsetHeight < 24) ? slot : shell;
    }
    // cloneNode copies inline spacing and the empty host, but not the
    // closed shadow root. Restore the publisher's declarations on copies
    // before measuring them, even if the original slot is gone.
    const spaceAttr = 'data-talon-banner-space';
    const adjusted = new WeakMap();
    function restoreStyle(node, prop, [value, original, priority]) {
        if (node.style.getPropertyValue(prop) !== value || node.style.getPropertyPriority(prop) !== 'important') return;
        if (original) node.style.setProperty(prop, original, priority);
        else node.style.removeProperty(prop);
    }
    function setStyle(node, prop, value) {
        const styles = adjusted.get(node) || {};
        const previous = [value, node.style.getPropertyValue(prop), node.style.getPropertyPriority(prop)];
        styles[prop] = previous;
        adjusted.set(node, styles);
        node.setAttribute(spaceAttr, JSON.stringify(styles));
        node.style.setProperty(prop, value, 'important');
        return () => {
            if (styles[prop] !== previous) return;
            restoreStyle(node, prop, previous);
            delete styles[prop];
            if (Object.keys(styles).length) node.setAttribute(spaceAttr, JSON.stringify(styles));
            else {
                adjusted.delete(node);
                node.removeAttribute(spaceAttr);
            }
        };
    }
    function cleanCopy(node) {
        if (node.hasAttribute(preview)) {
            if (!controls.has(node) && !node.hasChildNodes() &&
                node.matches('div[role="region"][aria-label="Talon Defender"]')) node.remove();
            return;
        }
        if (!node.hasAttribute(spaceAttr) || adjusted.has(node)) return;
        let styles;
        try { styles = JSON.parse(node.getAttribute(spaceAttr)); } catch { return; }
        for (const prop of ['margin-top','position','min-height']) {
            const saved = styles?.[prop];
            if (Array.isArray(saved) && saved.length === 3 && saved.every(v => typeof v === 'string')) {
                restoreStyle(node, prop, saved);
            }
        }
        node.removeAttribute(spaceAttr);
    }
    function releaseShell(shell, previous = shell.getAttribute(hiddenAttr)) {
        shell.removeAttribute(hiddenAttr);
        if (previous === null || shell.style.display !== 'none' || shell.style.getPropertyPriority('display') !== 'important') return;
        const suffix = ' !important';
        const important = previous.endsWith(suffix);
        shell.style.setProperty('display', important ? previous.slice(0, -suffix.length) : previous, important ? 'important' : '');
    }
    function markShell(shell, reservation = shell) {
        let mark = shellMarks.get(shell);
        if (!mark) {
            // A publisher may clone the marked shell, including our inline
            // override. Keep the original display declaration with the marker.
            let previousDisplay = shell.getAttribute(hiddenAttr);
            function enforce() {
                if (!document.adoptedStyleSheets.includes(layout)) document.adoptedStyleSheets.push(layout);
                if (!shell.hasAttribute(hiddenAttr)) shell.setAttribute(hiddenAttr, previousDisplay || '');
                const display = shell.style.getPropertyValue('display');
                const priority = shell.style.getPropertyPriority('display');
                if (display !== 'none' || priority !== 'important') {
                    previousDisplay = null;
                    if (priority === 'important' || getComputedStyle(shell).display !== 'none') {
                        previousDisplay = display + (priority ? ' !important' : '');
                        shell.style.setProperty('display', 'none', 'important');
                    }
                } else if (previousDisplay === null) {
                    // The publisher had already hidden this element.
                    previousDisplay = 'none !important';
                }
                if (shell.getAttribute(hiddenAttr) !== (previousDisplay || '')) shell.setAttribute(hiddenAttr, previousDisplay || '');
            }
            enforce();
            // A publisher may also observe and rewrite this style. Coalesce
            // repairs before paint instead of trading mutations in a microtask loop.
            let repairFrame;
            const observer = new MutationObserver(() => {
                if (repairFrame !== undefined) return;
                repairFrame = requestAnimationFrame(() => {
                    repairFrame = undefined;
                    enforce();
                });
            });
            observer.observe(shell, { attributes: true, attributeFilter: [hiddenAttr, 'style'] });
            // A publisher can edit a label in place or turn it into a control.
            // Keep watching the original reservation if a new action made
            // us retreat to just the slot. Removing that action can leave
            // the same empty space behind again.
            const content = new MutationObserver(() => {
                if (timer === undefined && hasContext()) timer = setTimeout(reconcile, 70);
            });
            content.observe(reservation, { subtree: true, characterData: true,
                attributeFilter: ['role', 'tabindex', 'contenteditable', 'onclick', 'class'] });
            mark = {
                owners: 0, enforce,
                release() {
                    observer.disconnect();
                    content.disconnect();
                    cancelAnimationFrame(repairFrame);
                    releaseShell(shell, previousDisplay);
                },
            };
            shellMarks.set(shell, mark);
        }
        ++mark.owners;
        return () => {
            if (--mark.owners) return;
            mark.release();
            shellMarks.delete(shell);
        };
    }
    function slotId(slot) {
        if (slot.matches(namedGoogleSlot) || (cnn && slot.matches('.ad[id^="ad_"]')) ||
            (fox && slot.matches('.ad.gam[id]'))) return slot.id;
        if (cnn && slot.matches('.ad-slot')) return slot.querySelector('.ad[id^="ad_"]')?.id;
        if (fox && slot.matches('.ad-container')) return slot.querySelector(':scope > .ad.gam[id]')?.id;
    }
    function collapse(entry) {
        const scope = {};
        const shell = reservedShell(entry.slot, scope);
        const target = scope.reservation || shell;
        const reservation = entry.reservation?.contains(target) ? entry.reservation : target;
        if (entry.shell === shell && entry.reservation === reservation) return;
        entry.undoCollapse?.();
        entry.shell = shell;
        entry.reservation = reservation;
        entry.undoCollapse = markShell(shell, reservation);
        hiddenReservations.set(shell, entry.slot);
    }
    // Publisher stories need not use the recommendation provider's tile
    // class. Only cross plain layout branches leading to ads we actually hid.
    function hiddenTilesOnly(node, depth = 0) {
        if (depth > 10 || node.matches('[role],[tabindex],[contenteditable]')) return false;
        let found = false;
        for (const child of node.childNodes) {
            if (incidental(child)) continue;
            if (child.nodeType !== Node.ELEMENT_NODE) return false;
            if (child.matches('.videoCube')) {
                if (!child.matches('.syndicatedItem') || !entries.get(child)?.hidden) return false;
            } else if (!child.matches('div,section,ul,li') || !hiddenTilesOnly(child, depth + 1)) {
                return false;
            }
            found = true;
        }
        return found;
    }
    // Keep a mixed recommendation row until its remaining content has gone.
    function updateWidgets() {
        const widgets = new Set();
        for (const {slot, hidden} of entries.values()) {
            if (hidden && slot.matches('.videoCube.syndicatedItem')) {
                const widget = slot.closest('.trc_rbox.trc-content-sponsored');
                if (widget) widgets.add(widget);
            }
        }
        const needed = new Set();
        // A second hidden placement is still a child of the shared box.
        // Keep each individual mark so either can release independently
        // when the publisher inserts a link or replaces a creative.
        const hidden = new Set();
        for (const entry of entries.values()) {
            if (entry.hidden && entry.shell && !entry.slot.matches('.videoCube')) hidden.add(entry.shell);
        }
        if (hidden.size > 1) {
            for (const shell of hidden) {
                const outer = reservedShell(shell, undefined, hidden);
                if (outer !== shell) needed.add(outer);
            }
        }
        for (const widget of widgets) {
            if (!hiddenTilesOnly(widget)) continue;
            let shell = widget;
            while (shell.parentElement) {
                const parent = shell.parentElement;
                if (parent.matches('[role],[tabindex],[contenteditable]')) break;
                const siblings = [...parent.childNodes].filter(node => node !== shell && !incidental(node));
                if (siblings.some(node => node.nodeType !== Node.ELEMENT_NODE)) break;
                if (parent.matches('.trc_rbox_container,.trc_related_container,.vendor-unit.taboola-unit') ||
                    (parent.matches('div:not([class])') && parent.closest('.trc_rbox_container'))) {
                    if (siblings.length) break;
                } else if (fox && parent.matches('.vendor') && shell.matches('.vendor-unit.taboola-unit')) {
                    if (siblings.some(el => !el.matches('.vendor-unit.taboola-unit') || getComputedStyle(el).display !== 'none')) break;
                } else if (!(fox && parent.matches('article') && shell.matches('.vendor') && !siblings.length)) break;
                shell = parent;
            }
            needed.add(shell);
        }
        for (const [shell, undo] of widgetShells) {
            if (needed.has(shell)) continue;
            undo();
            widgetShells.delete(shell);
        }
        for (const shell of needed) {
            if (!widgetShells.has(shell)) widgetShells.set(shell, markShell(shell));
        }
    }
    function makeHost(attr) {
        const host = document.createElement('div');
        host.setAttribute(attr, '');
        host.setAttribute('role', 'region');
        host.setAttribute('aria-label', 'Talon Defender');
        const shadow = host.attachShadow({ mode: 'closed' });
        shadow.adoptedStyleSheets = [sheet];
        return { host, shadow };
    }
    function closeOffer(reason = 'interrupted') {
        stopActivationTimer?.();
        stopActivationTimer = undefined;
        disposeReview?.(reason);
        disposeReview = undefined;
        offer?.remove();
        offer = undefined;
        offerEntry = undefined;
        dismissOffer = undefined;
    }
    function hiddenBoundary(entry) {
        let target = entry.shell;
        for (let outer = target.parentElement?.closest('[' + hiddenAttr + ']'); outer;
            outer = target.parentElement?.closest('[' + hiddenAttr + ']')) target = outer;
        return target;
    }
    function placeOffer() {
        if (!offer) return;
        if (!offerEntry.slot.isConnected || entries.get(offerEntry.slot) !== offerEntry) {
            closeOffer();
            return;
        }
        // A fixed placement can be thousands of pixels from its position
        // in document order. Keep the message on the edge the viewer used.
        if (offerEntry.edge) {
            if (offer.parentElement !== document.body) document.body.append(offer);
            return;
        }
        let anchor = hiddenBoundary(offerEntry);
        // A mixed Taboola strip floats its tiles inside a clipped negative
        // gutter. Put feedback at the edge of that strip, clear of its tiles.
        if (offerEntry.slot.matches('.videoCube.syndicatedItem')) {
            anchor = anchor.closest('.trc_rbox_container') || anchor.closest('.trc_rbox') || anchor;
        }
        // Avoid nesting checkout or dismissal inside a publisher link.
        for (let parent = anchor.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
            if (parent.matches('a,button,label,[role="link"],[role="button"],[onclick]')) anchor = parent;
        }
        if (offer.nextElementSibling !== anchor) anchor.before(offer);
    }
    function makeLogo() {
        const logo = document.createElement('img');
        logo.src = chrome.runtime.getURL('icons/icon128.png');
        logo.alt = '';
        return logo;
    }
    function startActivationTimer(host, shadow, dismiss) {
        let remaining = 8000, started, timer;
        const paused = () => document.hidden || host.matches(':hover') || shadow.activeElement;
        const pause = () => {
            if (timer === undefined) return;
            clearTimeout(timer);
            timer = undefined;
            remaining = Math.max(0, remaining - (performance.now() - started));
            // A viewer can still reach the link during the fade.
            host.removeAttribute('data-talon-fading');
        };
        const fade = () => {
            if (offer !== host) return;
            if (paused()) return pause();
            if (matchMedia('(prefers-reduced-motion: reduce)').matches) return dismiss();
            host.setAttribute('data-talon-fading', '');
            timer = setTimeout(() => paused() ? pause() : dismiss(), offerFadeMs);
        };
        const resume = () => {
            if (offer !== host || timer !== undefined || paused()) return;
            started = performance.now();
            timer = setTimeout(fade, remaining);
        };
        const visibility = () => document.hidden ? pause() : resume();
        host.addEventListener('pointerenter', pause);
        host.addEventListener('pointerleave', resume);
        shadow.addEventListener('focusin', pause);
        shadow.addEventListener('focusout', () => queueMicrotask(resume));
        document.addEventListener('visibilitychange', visibility);
        resume();
        return () => {
            clearTimeout(timer);
            document.removeEventListener('visibilitychange', visibility);
        };
    }
    function showOffer(entry, fromKeyboard) {
        closeOffer();
        const { host, shadow } = makeHost('data-talon-banner-offer');
        const message = document.createElement('p');
        const lead = document.createElement('strong');
        lead.textContent = text('bannerAdHidden');
        const checkout = document.createElement('a');
        const lang = (chrome.i18n.getUILanguage?.() || 'en').toLowerCase().split(/[-_]/)[0];
        const language = /^(nb|nn)$/.test(lang) ? 'no' :
            ['da','de','en','es','fi','fr','it','ja','ko','nl','no','sv'].includes(lang) ? lang : 'en';
        checkout.href = 'https://talondefender.com/' + language + '/trial-expired/?source=banner_expired_overlay';
        checkout.target = '_blank';
        checkout.rel = 'noopener noreferrer';
        checkout.textContent = text('bannerPreviewActivate');
        // The translator chooses the link's position and surrounding punctuation.
        const [before, after] = text('bannerPreviewMessage').split('{link}');
        message.append(lead, ' ', before, checkout, after);
        const dismiss = document.createElement('button');
        dismiss.type = 'button';
        dismiss.className = 'dismiss';
        dismiss.textContent = '×';
        dismiss.setAttribute('aria-label', text('bannerPreviewDismiss'));
        if (entry.edge) host.setAttribute('data-talon-edge', entry.edge);
        shadow.append(makeLogo(), message, dismiss);
        offer = host;
        offerEntry = entry;
        placeOffer();
        const dismissHere = () => {
            if (offer !== host) return;
            const focused = document.activeElement === host;
            closeOffer();
            if (focused && focusMarker?.isConnected) focusMarker.focus({ preventScroll: true });
        };
        // Contain bubbling events even when the host is removed by the
        // dismissal. Preserve the checkout link's own browser activation.
        for (const type of ['pointerdown','pointerup','mousedown','mouseup','touchstart','touchend',
            'click','auxclick','dblclick','keydown','keyup','keypress']) {
            shadow.addEventListener(type, event => event.stopPropagation());
        }
        // From outside the closed shadow tree event.target is the host.
        // Resolve the actual button here, keeping native checkout activation.
        dismissOffer = event => {
            const target = event.detail === 0 ? shadow.activeElement :
                shadow.elementFromPoint(event.clientX, event.clientY);
            if (target !== dismiss) return;
            event.preventDefault();
            dismissHere();
        };
        shadow.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            dismissHere();
        });
        if (fromKeyboard && document.activeElement === focusMarker) {
            message.tabIndex = -1;
            message.focus({ preventScroll: true });
        }
        if (offer === host) stopActivationTimer = startActivationTimer(host, shadow, dismissHere);
    }
    function showBannerReview(entry, fromKeyboard, token) {
        closeOffer();
        const sendReview = action => send({ what: 'bannerReview', action, token });
        const { host, shadow } = makeHost('data-talon-banner-offer');
        host.setAttribute('data-talon-banner-review', '');
        if (entry.edge) host.setAttribute('data-talon-edge', entry.edge);
        const body = document.createElement('div');
        const message = document.createElement('p');
        const lead = document.createElement('strong');
        lead.textContent = text('bannerAdHidden');
        const question = text('youtubeReviewQuestion');
        message.append(lead, ' ', question);
        message.setAttribute('role', 'status');
        const row = document.createElement('div');
        row.className = 'review-actions';
        row.setAttribute('role', 'group');
        row.setAttribute('aria-label', question);
        const button = (label, action) => {
            const node = document.createElement('button');
            node.type = 'button';
            node.textContent = label;
            node.dataset.action = action;
            return node;
        };
        const dismiss = button('×', 'close');
        dismiss.className = 'dismiss';
        dismiss.setAttribute('aria-label', text('youtubeReviewDismiss'));
        const stars = [];
        const highlight = score => stars.forEach((star, index) => {
            star.textContent = index < score ? '★' : '☆';
        });
        for (let score = 1; score <= 5; score++) {
            const star = button('☆', score >= 4 ? 'store' : 'rate');
            star.setAttribute('aria-label', text('popupReviewStarAria').replace('{rating}', String(score)));
            star.addEventListener('focus', () => highlight(score));
            star.addEventListener('blur', () => highlight(0));
            star.addEventListener('pointerenter', () => highlight(score));
            stars.push(star);
            row.append(star);
        }
        row.addEventListener('pointerleave', () => highlight(0));
        const later = button(text('youtubeReviewLater'), 'later');
        row.append(later);
        body.append(message, row);
        shadow.append(makeLogo(), body, dismiss);
        offer = host;
        offerEntry = entry;
        placeOffer();
        const reachable = () => host.isConnected && !document.hidden && enabled &&
            [...stars, later, dismiss].every(node => {
                const r = node.getBoundingClientRect();
                return r.width && r.height &&
                    document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === host;
            });
        if (!reachable()) {
            closeOffer();
            void sendReview('release');
            return;
        }
        let remaining = 8000, started, timer, settled = false;
        const pause = () => {
            if (timer === undefined || settled) return;
            clearTimeout(timer);
            remaining -= performance.now() - started;
            timer = undefined;
        };
        const finish = action => {
            if (offer !== host || settled) return;
            settled = true;
            clearTimeout(timer);
            void sendReview(action);
            const focused = document.activeElement === host;
            if (focused && focusMarker?.isConnected) focusMarker.focus({ preventScroll: true });
            if (action === 'rate' || action === 'store') {
                disposeReview.responding = true;
                message.textContent = text('popupReviewThanks');
                row.remove();
                dismiss.remove();
                timer = setTimeout(() => { if (offer === host) closeOffer(); }, 1300);
            } else closeOffer();
        };
        const resume = () => {
            if (offer !== host || settled || timer !== undefined || host.matches(':hover') || shadow.activeElement) return;
            started = performance.now();
            timer = setTimeout(() => finish(reachable() ? 'ignored' : 'interrupted'), remaining);
        };
        disposeReview = reason => {
            clearTimeout(timer);
            if (!settled) void sendReview(reason);
        };
        // activateControl receives the trusted click before publisher capture
        // listeners. Resolve the real target inside our closed shadow tree.
        dismissOffer = event => {
            const target = event.detail === 0 ? shadow.activeElement :
                shadow.elementFromPoint(event.clientX, event.clientY);
            if (!target?.dataset.action) return;
            event.preventDefault();
            finish(target.dataset.action);
        };
        shadow.addEventListener('keydown', event => {
            event.stopPropagation();
            if (event.isTrusted && event.key === 'Escape') {
                event.preventDefault();
                finish('close');
            }
        });
        for (const type of ['keyup', 'keypress']) shadow.addEventListener(type, event => event.stopPropagation());
        host.addEventListener('pointerenter', pause);
        host.addEventListener('pointerleave', resume);
        shadow.addEventListener('focusin', pause);
        shadow.addEventListener('focusout', () => queueMicrotask(resume));
        void sendReview('shown').then(receipt => {
            if (offer !== host || settled) return;
            if (!receipt?.shown) {
                settled = true;
                closeOffer();
                void sendReview('release');
                return;
            }
            if (fromKeyboard && document.activeElement === focusMarker) stars[0].focus({ preventScroll: true });
            resume();
        });
    }
    function removeControl(entry) {
        releaseControlSpace(entry);
        if (entry.host) controls.delete(entry.host);
        entry.host?.remove();
        entry.host = entry.button = undefined;
    }
    function releaseControlSpace(entry) {
        entry.restoreMargin?.();
        entry.restorePosition?.();
        entry.room?.undo();
        entry.restoreMargin = entry.restorePosition = entry.room = undefined;
        entry.rowMargin = undefined;
        entry.spaceAnchor = entry.spaceParent = undefined;
    }
    // A refresh can change the publisher's height while our previous
    // minimum still masks it. Ignore notifications from our own writes
    // until the slot or its constraint actually changes.
    function rowGeometry(node, anchor, host) {
        const slot = anchor.getBoundingClientRect();
        const room = node.getBoundingClientRect();
        return [slot.height, slot.bottom - room.top, room.height, room.width,
            node.computedStyleMap().get('height'), anchor.scrollHeight, host.offsetHeight].join('/');
    }
    function fitControlRow(entry) {
        const {spaceAnchor:anchor, spaceParent:parent, host} = entry;
        if (!parent) return;
        if (entry.room) {
            const {node, value, geometry, undo} = entry.room;
            if (node.style.minHeight === value && node.style.getPropertyPriority('min-height') === 'important' &&
                node.contains(anchor) && geometry === rowGeometry(node, anchor, host)) return;
            undo();
            entry.room = undefined;
        }
        const rect = anchor.getBoundingClientRect();
        const height = host.offsetHeight;
        const position = getComputedStyle(anchor).position;
        const inside = entry.placement === 'inside';
        let node = inside ? anchor : parent;
        let bottom = rect.bottom;
        if (inside) {
            // Fixed-size ads may clip the bottom of the creative after
            // their native flow gains a control. Include at most one row.
            bottom += Math.min(height, Math.max(0, anchor.scrollHeight - anchor.clientHeight));
        }
        while (node && node !== document.body && node.matches('main,div,aside,section,li,ins')) {
            const room = node.getBoundingClientRect();
            if (!room.height) return;
            const overflow = Math.ceil(bottom - room.bottom);
            if (overflow > 0) {
                // A small publisher offset can also push the ad over the
                // next story. Only absorb that offset in a dedicated box,
                // never for viewport pins or distant floating placements.
                if (overflow > height || (node !== anchor && position === 'absolute')) {
                    if (node !== parent || !(position === 'absolute' || entry.offset) ||
                        overflow > 2 * height || rect.top < room.top || rect.top > room.top + 3 * height ||
                        rect.right <= room.left || rect.left >= room.right ||
                        ![...parent.childNodes].every(child => child === anchor || incidental(child))) return;
                }
                const style = getComputedStyle(node);
                const padding = style.boxSizing === 'border-box' ? 0 :
                    parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) + room.height - node.clientHeight;
                const value = Math.ceil(room.height + overflow - padding) + 'px';
                const undo = setStyle(node, 'min-height', value);
                entry.room = {node, value, undo, geometry:rowGeometry(node, anchor, host)};
                return;
            }
            if (node === anchor) {
                if (position !== 'absolute') return;
            } else if (inside || node.children.length !== (node === host.parentElement ? 2 : 1)) return;
            node = node.parentElement;
        }
    }
    function belongs(slot) {
        if (identify(slot) === slot) return true;
        return [...slot.children].some(child => child.matches(frames) && identify(child) === slot);
    }
    // Some sponsored widgets consume clicks in the capture phase. Act only
    // when the event targets a live, extension-created closed shadow host.
    function activateControl(event) {
        if (!event.isTrusted) return;
        const entry = controls.get(event.target);
        const keyboard = event.type === 'keydown' || event.type === 'keyup';
        // Sponsor capture listeners run before the shadow tree. Intercept
        // only our live controls at the window, leaving default focus, link
        // activation and scrolling intact.
        if (offer && event.target === offer && !keyboard) {
            event.stopPropagation();
            if (event.type === 'click' && event.button === 0) dismissOffer?.(event);
            return;
        }
        if (!entry || entry.host !== event.target) return;
        if (!keyboard && event.type !== 'click') {
            // Preserve other window listeners, including pointer release.
            event.stopPropagation();
            return;
        }
        if (keyboard && event.key !== 'Enter' && event.key !== ' ') return;
        if (!keyboard && event.button !== 0) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (!keyboard || (!event.repeat && (event.key === 'Enter' ? event.type === 'keydown' : event.type === 'keyup'))) {
            void hide(entry, keyboard || event.detail === 0);
        }
    }
    async function hide(entry, fromKeyboard) {
        // The displayed control already has a policy decision. Only a change to
        // its eligibility needs to delay a click while the new decision arrives.
        while (pendingEligibility) await pendingEligibility;
        if (!hasContext() || !enabled || entry.hidden || !entry.host?.isConnected ||
            entries.get(entry.slot) !== entry || !belongs(entry.slot)) return;
        const restoreFocus = fromKeyboard && document.activeElement === entry.host;
        if (!canPresent(controlAnchor(entry.slot), entry.slot)) {
            removeControl(entry);
            return;
        }
        // Measure before the slot collapses. Never scroll the story to
        // reach the hidden slot when the user clicked a pinned control.
        for (let node = entry.slot; node && node !== document.body; node = node.parentElement) {
            const style = getComputedStyle(node);
            if (!['fixed','sticky','absolute'].includes(style.position) && !offsetPlacement(style)) continue;
            const rect = entry.host.getBoundingClientRect();
            entry.edge = rect.top + rect.height / 2 < window.innerHeight / 2 ? 'top' : 'bottom';
            break;
        }
        entry.hidden = true;
        unwatchVisibility(entry);
        removeControl(entry);
        collapse(entry);
        const id = slotId(entry.slot);
        if (id) hiddenIds.add(id);
        updateWidgets();
        // Hiding another ad is a deliberate move past the previous prompt.
        // Do not chase the viewer down the same page with another invitation.
        closeOffer('ignored');
        focusMarker?.remove();
        focusMarker = document.createElement('span');
        focusMarker.tabIndex = -1;
        focusMarker.setAttribute('data-talon-hide-status', '');
        focusMarker.textContent = text('bannerAdHidden');
        hiddenBoundary(entry).before(focusMarker);
        if (restoreFocus) focusMarker.focus({ preventScroll: true });
        const marker = focusMarker;
        const result = await send({ what: 'recordBannerManualHide' });
        if (result?.enabled === false && enabled && hasContext()) {
            void refresh(true);
            return;
        }
        if (!result?.offer && !result?.token) return;
        while (pendingEligibility) await pendingEligibility;
        if (hasContext() && enabled && marker === focusMarker && entry.slot.isConnected &&
            entries.get(entry.slot) === entry) {
            if (result.offer) showOffer(entry, restoreFocus);
            else showBannerReview(entry, restoreFocus, result.token);
        } else if (result.token) {
            void send({ what: 'bannerReview', action: 'release', token: result.token });
        }
    }
    function canPresent(anchor, slot) {
        const visible = {checkOpacity:true, checkVisibilityCSS:true};
        return anchor.isConnected && !slot.closest('[hidden],[aria-hidden="true"]') &&
            anchor.checkVisibility(visible) && getComputedStyle(anchor).pointerEvents !== 'none' &&
            (anchor === slot || slot.checkVisibility(visible) || getComputedStyle(slot).display === 'contents');
    }
    // Use normal document flow. In a grid or horizontal flex container,
    // the row belongs to the ad cell so it cannot take the next cell.
    function controlPlacement(anchor, slotStyle, width) {
        const parentStyle = getComputedStyle(anchor.parentElement);
        const inside = anchor.matches('.videoCube') || slotStyle.cssFloat !== 'none' ||
            slotStyle.display.startsWith('inline') || ['absolute','fixed'].includes(slotStyle.position) ||
            parentStyle.display.includes('grid') ||
            (parentStyle.display.includes('flex') && parentStyle.flexDirection.startsWith('row'));
        // A sibling would consume another grid/flex cell. Reserve the control's
        // row in the cell's outer margin so a fixed-size creative keeps its
        // original position inside the ad. Clipped widgets keep their own row.
        const externalRow = inside && !anchor.matches('.videoCube') && width >= 110 &&
            ['static','relative','sticky'].includes(slotStyle.position) && slotStyle.display !== 'inline' &&
            slotStyle.overflowX === 'visible' && slotStyle.overflowY === 'visible' &&
            !/(paint|strict|content)/.test(slotStyle.contain);
        return externalRow ? 'row' : inside ? 'inside' : 'before';
    }
    function refreshVisibility(entry) {
        if (entry.hidden || entries.get(entry.slot) !== entry) return;
        const anchor = controlAnchor(entry.slot);
        const style = getComputedStyle(anchor);
        if (anchor !== entry.anchor || entry.position !== style.position || entry.offset !== offsetPlacement(style) ||
            (entry.restoreMargin && anchor.style.marginTop !== entry.rowMargin) ||
            (entry.host && entry.placement !== controlPlacement(anchor, style, anchor.getBoundingClientRect().width))) {
            redraw(entry);
            return;
        }
        entry.presentable = canPresent(anchor, entry.slot);
        if (!entry.presentable) {
            if (entry.host) removeControl(entry);
        } else if (!entry.host) redraw(entry);
        else fitControlRow(entry);
    }
    const visibilityEvents = ['transitionend','transitioncancel','animationend','animationcancel'];
    const watched = new Set();
    let visibilityTimer;
    function unwatchVisibility(entry) {
        entry.visibility?.disconnect();
        watched.delete(entry);
        if (watched.size === 0) {
            clearInterval(visibilityTimer);
            visibilityTimer = undefined;
        }
    }
    // Web Animations can finish or be cancelled without changing an attribute,
    // firing a CSS event or resizing the placement. Only recheck active anchors.
    function checkAnimatedPlacements() {
        if (document.hidden || !hasContext()) return;
        for (const entry of watched) {
            if (entry.anchor?.isConnected && (canPresent(entry.anchor, entry.slot) !== entry.presentable ||
                getComputedStyle(entry.anchor).position !== entry.position)) {
                refreshVisibility(entry);
            }
        }
    }
    function watchVisibility(entry) {
        watched.add(entry);
        visibilityTimer ??= setInterval(checkAnimatedPlacements, 200);
        entry.visibility ??= new MutationObserver(() => refreshVisibility(entry));
        entry.visibility.disconnect();
        // Observe the placement and its ancestors only. A page-wide observer
        // for inline style changes would run on unrelated animations.
        for (let node = entry.slot; node; node = node.parentElement) {
            entry.visibility.observe(node, {attributeFilter:['class','style','hidden','aria-hidden']});
        }
    }
    function onViewportResize() {
        // Media queries can pin the inner ad without changing either
        // box's dimensions or writing a class or inline style.
        for (const entry of watched) redraw(entry);
        updateWidgets();
    }
    function onVisibilityTransition(event) {
        if (event.type.startsWith('transition') &&
            !['opacity','visibility','pointer-events'].includes(event.propertyName)) return;
        for (const entry of entries.values()) {
            if (event.target.contains(entry.slot)) refreshVisibility(entry);
        }
    }
    function redraw(entry) {
        const { slot } = entry;
        if (entry.hidden) { collapse(entry); return; }
        watchVisibility(entry);
        const anchor = controlAnchor(slot);
        entry.anchor = anchor;
        const slotStyle = getComputedStyle(anchor);
        entry.position = slotStyle.position;
        entry.offset = offsetPlacement(slotStyle);
        entry.presentable = canPresent(anchor, slot);
        if (!entry.presentable) { removeControl(entry); return; }
        const r = anchor.getBoundingClientRect();
        if (r.width < 36 || r.height < 24) { removeControl(entry); return; }
        if (!entry.host) {
            const { host, shadow } = makeHost(preview);
            const button = document.createElement('button');
            button.type = 'button';
            const label = document.createElement('span');
            label.textContent = text('bannerPreviewHide');
            button.setAttribute('aria-label', label.textContent);
            button.title = label.textContent;
            button.append(makeLogo(), label);
            shadow.append(button);
            for (const type of ['pointerdown','mousedown','pointerup','mouseup','touchstart','touchend']) {
                button.addEventListener(type, event => event.stopPropagation(), { passive: true });
            }
            entry.host = host;
            entry.button = button;
            controls.set(host, entry);
        }
        // Anchor to the reservation. Publishers can insert or replace their
        // ad label and creative several times while the button is focused.
        const placement = controlPlacement(anchor, slotStyle, r.width);
        const externalRow = placement === 'row';
        if (entry.placement !== placement || entry.spaceAnchor !== anchor ||
            entry.spaceParent !== anchor.parentElement ||
            (entry.restoreMargin && anchor.style.marginTop !== entry.rowMargin)) releaseControlSpace(entry);
        entry.placement = placement;
        entry.spaceAnchor = anchor;
        entry.spaceParent = anchor.parentElement;
        entry.host.toggleAttribute('data-talon-external-row', externalRow);
        entry.host.toggleAttribute('data-talon-inside', placement === 'inside');
        if (externalRow && !entry.restoreMargin) {
            // A low-specificity default lets the publisher pin a slot later.
            if (!document.adoptedStyleSheets.includes(anchors)) document.adoptedStyleSheets.push(anchors);
            entry.restoreMargin = setStyle(anchor, 'margin-top', (parseFloat(slotStyle.marginTop) || 0) + 32 + 'px');
            entry.rowMargin = anchor.style.marginTop;
        }
        const parent = placement === 'before' ? anchor.parentElement : anchor;
        const before = placement === 'before' ? anchor : anchor.firstChild;
        if (placement === 'before' ? anchor.previousElementSibling !== entry.host : anchor.firstElementChild !== entry.host) {
            // Adding a second ad can move an already focused button into
            // its own row. Older browsers lose focus on insertBefore.
            if (entry.host.isConnected && parent.moveBefore) parent.moveBefore(entry.host, before);
            else {
                const focused = document.activeElement === entry.host;
                parent.insertBefore(entry.host, before);
                if (focused && document.activeElement === document.body) entry.button.focus({preventScroll:true});
            }
        }
        if (externalRow && slotStyle.position === 'static' && !entry.restorePosition) {
            entry.restorePosition = setStyle(anchor, 'position', 'relative');
        }
        entry.position = slotStyle.position;
        fitControlRow(entry);
    }
    function forget(entry) {
        unwatchVisibility(entry);
        sizes.unobserve(entry.slot);
        entries.delete(entry.slot);
        removeControl(entry);
        entry.undoCollapse?.();
    }
    const sizes = new ResizeObserver(changes => {
        if (!hasContext()) return;
        for (const { target, contentRect } of changes) {
            const entry = entries.get(target);
            if (entry?.hidden && contentRect.height > 0 && contentRect.width > 0) shellMarks.get(entry.shell)?.enforce();
            if (entry) redraw(entry);
        }
    });
    const dirty = new Set();
    const touched = new Set();
    let timer;
    function discover(root) {
        if (root.nodeType !== Node.ELEMENT_NODE || controls.has(root)) return;
        const selector = candidates + ',[' + hiddenAttr + ']';
        cleanCopy(root);
        if (root.matches(selector)) dirty.add(root);
        for (const node of root.querySelectorAll(selector + ',[' + preview + '],[' + spaceAttr + ']')) {
            cleanCopy(node);
            if (node.matches(selector)) dirty.add(node);
        }
    }
    function reconcile() {
        timer = undefined;
        if (!hasContext()) return;
        const copiedShells = [];
        for (const entry of entries.values()) {
            // A CBC reservation can receive its first inner slot while the
            // button has keyboard focus. Retain the existing host, focus
            // and hide state when moving ownership to that placement.
            if (cbc && entry.slot.isConnected && entry.slot.matches(cbcDisplay)) {
                const inner = identify(entry.slot);
                if (inner && inner !== entry.slot && entry.slot.contains(inner) && !entries.has(inner)) {
                    sizes.unobserve(entry.slot);
                    entries.delete(entry.slot);
                    entry.slot = inner;
                    entries.set(inner, entry);
                    sizes.observe(inner);
                    touched.add(inner);
                    continue;
                }
            }
            if (!entry.slot.isConnected || !belongs(entry.slot)) forget(entry);
            else if (entry.hidden || touched.has(entry.slot) || dirty.has(entry.slot) ||
                (publisherPlacement && touched.has(entry.slot.closest(publisherSelectors))) ||
                entry.host?.isConnected === false) redraw(entry);
        }
        for (const node of dirty) {
            if (node.hasAttribute(hiddenAttr) && !shellMarks.has(node)) copiedShells.push(node);
            const slot = identify(node);
            if (!slot || entries.has(slot)) continue;
            // A publisher may remount a creative with a fresh GPT id in the
            // very same reservation. A second, still-connected ad is independent.
            const previous = hiddenReservations.get(reservedShell(slot));
            const entry = { slot, hidden: cachedHides.delete(slot) || hiddenIds.has(slotId(slot)) ||
                previous === slot || (!!previous && !previous.isConnected) };
            entries.set(slot, entry);
            sizes.observe(slot);
            redraw(entry);
        }
        dirty.clear();
        touched.clear();
        updateWidgets();
        // Cloning a hidden wrapper also copies its style and our marker. Only
        // retain them if the new wrapper still belongs to a hidden placement.
        for (const shell of copiedShells) {
            if (!shellMarks.has(shell) && shell.hasAttribute(hiddenAttr)) releaseShell(shell);
        }
        placeOffer();
    }
    const changes = new MutationObserver(records => {
        let relevant = false;
        for (const record of records) {
            if (record.target.closest?.('[' + preview + '],[data-talon-banner-offer]')) continue;
            if (record.type === 'attributes') {
                // An ancestor can become interactive again without the ad
                // changing size or receiving a new creative. Rescan only
                // that branch, including any controls now excluded.
                if (record.attributeName === 'inert' || record.attributeName === 'role' ||
                    record.attributeName === 'contenteditable') {
                    discover(record.target);
                }
                if (record.target.matches(candidates)) dirty.add(record.target);
                if (record.attributeName === 'class' && record.target.matches('.trc_rbox')) discover(record.target);
                relevant ||= !!record.target.closest(candidates) || entries.has(record.target);
            } else {
                for (const node of record.addedNodes) discover(node);
                relevant ||= !!record.target.closest?.('[' + hiddenAttr + '],' + candidates) || record.removedNodes.length > 0;
            }
            const parent = record.target.closest?.(publisherSelectors + ',' + googleSlot);
            if (parent) dirty.add(parent);
            if (parent) touched.add((cbc && parent.closest('.ad-risingstar-container')) || parent);
            if (entries.has(record.target)) touched.add(record.target);
            if (entries.has(record.target.parentElement)) touched.add(record.target.parentElement);
        }
        if ((relevant || dirty.size) && timer === undefined) timer = setTimeout(reconcile, 70);
    });
    function clearPreview(preserveHides = false) {
        const hadHiddenShells = shellMarks.size > 0;
        changes.disconnect();
        sizes.disconnect();
        clearTimeout(timer);
        timer = undefined;
        dirty.clear();
        touched.clear();
        for (const entry of entries.values()) {
            if (preserveHides && entry.hidden) cachedHides.add(entry.slot);
            forget(entry);
        }
        updateWidgets();
        if (hadHiddenShells) {
            for (const shell of document.querySelectorAll('[' + hiddenAttr + ']')) releaseShell(shell);
        }
        if (!preserveHides) {
            cachedHides = new WeakSet();
            hiddenIds.clear();
            hiddenReservations = new WeakMap();
        }
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== layout && item !== anchors);
        window.removeEventListener('resize', onViewportResize);
        for (const type of visibilityEvents) document.removeEventListener(type, onVisibilityTransition, true);
        focusMarker?.remove();
        focusMarker = undefined;
        for (const type of controlEvents) window.removeEventListener(type, activateControl, true);
        closeOffer();
    }
    async function refresh(eligibilityChanged = false) {
        if (suspended) return;
        const turn = ++revision;
        const request = send({ what: 'getBannerPreviewPolicy', includeSelectors: true });
        if (eligibilityChanged || pendingEligibility) pendingEligibility = request;
        const answer = await request;
        if (pendingEligibility === request) pendingEligibility = undefined;
        if (turn !== revision || !hasContext()) return;
        clearTimeout(policyTimer);
        if (Number.isFinite(answer?.refreshAfterMs) && answer.refreshAfterMs > 0) {
            policyTimer = setTimeout(refresh, Math.min(answer.refreshAfterMs, 2147483647));
        }
        const before = enabled;
        enabled = answer?.enabled === true;
        if (!enabled) { clearPreview(); return; }
        const selectors = (answer.selectors || []).join(',');
        const selectorsChanged = cosmeticSlots !== selectors;
        cosmeticSlots = selectors;
        candidates = selectors ? baseCandidates + ',' + selectors : baseCandidates;
        if (before) {
            if (selectorsChanged) { discover(document.documentElement); reconcile(); }
            return;
        }
        window.addEventListener('resize', onViewportResize);
        for (const type of visibilityEvents) document.addEventListener(type, onVisibilityTransition, true);
        for (const type of controlEvents) window.addEventListener(type, activateControl, true);
        discover(document.documentElement);
        changes.observe(document.documentElement, { subtree: true, childList: true, attributes: true,
            attributeFilter: ['class','id','src','inert','role','contenteditable',
                'data-ad-label-text','data-ad-slot','data-ad-status','data-google-query-id'] });
        reconcile();
    }
    chrome.storage.onChanged.addListener((items, area) => {
        if (disposeReview && !disposeReview.responding && area === 'local' &&
            items.popupReviewResponded?.newValue) closeOffer();
        const eligibilityChanged = area === 'managed' || 'talonEntitlement' in items ||
            'filteringModeDetails' in items || 'talonEntitlementSync' in items;
        if (eligibilityChanged || 'rulesetConfig' in items) void refresh(eligibilityChanged);
    });
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) void refresh();
        else if (disposeReview) closeOffer();
    }, { signal: lifetime.signal });
    // A cached document can return with different permissions. Remove all
    // UI and observers now, then rediscover eligible slots after a new check.
    window.addEventListener('pagehide', event => {
        ++revision;
        clearTimeout(policyTimer);
        suspended = true;
        enabled = false;
        clearPreview(event.persisted);
    }, { signal: lifetime.signal });
    window.addEventListener('pageshow', event => {
        if (!event.persisted) return;
        suspended = false;
        void refresh(true);
    }, { signal: lifetime.signal });

    const STYLE = `
:host {
    all: initial !important;
    display: flex !important;
    position: relative !important;
    justify-content: flex-end !important;
    align-items: center !important;
    max-width: 100% !important;
    box-sizing: border-box !important;
    padding: 2px 0 !important;
    pointer-events: none !important;
    color-scheme: light !important;
}
button {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-height: 28px;
    max-width: 100%;
    padding: 3px 8px 3px 5px;
    border: 1px solid rgba(255,255,255,.8);
    border-radius: 6px;
    background: rgba(15,37,45,.91);
    color: white;
    font: 600 12px/1.25 system-ui,sans-serif;
    pointer-events: auto;
    cursor: pointer;
}
img { width: 20px; height: 20px; flex: none; }
:host([data-talon-inside]) { z-index:2147483647 !important; }
:host([data-talon-external-row]) { position:absolute !important; bottom:100% !important; inset-inline:0 !important; }
:host([data-talon-banner-offer]) {
    display: flex !important;
    align-items: center !important;
    justify-content: flex-start !important;
    margin: 0 !important;
    border: 1px solid #9fbdbb !important;
    gap: 8px !important;
    width: fit-content !important;
    min-width: 0 !important;
    padding: 6px 5px 6px 8px !important;
    border-radius: 5px !important;
    background: #fff4c2 !important;
    color: #18343b !important;
    font: 14px/1.4 system-ui,sans-serif !important;
    pointer-events: auto !important;
}
:host([data-talon-banner-offer][data-talon-fading]) {
    opacity: 0 !important;
    transition: opacity ${offerFadeMs}ms ease !important;
}
:host([data-talon-banner-offer][data-talon-edge]) {
    position: fixed !important;
    z-index: 2147483647 !important;
    inset-inline: 8px !important;
    margin-inline: auto !important;
    max-width: calc(100vw - 16px) !important;
    max-height: calc(100vh - 16px) !important;
    overflow: auto !important;
}
:host([data-talon-edge="top"]) { top: 8px !important; }
:host([data-talon-edge="bottom"]) { bottom: 8px !important; }
:host([data-talon-banner-offer]) img { width: 28px; height: 28px; }
p { margin: 0; min-width: 0; overflow-wrap: anywhere; }
a {
    color: #075b61;
    font-weight: 650;
    text-decoration: underline;
    text-underline-offset: 2px;
    pointer-events: auto;
}
.dismiss { flex:none; align-self:flex-start; justify-content:center; width:28px; padding:0;
    border:0; background:transparent; color:#29494c; font:20px/1 system-ui,sans-serif; }
:host([data-talon-banner-review]) {
    background: #102334 !important;
    color: #f1f7fc !important;
    border: 1px solid #328e99 !important;
    border-radius: 10px !important;
    max-width: min(100%, 440px) !important;
    padding: 8px !important;
    gap: 6px !important;
}
:host([data-talon-banner-review]) > div { min-width: 0; }
:host([data-talon-banner-review]) p { text-wrap: balance; }
:host([data-talon-banner-review]) img { align-self: flex-start; width: 22px; height: 22px; }
:host([data-talon-banner-review]) .dismiss { color: #deeffb; }
.review-actions { display: flex; align-items: center; flex-wrap: wrap; margin-top: 3px; }
.review-actions button {
    justify-content: center; padding: 0; width: 30px; color: #ffce60;
    border: none; background: transparent; font: 24px/1.2 system-ui,sans-serif;
}
.review-actions button:last-child { margin-left: auto; color: #bde7ed; font-size: 13px; width: auto; }
.review-actions button:hover { color: white; }
button:focus-visible, a:focus-visible {
    outline: 2px solid #fff;
    box-shadow: 0 0 0 4px #145960;
    outline-offset: 1px;
}
`;
    sheet.replaceSync(STYLE);
    void refresh();
})();
