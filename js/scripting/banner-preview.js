// One cosmetic preview per top-level document in the local experiment.
(() => {
    if (window !== top || chrome.extension.inIncognitoContext) return;

    const selector = [
        'iframe[id^="google_ads_iframe_"]',
        'iframe[id^="aswift_"]',
        'iframe[src*="doubleclick.net/"]',
        'iframe[src*="googlesyndication.com/"]',
        'iframe[src*="adnxs.com/"]',
    ].join(',');
    const policy = () => chrome.runtime.sendMessage({ what: 'getBannerPreviewPolicy' });
    const text = key => chrome.i18n.getMessage(key);
    let revision = 0;
    let enabled = false;
    let used = false;
    let scanTimer;
    let active;
    let restoreHidden;

    function isDisplayAd(frame) {
        if (frame.closest('dialog,nav,form,video,[role="dialog"],[hidden],[inert]')) return false;
        const slot = frame.parentElement;
        if (!slot?.matches('div,ins') || slot.isContentEditable) return false;
        for (const child of slot.childNodes) {
            if (child === frame || child === active?.host || child.nodeType === Node.COMMENT_NODE) continue;
            if (child.nodeType === Node.TEXT_NODE && !child.textContent.trim()) continue;
            if (child.nodeType === Node.ELEMENT_NODE && child.matches('script,style,noscript')) continue;
            return false;
        }
        const tagged = frame.closest('ins.adsbygoogle[data-ad-status="filled"],[id^="div-gpt-ad-"],[data-google-query-id]');
        if (tagged && /^(?:google_ads_iframe_|aswift_)/.test(frame.id)) return true;
        try {
            const url = new URL(frame.getAttribute('src') || '', location.href);
            return /^https?:$/.test(url.protocol) &&
                /(^|\.)(doubleclick\.net|googlesyndication\.com|adnxs\.com)$/.test(url.hostname) &&
                /^\/(?:pagead\/|gampad\/|safeframe\/|simgad\/|ttj(?:\/|$)|ifrm(?:\/|$))/.test(url.pathname);
        } catch { return false; }
    }

    function visibleBanner(frame) {
        if (!isDisplayAd(frame) || !frame.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
        const r = frame.getBoundingClientRect();
        const p = frame.parentElement.getBoundingClientRect();
        if (r.width < 210 || r.height < 48 || r.height > 360 ||
            Math.abs(r.width - p.width) > 10 || Math.abs(r.height - p.height) > 10 ||
            Math.abs(r.left - p.left) > 6 || Math.abs(r.top - p.top) > 6) return false;
        const x = r.left + r.width / 2;
        const y = r.top + r.height / 2;
        return x > 0 && y > 0 && x < innerWidth && y < innerHeight &&
            document.elementFromPoint(x, y) === frame;
    }

    const visibleFrames = new Set();
    const visibility = new IntersectionObserver(entries => {
        for (const entry of entries) {
            if (entry.isIntersecting) visibleFrames.add(entry.target);
            else visibleFrames.delete(entry.target);
        }
        scheduleScan();
    });
    function trackFrames(root, attached) {
        if (root.nodeType !== Node.ELEMENT_NODE) return;
        const frames = root.localName === 'iframe' ? [root] : root.getElementsByTagName('iframe');
        for (const frame of frames) {
            if (attached && frame.matches(selector)) visibility.observe(frame);
            else {
                visibility.unobserve(frame);
                visibleFrames.delete(frame);
            }
        }
    }
    const changes = new MutationObserver(records => {
        for (const change of records) {
            if (change.type === 'attributes') trackFrames(change.target, true);
            else {
                for (const node of change.removedNodes) trackFrames(node, false);
                for (const node of change.addedNodes) trackFrames(node, true);
            }
        }
        scheduleScan();
    });
    function stopSearching() {
        changes.disconnect();
        visibility.disconnect();
        visibleFrames.clear();
        clearTimeout(scanTimer);
        scanTimer = undefined;
        document.removeEventListener('scroll', scheduleScan, true);
        window.removeEventListener('resize', scheduleScan);
    }
    function scheduleScan() {
        if (!enabled || used || !visibleFrames.size || document.hidden || scanTimer !== undefined) return;
        scanTimer = setTimeout(() => {
            scanTimer = undefined;
            if (document.hidden || document.fullscreenElement || document.querySelector('dialog:modal')) return;
            for (const frame of visibleFrames) {
                if (visibleBanner(frame)) {
                    show(frame);
                    break;
                }
            }
        }, 300);
    }

    function show(frame) {
        used = true;
        stopSearching();
        const slot = frame.parentElement;
        const host = document.createElement('div');
        host.setAttribute('data-talon-banner-preview', '');
        host.setAttribute('role', 'region');
        host.setAttribute('aria-label', 'Talon Defender');
        const shadow = host.attachShadow({ mode: 'closed' });
        const style = new CSSStyleSheet();
        style.replaceSync(STYLE);
        shadow.adoptedStyleSheets = [style];
        const logo = document.createElement('img');
        logo.src = chrome.runtime.getURL('icons/icon128.png');
        logo.alt = '';
        const hide = document.createElement('button');
        hide.type = 'button';
        hide.append(logo, text('bannerPreviewHide'));
        shadow.append(hide);
        const positioned = getComputedStyle(slot).position === 'static';
        const oldPosition = slot.style.getPropertyValue('position');
        const oldPriority = slot.style.getPropertyPriority('position');
        if (positioned) slot.style.setProperty('position', 'relative', 'important');
        slot.append(host);

        let lastFocus;
        function remove() {
            observer.disconnect();
            host.remove();
            if (positioned && slot.style.position === 'relative' && slot.style.getPropertyPriority('position') === 'important') {
                if (oldPosition) slot.style.setProperty('position', oldPosition, oldPriority);
                else slot.style.removeProperty('position');
            }
            active = undefined;
        }
        function showOffer(anchor) {
            host.removeAttribute('data-talon-banner-preview');
            host.setAttribute('data-talon-banner-offer', '');
            const question = document.createElement('span');
            question.textContent = text('bannerPreviewQuestion');
            const checkout = document.createElement('a');
            const lang = chrome.i18n.getUILanguage().toLowerCase().split('-')[0];
            const language = /^(nb|nn)$/.test(lang) ? 'no' :
                ['da','de','en','es','fi','fr','it','ja','ko','nl','no','sv'].includes(lang) ? lang : 'en';
            checkout.href = 'https://talondefender.com/' + language + '/checkout/';
            checkout.target = '_blank';
            checkout.rel = 'noopener noreferrer';
            const paidLabel = document.createElement('small');
            paidLabel.textContent = text('bannerPreviewPaid');
            checkout.append(text('bannerPreviewAutomatic'), ' ', paidLabel);
            shadow.replaceChildren(question, checkout);
            anchor.after(host);
        }
        async function hideForThisPage() {
            const answer = await policy().catch(() => null);
            if (active?.host !== host) return;
            const canHide = enabled && answer?.enabled && frame.parentElement === slot && isDisplayAd(frame);
            const anchor = slot.closest('ins.adsbygoogle,[id^="div-gpt-ad-"],[data-google-query-id]') || slot;
            const hadFocus = !!shadow.activeElement;
            remove();
            if (hadFocus && lastFocus?.isConnected) lastFocus.focus({ preventScroll: true });
            if (!canHide) return;
            // Only hide the identified creative. Publishers can reserve their own slot space.
            let restoreFrame;
            let hiddenFrame;
            function followRotation() {
                const next = slot.querySelector(':scope > iframe');
                if (next && next === hiddenFrame && isDisplayAd(next)) return;
                restoreFrame?.();
                restoreFrame = undefined;
                hiddenFrame = undefined;
                if (!next || !isDisplayAd(next)) return;
                const prior = next.style.getPropertyValue('display');
                const priority = next.style.getPropertyPriority('display');
                next.style.setProperty('display', 'none', 'important');
                hiddenFrame = next;
                restoreFrame = () => {
                    if (next.style.display !== 'none' || next.style.getPropertyPriority('display') !== 'important') return;
                    if (prior) next.style.setProperty('display', prior, priority);
                    else next.style.removeProperty('display');
                };
            }
            followRotation();
            const onReuse = new MutationObserver(followRotation);
            onReuse.observe(slot, { childList: true, subtree: true, attributes: true, attributeFilter: ['id','src','data-ad-status'] });
            function restore() {
                host.remove();
                onReuse.disconnect();
                restoreFrame?.();
                restoreHidden = undefined;
            }
            restoreHidden = restore;
            // The creative is already hidden. Storage or worker failure leaves it hidden.
            const result = await chrome.runtime.sendMessage({ what: 'recordBannerManualHide' }).catch(() => null);
            if (result?.offer && restoreHidden === restore && enabled && anchor.isConnected && hiddenFrame) {
                showOffer(anchor);
            }
        }
        const observer = new MutationObserver(() => {
            if (host.parentNode !== slot || frame.parentNode !== slot || !isDisplayAd(frame)) remove();
        });
        observer.observe(slot, { subtree: true, childList: true, attributes: true, attributeFilter: ['id','src','data-ad-status'] });
        active = { host, remove };
        hide.addEventListener('click', event => { if (event.isTrusted) void hideForThisPage(); });
        host.addEventListener('focusin', event => { if (event.relatedTarget) lastFocus = event.relatedTarget; });
    }

    function clearPreview() {
        stopSearching();
        active?.remove();
        restoreHidden?.();
    }
    async function refresh() {
        const turn = ++revision;
        const answer = await policy().catch(() => null);
        if (turn !== revision) return;
        enabled = answer?.enabled === true;
        if (!enabled) { clearPreview(); return; }
        if (used) return;
        trackFrames(document.documentElement, true);
        changes.observe(document.documentElement, {
            subtree: true, childList: true, attributes: true,
            attributeFilter: ['src','id','data-ad-status','data-google-query-id'],
        });
        document.addEventListener('scroll', scheduleScan, { capture: true, passive: true });
        window.addEventListener('resize', scheduleScan);
        scheduleScan();
    }
    chrome.storage.onChanged.addListener((items, area) => {
        if (area === 'managed' || 'talonEntitlement' in items || 'filteringModeDetails' in items ||
            'talonEntitlementSync' in items) void refresh();
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void refresh(); });
    window.addEventListener('pagehide', () => { ++revision; enabled = false; clearPreview(); });
    window.addEventListener('pageshow', event => { if (event.persisted) void refresh(); });

    const STYLE = `
:host {
    all: initial !important;
    display: block !important;
    position: absolute !important;
    right: 4px !important;
    bottom: 4px !important;
    max-width: calc(100% - 8px) !important;
    z-index: 2 !important;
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
img { width: 16px; height: 16px; }
:host([data-talon-banner-offer]) {
    position: static !important;
    display: flex !important;
    flex-wrap: wrap !important;
    align-items: baseline !important;
    gap: 3px 8px !important;
    box-sizing: border-box !important;
    width: fit-content !important;
    max-width: 100% !important;
    padding: 6px 9px !important;
    border-radius: 5px !important;
    background: #edf6f5 !important;
    color: #18343b !important;
    font: 13px/1.45 system-ui,sans-serif !important;
}
a {
    color: #075b61;
    font-weight: 650;
    text-decoration: underline;
    text-underline-offset: 2px;
    pointer-events: auto;
}
small { display: inline-block; color: #41595d; font-size: 11px; font-weight: 500; }
button:focus-visible, a:focus-visible {
    outline: 2px solid #fff;
    box-shadow: 0 0 0 4px #145960;
    outline-offset: 1px;
}
`;
    void refresh();
})();
