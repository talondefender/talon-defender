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
    const baseCandidates = [publisherSelectors, googleSlot, frames].join(',');
    let cosmeticSlots = '';
    let candidates = baseCandidates;
    const excluded = 'dialog,nav,form,video,[role="dialog"],[inert],[contenteditable="true"]';
    const preview = 'data-talon-banner-preview';
    const entries = new Map();
    const controls = new WeakMap();
    const sheet = new CSSStyleSheet();
    const hiddenAttr = 'data-talon-banner-collapsed';
    const layout = new CSSStyleSheet();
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
    let revision = 0;
    let enabled = false;
    let pendingEligibility;
    let offer;
    let offerEntry;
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
        return node.matches('.ad-label,.advertisement-label,.ad-slot__label,p,span,small') && !node.childElementCount &&
            !node.matches('[role],[tabindex],[contenteditable],a,button') && /^(?:ad|advertisement)s?$/i.test(node.textContent.trim());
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
        if (!node.isConnected || node.closest(excluded)) return;
        const publisher = (cbc && node.closest('.ad-risingstar-container')) || node.closest(publisherSelectors);
        if (publisher && (cbc || globalNews || guardian) && !publisher.matches('.videoCube')) {
            const confirmed = cbc || publisher.querySelector(globalNews ? '.c-ad__unit' : '.js-ad-slot');
            if (confirmed && !publisher.querySelector('article,nav,form,video,h1,h2,h3,h4,h5,h6,[role="heading"]')) return publisher;
        } else if (publisher && (!cnn || !publisher.matches('.ad-slot') ||
            publisher.querySelector('.ad[id^="ad_"]'))) return publisher;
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
    function reservedShell(slot) {
        let shell = slot;
        const wrapper = '.ad-wrapper,.ad-wrap,.ad-container,.ad-shell,.ad-slot,.ad-slot-container,.advertisement,.zone__ads,.container__ads,.pre-content,.freestar-ads' +
            ',div:is([class$="banner-ad-container"],[class*="banner-ad-container "])' +
            (cnn ? ',.ad-slot-header__container,.ad-slot-header,.ad-slot-header__wrapper' : '') +
            (cbc ? ',.sectionContainer-main,.sectionContainer-wrapper,section.sectionContainer' : '') +
            (globalNews ? ',.c-posts__ad,.l-headerAd,.l-section__widget' : '') +
            ',:is(div,aside,section,li,ins):is(' + self.talonAdReservationSelector + ')' +
            (cosmeticSlots ? ',:is(div,aside,ins,li,section):is(' + cosmeticSlots + ')' : '');
        let branch = slot;
        for (let parent = branch.parentElement; parent; parent = parent.parentElement) {
            const reservation = parent.matches(wrapper);
            // Ad platforms often put the creative and its label inside several
            // layout divs. Only cross a named layout div within a known ad box.
            if (!reservation && !parent.matches('div:not([class]):not([id])') &&
                !(parent.matches('div') && parent.parentElement?.closest(wrapper))) break;
            const onlySlot = [...parent.childNodes].every(node => node === branch || node === focusMarker ||
                node === offer || controls.has(node) ||
                node.nodeType === Node.COMMENT_NODE ||
                (node.nodeType === Node.TEXT_NODE && !node.textContent.trim()) ||
                (node.nodeType === Node.ELEMENT_NODE && (node.matches('script,style,noscript,link') ||
                    isAdLabel(node))));
            if (!onlySlot) break;
            branch = parent;
            if (reservation) shell = parent;
        }
        return shell;
    }
    function setStyle(node, prop, value) {
        const original = node.style.getPropertyValue(prop);
        const priority = node.style.getPropertyPriority(prop);
        node.style.setProperty(prop, value, 'important');
        return () => {
            if (node.style.getPropertyValue(prop) !== value || node.style.getPropertyPriority(prop) !== 'important') return;
            if (original) node.style.setProperty(prop, original, priority);
            else node.style.removeProperty(prop);
        };
    }
    function releaseShell(shell, previous = shell.getAttribute(hiddenAttr)) {
        shell.removeAttribute(hiddenAttr);
        if (previous === null || shell.style.display !== 'none' || shell.style.getPropertyPriority('display') !== 'important') return;
        const suffix = ' !important';
        const important = previous.endsWith(suffix);
        shell.style.setProperty('display', important ? previous.slice(0, -suffix.length) : previous, important ? 'important' : '');
    }
    function markShell(shell) {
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
            mark = {
                owners: 0, enforce,
                release() {
                    observer.disconnect();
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
        if (slot.matches(namedGoogleSlot)) return slot.id;
        if (cnn && slot.matches('.ad-slot')) return slot.querySelector('.ad[id^="ad_"]')?.id;
        if (fox && slot.matches('.ad-container')) return slot.querySelector(':scope > .ad.gam[id]')?.id;
    }
    function collapse(entry) {
        const shell = reservedShell(entry.slot);
        if (entry.shell === shell) return;
        entry.undoCollapse?.();
        entry.shell = shell;
        entry.undoCollapse = markShell(shell);
        hiddenReservations.set(shell, entry.slot);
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
        for (const widget of widgets) {
            if (widget.querySelector('.videoCube:not([' + hiddenAttr + '])')) continue;
            let shell = widget;
            while (shell.parentElement) {
                const parent = shell.parentElement;
                const siblings = [...parent.children].filter(el => el !== shell && el !== focusMarker &&
                    el !== offer && !controls.has(el) && !el.matches('script,style,link,noscript'));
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
    function closeOffer() {
        offer?.remove();
        offer = undefined;
        offerEntry = undefined;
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
        let anchor = hiddenBoundary(offerEntry);
        // A mixed Taboola strip floats its tiles inside a clipped negative
        // gutter. Put feedback at the edge of that strip, clear of its tiles.
        if (offerEntry.slot.matches('.videoCube.syndicatedItem')) {
            anchor = anchor.closest('.trc_rbox_container') || anchor.closest('.trc_rbox') || anchor;
        }
        if (offer.nextElementSibling !== anchor) anchor.before(offer);
    }
    function makeLogo() {
        const logo = document.createElement('img');
        logo.src = chrome.runtime.getURL('icons/icon128.png');
        logo.alt = '';
        return logo;
    }
    function showOffer(entry, fromKeyboard) {
        closeOffer();
        const { host, shadow } = makeHost('data-talon-banner-offer');
        const message = document.createElement('p');
        const lead = document.createElement('strong');
        lead.textContent = text('bannerAdHidden');
        const checkout = document.createElement('a');
        const lang = chrome.i18n.getUILanguage().toLowerCase().split('-')[0];
        const language = /^(nb|nn)$/.test(lang) ? 'no' :
            ['da','de','en','es','fi','fr','it','ja','ko','nl','no','sv'].includes(lang) ? lang : 'en';
        checkout.href = 'https://talondefender.com/' + language + '/checkout/?source=banner_expired_overlay';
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
        dismiss.addEventListener('click', dismissHere);
        host.addEventListener('keydown', event => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            dismissHere();
        });
        if (fromKeyboard && document.activeElement === focusMarker) {
            message.tabIndex = -1;
            message.focus({ preventScroll: true });
        }
    }
    function removeControl(entry) {
        releaseControlSpace(entry);
        if (entry.host) controls.delete(entry.host);
        entry.host?.remove();
        entry.host = undefined;
    }
    function releaseControlSpace(entry) {
        entry.restoreControlSpace?.();
        entry.restoreControlSpace = undefined;
        entry.spaceAnchor = undefined;
    }
    function belongs(slot) {
        if (identify(slot) === slot) return true;
        return [...slot.children].some(child => child.matches(frames) && identify(child) === slot);
    }
    // Some sponsored widgets consume clicks in the capture phase. Act only
    // when the event targets a live, extension-created closed shadow host.
    function activateControl(event) {
        const entry = controls.get(event.target);
        if (!entry || !event.isTrusted) return;
        const keyboard = event.type !== 'click';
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
        if (!hasContext() || !enabled || entry.hidden || entries.get(entry.slot) !== entry || !belongs(entry.slot)) return;
        const restoreFocus = fromKeyboard && document.activeElement === entry.host;
        entry.hidden = true;
        removeControl(entry);
        collapse(entry);
        const id = slotId(entry.slot);
        if (id) hiddenIds.add(id);
        updateWidgets();
        closeOffer();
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
        if (!result?.offer) return;
        while (pendingEligibility) await pendingEligibility;
        if (hasContext() && enabled && marker === focusMarker && entry.slot.isConnected &&
            entries.get(entry.slot) === entry) showOffer(entry, restoreFocus);
    }
    function redraw(entry) {
        const { slot } = entry;
        if (entry.hidden) { collapse(entry); return; }
        const anchor = reservedShell(slot);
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
            controls.set(host, entry);
        }
        // Anchor to the reservation. Publishers can insert or replace their
        // ad label and creative several times while the button is focused.
        const parentStyle = getComputedStyle(anchor.parentElement);
        const slotStyle = getComputedStyle(anchor);
        const inside = anchor.matches('.videoCube') || slotStyle.cssFloat !== 'none' ||
            slotStyle.display.startsWith('inline') || ['absolute','fixed'].includes(slotStyle.position) ||
            parentStyle.display.includes('grid') ||
            (parentStyle.display.includes('flex') && parentStyle.flexDirection.startsWith('row'));
        // A sibling would consume another grid/flex cell. Reserve the control's
        // row in the cell's outer margin so a fixed-size creative keeps its
        // original position inside the ad. Clipped widgets keep their own row.
        const externalRow = inside && !anchor.matches('.videoCube') && r.width >= 110 &&
            ['static','relative','sticky'].includes(slotStyle.position) && slotStyle.display !== 'inline' &&
            slotStyle.overflowX === 'visible' && slotStyle.overflowY === 'visible' &&
            !/(paint|strict|content)/.test(slotStyle.contain);
        if (!externalRow || entry.spaceAnchor !== anchor) releaseControlSpace(entry);
        entry.host.toggleAttribute('data-talon-external-row', externalRow);
        if (externalRow && !entry.spaceAnchor) {
            const margin = setStyle(anchor, 'margin-top', (parseFloat(slotStyle.marginTop) || 0) + 32 + 'px');
            const position = slotStyle.position === 'static' ? setStyle(anchor, 'position', 'relative') : undefined;
            entry.spaceAnchor = anchor;
            entry.restoreControlSpace = () => { margin(); position?.(); };
        }
        if (inside) {
            if (anchor.firstElementChild !== entry.host) anchor.prepend(entry.host);
        } else if (anchor.previousElementSibling !== entry.host) {
            anchor.before(entry.host);
        }
    }
    function forget(entry) {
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
        if (root.nodeType !== Node.ELEMENT_NODE || root.hasAttribute(preview)) return;
        const selector = candidates + ',[' + hiddenAttr + ']';
        if (root.matches(selector)) dirty.add(root);
        for (const node of root.querySelectorAll(selector)) dirty.add(node);
    }
    function reconcile() {
        timer = undefined;
        if (!hasContext()) return;
        const copiedShells = [];
        for (const entry of entries.values()) {
            if (!entry.slot.isConnected || !belongs(entry.slot)) forget(entry);
            else if (entry.hidden || touched.has(entry.slot) || entry.host?.isConnected === false) redraw(entry);
        }
        for (const node of dirty) {
            if (node.hasAttribute(hiddenAttr) && !shellMarks.has(node)) copiedShells.push(node);
            const slot = identify(node);
            if (!slot || entries.has(slot)) continue;
            // A publisher may remount a creative with a fresh GPT id in the
            // very same reservation. A second, still-connected ad is independent.
            const previous = hiddenReservations.get(reservedShell(slot));
            const entry = { slot, hidden: hiddenIds.has(slotId(slot)) || previous === slot || (!!previous && !previous.isConnected) };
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
    function clearPreview() {
        const hadHiddenShells = shellMarks.size > 0;
        changes.disconnect();
        sizes.disconnect();
        clearTimeout(timer);
        timer = undefined;
        dirty.clear();
        touched.clear();
        for (const entry of entries.values()) forget(entry);
        updateWidgets();
        if (hadHiddenShells) {
            for (const shell of document.querySelectorAll('[' + hiddenAttr + ']')) releaseShell(shell);
        }
        hiddenIds.clear();
        hiddenReservations = new WeakMap();
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter(item => item !== layout);
        window.removeEventListener('resize', updateWidgets);
        focusMarker?.remove();
        focusMarker = undefined;
        for (const type of ['click','keydown','keyup']) window.removeEventListener(type, activateControl, true);
        closeOffer();
    }
    async function refresh(eligibilityChanged = false) {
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
        window.addEventListener('resize', updateWidgets);
        for (const type of ['click','keydown','keyup']) window.addEventListener(type, activateControl, true);
        discover(document.documentElement);
        changes.observe(document.documentElement, { subtree: true, childList: true, attributes: true,
            attributeFilter: ['class','id','src','data-ad-label-text','data-ad-slot','data-ad-status','data-google-query-id'] });
        reconcile();
    }
    chrome.storage.onChanged.addListener((items, area) => {
        const eligibilityChanged = area === 'managed' || 'talonEntitlement' in items ||
            'filteringModeDetails' in items || 'talonEntitlementSync' in items;
        if (eligibilityChanged || 'rulesetConfig' in items) void refresh(eligibilityChanged);
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); }, { signal: lifetime.signal });
    window.addEventListener('pagehide', () => { ++revision; clearTimeout(policyTimer); enabled = false; clearPreview(); }, { signal: lifetime.signal });
    window.addEventListener('pageshow', event => { if (event.persisted) void refresh(); }, { signal: lifetime.signal });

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
    background: #edf6f5 !important;
    color: #18343b !important;
    font: 14px/1.4 system-ui,sans-serif !important;
    pointer-events: auto !important;
}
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
button:focus-visible, a:focus-visible {
    outline: 2px solid #fff;
    box-shadow: 0 0 0 4px #145960;
    outline-offset: 1px;
}
`;
    sheet.replaceSync(STYLE);
    void refresh();
})();
