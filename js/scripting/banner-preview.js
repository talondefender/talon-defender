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
        const card = document.createElement('div');
        card.className = 'card';
        const logo = document.createElement('img');
        logo.src = chrome.runtime.getURL('icons/icon128.png');
        logo.alt = '';
        const brand = document.createElement('strong');
        brand.textContent = 'Talon Defender';
        const checkout = document.createElement('a');
        const lang = chrome.i18n.getUILanguage().toLowerCase().split('-')[0];
        const language = /^(nb|nn)$/.test(lang) ? 'no' :
            ['da','de','en','es','fi','fr','it','ja','ko','nl','no','sv'].includes(lang) ? lang : 'en';
        checkout.href = 'https://talondefender.com/' + language + '/checkout/';
        checkout.target = '_blank';
        checkout.rel = 'noopener noreferrer';
        const paidLabel = document.createElement('small');
        paidLabel.textContent = text('bannerPreviewPaid');
        checkout.append(text('bannerPreviewAutomatic'), paidLabel);
        const hide = document.createElement('button');
        hide.type = 'button';
        hide.textContent = text('bannerPreviewHide');
        const offer = document.createElement('div');
        offer.className = 'offer';
        offer.append(logo, brand, hide, checkout);
        card.append(offer);
        shadow.append(card);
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
        async function hideForThisPage() {
            const answer = await policy().catch(() => null);
            if (active?.host !== host) return;
            const canHide = enabled && answer?.enabled && frame.parentElement === slot && isDisplayAd(frame);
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
            restoreHidden = () => {
                onReuse.disconnect();
                restoreFrame?.();
                restoreHidden = undefined;
            };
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
    inset: 0 !important;
    z-index: 2 !important;
    container-type: size !important;
    color-scheme: light !important;
}
.card {
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    overflow: hidden;
    display: grid;
    place-items: center;
    padding: 3px;
    background: linear-gradient(115deg, rgba(116,175,180,.28), rgba(19,57,65,.36));
    backdrop-filter: blur(3px);
    border: 1px solid rgba(126,183,188,.7);
}
.offer {
    box-sizing: border-box;
    max-width: 100%;
    display: grid;
    grid-template-columns: 28px auto auto auto;
    align-items: center;
    gap: 9px;
    padding: 5px 10px;
    border: 1px solid rgba(212,240,239,.65);
    border-radius: 10px;
    color: white;
    font: 14px/1.2 system-ui,sans-serif;
    background: rgba(9,32,40,.92);
}
img { width: 100%; height: auto; }
strong { font-weight: 700; }
button, a {
    box-sizing: border-box;
    display: grid;
    align-content: center;
    min-width: 0;
    min-height: 33px;
    padding: 4px 9px;
    border: 1px solid #83a4a9;
    border-radius: 5px;
    color: white;
    background: transparent;
    font: 600 13px/1.12 system-ui,sans-serif;
    overflow-wrap: anywhere;
    text-align: center;
    text-decoration: none;
    cursor: pointer;
}
a { color: #09242b; border-color: #bcf5ee; background: #bcf5ee; }
small { display: block; font-size: 10px; font-weight: 500; }
button:focus-visible, a:focus-visible { outline: 2px solid white; outline-offset: 1px; }
@container (max-width: 540px) {
    .offer { grid-template-columns: 21px minmax(0,auto) minmax(0,auto); gap: 5px; padding: 3px 5px; }
    strong { display: none; }
    button, a { font-size: 12px; padding: 3px 6px; }
}
@container (max-width: 320px) and (min-height: 130px) {
    .offer { grid-template-columns: 22px 1fr; padding: 6px; }
    strong { display: block; }
    button, a { grid-column: 1 / -1; }
}
@container (max-width: 320px) and (max-height: 129px) {
    .offer { grid-template-columns: 16px minmax(0, .8fr) minmax(0, 1.2fr); }
    button, a { font-size: 11px; padding: 2px 3px; }
    small { font-size: 9px; }
}
`;
    void refresh();
})();
