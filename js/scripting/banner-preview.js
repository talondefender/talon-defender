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
    const duration = 4000;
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
        const copy = document.createElement('div');
        copy.className = 'copy';
        const brand = document.createElement('strong');
        brand.textContent = 'Talon Defender';
        const message = document.createElement('span');
        message.textContent = text('bannerPreviewMessage');
        copy.append(brand, message);
        const plans = document.createElement('a');
        const lang = chrome.i18n.getUILanguage().toLowerCase().split('-')[0];
        const language = /^(nb|nn)$/.test(lang) ? 'no' :
            ['da','de','en','es','fi','fr','it','ja','ko','nl','no','sv'].includes(lang) ? lang : 'en';
        plans.href = 'https://talondefender.com/' + language + '/pricing/';
        plans.target = '_blank';
        plans.rel = 'noopener noreferrer';
        plans.textContent = text('bannerPreviewPlans');
        const close = document.createElement('button');
        close.type = 'button';
        close.textContent = '×';
        close.title = text('bannerPreviewHide');
        close.setAttribute('aria-label', close.title);
        const offer = document.createElement('div');
        offer.className = 'offer';
        offer.append(logo, copy, plans, close);
        card.append(offer);
        shadow.append(card);
        const positioned = getComputedStyle(slot).position === 'static';
        const oldPosition = slot.style.getPropertyValue('position');
        const oldPriority = slot.style.getPropertyPriority('position');
        if (positioned) slot.style.setProperty('position', 'relative', 'important');
        slot.append(host);

        let timer;
        let lastFocus;
        let hovered = false;
        function disarm() { clearTimeout(timer); }
        function arm() {
            disarm();
            if (!document.hidden && !hovered && !shadow.activeElement)
                timer = setTimeout(finish, duration);
        }
        function remove() {
            disarm();
            document.removeEventListener('visibilitychange', arm);
            observer.disconnect();
            host.remove();
            if (positioned && slot.style.position === 'relative' && slot.style.getPropertyPriority('position') === 'important') {
                if (oldPosition) slot.style.setProperty('position', oldPosition, oldPriority);
                else slot.style.removeProperty('position');
            }
            active = undefined;
        }
        async function finish() {
            const turn = revision;
            const answer = await policy().catch(() => null);
            if (active?.host !== host) return;
            if (turn !== revision) { arm(); return; }
            const canHide = answer?.enabled && frame.parentElement === slot && isDisplayAd(frame);
            const hadFocus = !!shadow.activeElement;
            remove();
            if (hadFocus && lastFocus?.isConnected) lastFocus.focus({ preventScroll: true });
            if (!canHide) return;
            // Only hide the identified creative. Publishers can reserve their own slot space.
            const prior = frame.style.getPropertyValue('display');
            const priority = frame.style.getPropertyPriority('display');
            frame.style.setProperty('display', 'none', 'important');
            const onReuse = new MutationObserver(() => {
                if (!frame.isConnected || !isDisplayAd(frame)) restoreHidden?.();
            });
            onReuse.observe(slot, { childList: true, subtree: true, attributes: true, attributeFilter: ['id','src','data-ad-status'] });
            restoreHidden = () => {
                onReuse.disconnect();
                if (frame.style.display === 'none' && frame.style.getPropertyPriority('display') === 'important') {
                    if (prior) frame.style.setProperty('display', prior, priority);
                    else frame.style.removeProperty('display');
                }
                restoreHidden = undefined;
            };
        }
        const observer = new MutationObserver(() => {
            if (host.parentNode !== slot || frame.parentNode !== slot || !isDisplayAd(frame)) remove();
        });
        observer.observe(slot, { subtree: true, childList: true, attributes: true, attributeFilter: ['id','src','data-ad-status'] });
        active = { host, remove };
        close.addEventListener('click', event => { if (event.isTrusted) void finish(); });
        host.addEventListener('pointerenter', () => { hovered = true; disarm(); });
        host.addEventListener('pointerleave', () => { hovered = false; arm(); });
        host.addEventListener('focusin', event => { if (event.relatedTarget) lastFocus = event.relatedTarget; disarm(); });
        host.addEventListener('focusout', () => queueMicrotask(arm));
        document.addEventListener('visibilitychange', arm);
        arm();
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
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    padding: 6px 12px;
    border: 1px solid rgba(212,240,239,.65);
    border-radius: 10px;
    color: white;
    font: 14px/1.25 system-ui,sans-serif;
    background: rgba(9,32,40,.92);
}

img{width:32px; height:32px; object-fit:contain; flex:none}
.copy{min-width:0; max-width:28ch}
strong,span{display:block}
strong{font-weight:700}
span{font-size:13px; margin-top:2px}
a,button{flex:none; font:600 13px/1.2 system-ui,sans-serif; cursor:pointer}
a{background:#bcf5ee; color:#09242b; padding:7px 11px; border-radius:6px; text-decoration:none}
button{background:transparent; color:white; border:0; font-size:22px; padding:2px 5px}
a:focus-visible,button:focus-visible{outline:2px solid white; outline-offset:2px}

@container (max-width:440px) and (min-height:84px){.offer{flex-wrap:wrap; align-content:center; gap:6px}
.copy{max-width:calc(100% - 72px)}
}

@container (max-height:83px) and (max-width:550px){.offer{gap:6px; padding:3px 6px}
img{width:22px; height:22px}
.copy span{display:none}
strong,a{font-size:12px}
a{padding:5px 7px}
}
`;
    void refresh();
})();
