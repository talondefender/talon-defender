/******************************************************************************/
// Talon-owned YouTube feedback surface. This controller is
// presentation-only. The automatic and manual handlers own playback.
(function talonYoutubeAdFeedback(global) {

if ( global.TalonYoutubeAdFeedbackController ) {
    global.TalonYoutubeAdFeedbackController.refresh?.();
    return;
}

// An invalidated observer can keep reattaching the old node on its timer.
// Isolate both the live controls and their stylesheet until the page reloads.
const handoff = global.TalonYoutubeFeedbackHandoff === true;
const OVERLAY_ID = handoff ? 'talon-youtube-ad-feedback-live' : 'talon-youtube-ad-feedback';
const STYLE_ID = OVERLAY_ID + '-style';
if ( handoff ) {
    const shield = document.createElement('style');
    shield.textContent = '#talon-youtube-ad-feedback[data-mode="expired"] { display: none !important; }';
    (document.head || document.documentElement).appendChild(shield);
}
const PLAYER_SELECTOR = '.html5-video-player,#movie_player';
const LOGO_PATH = 'icons/icon128.png';
const PROTECTED_MODE = 'protected';
const EXPIRED_MODE = 'expired';
const OVERLAY_SOURCE = 'youtube_expired_overlay';
const SUPPORTED_SITE_LANGS = new Set([
    'en', 'de', 'fr', 'it', 'es', 'no', 'sv', 'da', 'fi', 'nl', 'ja', 'ko',
]);
const LANGUAGE_ALIASES = { nb: 'no', nn: 'no' };

const OVERLAY_CSS = `
#${OVERLAY_ID} {
    box-sizing: border-box;
    position: absolute;
    top: 50%;
    left: 50%;
    z-index: 2147483646;
    display: flex;
    align-items: center;
    gap: 18px;
    width: max-content;
    max-width: min(520px, calc(100% - 40px));
    min-height: 104px;
    padding: 16px 24px 16px 16px;
    border: 1px solid rgba(72, 210, 226, 0.8);
    border-radius: 22px;
    background: linear-gradient(135deg, rgba(8, 18, 35, 0.97), rgba(13, 35, 58, 0.95));
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.42), 0 0 0 1px rgba(255, 255, 255, 0.05) inset;
    color: #f8fafc;
    font-family: "Segoe UI", Roboto, Arial, sans-serif;
    font-size: 18px;
    line-height: 1.35;
    text-align: left;
    pointer-events: none;
    user-select: none;
    direction: ltr;
    opacity: 1;
    transform: translate(-50%, -50%) scale(1);
    transition: padding 180ms ease, min-height 180ms ease, opacity 180ms ease, transform 180ms ease;
    contain: layout style paint;
}

#${OVERLAY_ID} .talon-youtube-ad-feedback-logo-wrap {
    position: relative;
    display: grid;
    place-items: center;
    flex: 0 0 auto;
    width: 76px;
    height: 76px;
    border-radius: 50%;
    background: rgba(255, 255, 255, 0.96);
    box-shadow: 0 0 0 2px rgba(72, 210, 226, 0.45);
    transition: width 180ms ease, height 180ms ease;
}

#${OVERLAY_ID} .talon-youtube-ad-feedback-logo-wrap::after {
    content: "";
    position: absolute;
    inset: -5px;
    border: 2px solid rgba(72, 210, 226, 0.55);
    border-radius: inherit;
    animation: talon-youtube-ad-feedback-pulse 1.8s ease-out infinite;
}

#${OVERLAY_ID} .talon-youtube-ad-feedback-logo {
    display: block;
    width: 70px;
    height: 70px;
    border-radius: 50%;
    object-fit: contain;
    transition: width 180ms ease, height 180ms ease;
}

#${OVERLAY_ID} .talon-youtube-ad-feedback-copy {
    min-width: 0;
}

#${OVERLAY_ID} .talon-youtube-ad-feedback-title {
    color: #ffffff;
    font-size: 22px;
    font-weight: 700;
    letter-spacing: 0.01em;
    white-space: normal;
}

#${OVERLAY_ID} .talon-youtube-ad-feedback-detail {
    margin-top: 4px;
    color: #c8f5fa;
    font-size: 16px;
    font-weight: 500;
    white-space: normal;
}

#${OVERLAY_ID} .talon-youtube-ad-feedback-cta {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-top: 12px;
    padding: 9px 16px;
    border: 1px solid rgba(255, 255, 255, 0.72);
    border-radius: 999px;
    background: #45cfe0;
    box-shadow: 0 5px 14px rgba(0, 0, 0, 0.28);
    color: #071522;
    font-size: 15px;
    font-weight: 800;
    line-height: 1.2;
    text-decoration: none;
    pointer-events: auto;
    cursor: pointer;
}

#${OVERLAY_ID} .talon-youtube-ad-feedback-cta:hover,
#${OVERLAY_ID} .talon-youtube-ad-feedback-cta:focus-visible {
    background: #7be7f1;
    outline: 3px solid rgba(255, 255, 255, 0.82);
    outline-offset: 3px;
}

#${OVERLAY_ID}[data-mode="protected"] .talon-youtube-ad-feedback-cta {
    display: none;
}

#${OVERLAY_ID}[data-mode="expired"] {
    pointer-events: auto;
    max-width: min(590px, calc(100% - 40px));
    border-color: rgba(250, 187, 76, 0.92);
    background: linear-gradient(135deg, rgba(8, 18, 35, 0.98), rgba(44, 31, 20, 0.97));
}

#${OVERLAY_ID}[data-mode="expired"] .talon-youtube-ad-feedback-detail {
    color: #ffe2aa;
}

@keyframes talon-youtube-ad-feedback-pulse {
    0% { opacity: 0.7; transform: scale(0.92); }
    70%, 100% { opacity: 0; transform: scale(1.16); }
}

#${OVERLAY_ID}:where([data-size="narrow"]) {
    max-width: calc(100% - 24px);
    min-height: 82px;
    padding: 12px 16px 12px 12px;
}

#${OVERLAY_ID}:where([data-size="narrow"]) .talon-youtube-ad-feedback-logo-wrap {
    width: 60px;
    height: 60px;
}

#${OVERLAY_ID}:where([data-size="narrow"]) .talon-youtube-ad-feedback-logo {
    width: 55px;
    height: 55px;
}

#${OVERLAY_ID}:where([data-size="narrow"]) .talon-youtube-ad-feedback-title {
    font-size: 18px;
}

#${OVERLAY_ID}:where([data-size="narrow"]) .talon-youtube-ad-feedback-detail {
    font-size: 14px;
}

#${OVERLAY_ID}[data-mode="expired"]:where([data-size="narrow"]) {
    gap: 12px;
    min-height: 0;
    padding: 12px;
}

#${OVERLAY_ID}[data-mode="expired"]:where([data-size="narrow"]) .talon-youtube-ad-feedback-logo-wrap {
    width: 40px;
    height: 40px;
}

#${OVERLAY_ID}[data-mode="expired"]:where([data-size="narrow"]) .talon-youtube-ad-feedback-logo {
    width: 36px;
    height: 36px;
}

#${OVERLAY_ID}[data-mode="expired"]:where([data-size="narrow"]) .talon-youtube-ad-feedback-title {
    font-size: 16px;
}

#${OVERLAY_ID}[data-mode="expired"]:where([data-size="narrow"]) .talon-youtube-ad-feedback-detail {
    display: none;
}

#${OVERLAY_ID}[data-mode="expired"]:where([data-size="narrow"]) .talon-youtube-ad-feedback-cta {
    margin-top: 8px;
    padding: 7px 12px;
    font-size: 14px;
}

#${OVERLAY_ID}[data-daily="handling"] { pointer-events: none; }
#${OVERLAY_ID}[data-daily="handling"] .talon-youtube-ad-feedback-detail,
#${OVERLAY_ID}[data-daily="restore"] .talon-youtube-ad-feedback-detail { display: none; }
#${OVERLAY_ID}[data-daily] button {
    font: 700 15px/1.2 "Segoe UI", Roboto, sans-serif;
    cursor: pointer; pointer-events: auto; border: none;
}
#${OVERLAY_ID}[data-daily] .talon-daily-skip,
#${OVERLAY_ID}[data-daily] .talon-youtube-ad-feedback-cta {
    box-sizing: border-box; max-width: 100%; white-space: normal; overflow-wrap: anywhere;
}
#${OVERLAY_ID} .talon-daily-skip {
    border-radius: 24px; margin: 10px 14px 0 0; padding: 9px 18px; color: #071522; background: #63e2ec;
}
#${OVERLAY_ID} .talon-daily-skip:hover { background: #aff8ff; }
#${OVERLAY_ID} .talon-daily-close {
    position: absolute; top: 6px; right: 6px; padding: 5px; min-width: 26px;
    background: transparent; color: #d2e4f5; border-radius: 6px;
}
#${OVERLAY_ID}[data-daily] button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
/* Share one centered layout across every daily state. */
#${OVERLAY_ID}[data-banner] {
    width: min(590px, calc(100% - 40px));
    min-height: 160px;
    padding-right: 36px;
    white-space: normal;
    overflow-wrap: anywhere;
    transition: none;
}
#${OVERLAY_ID}[data-banner] .talon-daily-skip {
    margin: 16px 18px 0 0; padding: 11px 19px; font-weight: 800;
    background: #45cfe0; box-shadow: 0 5px 14px #0004;
}
#${OVERLAY_ID}[data-banner] .talon-daily-skip:hover { background: #7be7f1; }
#${OVERLAY_ID}[data-banner]:not([data-size="regular"]) {
    width: max-content; max-width: min(540px, calc(100% - 12px));
    min-height: 0; padding: 8px 32px 8px 10px; border-radius: 16px;
}
#${OVERLAY_ID}[data-banner]:not([data-size="regular"]) .talon-youtube-ad-feedback-logo-wrap {
    display: none;
}
#${OVERLAY_ID}[data-banner]:not([data-size="regular"]) .talon-youtube-ad-feedback-title {
    font-size: 15px; line-height: 1.2;
}
#${OVERLAY_ID}[data-banner]:not([data-size="regular"]) .talon-youtube-ad-feedback-detail {
    font-size: 13px; line-height: 1.2;
}
#${OVERLAY_ID}[data-banner]:not([data-size="regular"]) .talon-youtube-ad-feedback-cta {
    margin-top: 6px; padding: 5px 10px; font-size: 13px;
}
#${OVERLAY_ID}[data-banner]:not([data-size="regular"]) .talon-daily-skip {
    margin: 6px 10px 0 0; padding: 6px 10px; font-size: 13px;
}
#${OVERLAY_ID}[data-daily="ready"] .talon-youtube-ad-feedback-cta {
    color: #ffe2aa; text-decoration: underline; text-underline-offset: 3px;
    font-weight: 600; background: none; box-shadow: none; border: 0;
    padding: 7px 0;
}
#${OVERLAY_ID}[data-daily="ready"]:not([data-size="regular"]) .talon-youtube-ad-feedback-cta {
    padding: 4px 0; margin-top: 4px;
}
#${OVERLAY_ID}[data-banner][data-size="narrow"] { padding-block: 6px; }
#${OVERLAY_ID}[data-daily="used"][data-size="narrow"] .talon-youtube-ad-feedback-title {
    display: none;
}
#${OVERLAY_ID}[data-daily="used"][data-size="narrow"] .talon-youtube-ad-feedback-detail {
    display: block; margin-top: 0; font-size: 12px;
}
#${OVERLAY_ID}[data-banner][data-size="narrow"] .talon-youtube-ad-feedback-cta {
    margin-top: 4px; font-size: 12px;
}
#${OVERLAY_ID}[data-daily="used"][data-size="narrow"] .talon-youtube-ad-feedback-cta {
    padding: 4px 9px;
}
/* If only a strip is clear of native Skip, retain the primary action and Close. */
#${OVERLAY_ID}[data-banner][data-size="strip"]:not([data-daily="handling"]) .talon-youtube-ad-feedback-title,
#${OVERLAY_ID}[data-banner][data-size="strip"] .talon-youtube-ad-feedback-detail,
#${OVERLAY_ID}[data-daily="ready"][data-size="strip"] .talon-youtube-ad-feedback-cta {
    display: none;
}
#${OVERLAY_ID}[data-banner][data-size="strip"] :is(.talon-daily-skip,.talon-youtube-ad-feedback-cta) {
    margin: 0; padding: 5px 9px; font-size: 12px;
}

@media (prefers-reduced-motion: reduce) {
    #${OVERLAY_ID},
    #${OVERLAY_ID} * {
        animation: none !important;
        transition: none !important;
    }
}
`;

const createController = env => {
    const win = env.window || env;
    const doc = env.document;
    const messages = new Map();
    let active = false;
    let mode = PROTECTED_MODE;
    let overlayElement;
    let styleElement;
    let titleElement;
    let detailElement;
    let ctaElement;
    let daily, protectedPlayer;
    let listening = false;

    // Resolve packaged translations only when the overlay needs them. Keeping
    // this synchronous avoids delaying the ad feedback or fetching page data.
    const text = (key, fallback) => {
        if ( messages.has(key) ) { return messages.get(key); }
        let value = fallback;
        try {
            const i18n = env.chrome?.i18n || win.chrome?.i18n;
            const translated = i18n?.getMessage?.(key);
            if (
                typeof translated === 'string' &&
                translated.trim() !== '' &&
                translated !== key
            ) {
                value = translated;
            }
        } catch {
        }
        messages.set(key, value);
        return value;
    };

    const removeElement = element => {
        if ( !element ) { return; }
        try {
            element.remove?.();
        } catch {
        }
    };

    const findPlayer = () => {
        try {
            return doc.querySelector?.(PLAYER_SELECTOR) || null;
        } catch {
        }
        return null;
    };

    const extensionUrl = path => {
        try {
            const getURL = env.chrome?.runtime?.getURL ||
                win.chrome?.runtime?.getURL;
            if ( typeof getURL === 'function' ) {
                return getURL(path);
            }
        } catch {
        }
        return path;
    };

    const trialExpiredUrl = () => {
        let baseUrl = 'https://talondefender.com';
        try {
            const getManifest = env.chrome?.runtime?.getManifest ||
                win.chrome?.runtime?.getManifest;
            const homepage = getManifest?.()?.homepage_url;
            if ( typeof homepage === 'string' && homepage.trim() !== '' ) {
                const parsed = new URL(homepage.trim());
                if ( parsed.protocol === 'https:' ) {
                    parsed.hash = '';
                    parsed.search = '';
                    baseUrl = parsed.toString().replace(/\/+$/, '');
                }
            }
        } catch {
        }
        let language = 'en';
        try {
            const i18n = env.chrome?.i18n || win.chrome?.i18n;
            const rawLanguage = String(i18n?.getUILanguage?.() || '').toLowerCase();
            const baseLanguage = rawLanguage.split(/[-_]/)[0];
            const resolved = LANGUAGE_ALIASES[baseLanguage] || baseLanguage;
            if ( SUPPORTED_SITE_LANGS.has(resolved) ) {
                language = resolved;
            }
        } catch {
        }
        const url = new URL(`${baseUrl}/${language}/trial-expired/`);
        url.searchParams.set('source', OVERLAY_SOURCE);
        return url.toString();
    };

    const ensureStyle = () => {
        try {
            const existing = doc.getElementById?.(STYLE_ID);
            if ( existing ) {
                styleElement = existing;
                return existing;
            }
            const style = doc.createElement?.('style');
            if ( !style ) { return null; }
            style.id = STYLE_ID;
            style.textContent = OVERLAY_CSS;
            const parent = doc.head || doc.documentElement;
            parent?.appendChild?.(style);
            styleElement = style;
            return style;
        } catch {
        }
        return null;
    };

    const append = (parent, child) => {
        if ( typeof parent?.appendChild === 'function' ) {
            parent.appendChild(child);
            return true;
        }
        if ( typeof parent?.append === 'function' ) {
            parent.append(child);
            return true;
        }
        return false;
    };

    const createOverlay = () => {
        const root = doc.createElement?.('div');
        const logoWrap = doc.createElement?.('div');
        const logo = doc.createElement?.('img');
        const copy = doc.createElement?.('div');
        const title = doc.createElement?.('div');
        const detail = doc.createElement?.('div');
        const cta = doc.createElement?.('a');
        if ( !root || !logoWrap || !logo || !copy || !title || !detail || !cta ) {
            return null;
        }

        root.id = OVERLAY_ID;
        root.setAttribute?.('data-state', 'expanded');
        root.setAttribute?.('data-mode', mode);
        root.setAttribute?.('role', 'status');
        // Keep the whole interactive card, including its logo and padding,
        // separate from the ad and the player's own click handlers.
        for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup',
            'touchstart', 'touchend', 'click', 'dblclick', 'auxclick']) {
            root.addEventListener?.(type, event => {
                if (mode === EXPIRED_MODE) event.stopPropagation();
            });
        }

        logoWrap.className = 'talon-youtube-ad-feedback-logo-wrap';
        logo.className = 'talon-youtube-ad-feedback-logo';
        logo.src = extensionUrl(LOGO_PATH);
        logo.alt = '';
        logo.setAttribute?.('aria-hidden', 'true');

        copy.className = 'talon-youtube-ad-feedback-copy';
        title.className = 'talon-youtube-ad-feedback-title';
        detail.className = 'talon-youtube-ad-feedback-detail';
        cta.className = 'talon-youtube-ad-feedback-cta';
        cta.href = trialExpiredUrl();
        cta.target = '_blank';
        cta.rel = 'noopener noreferrer';
        cta.textContent = text('youtubeAdFeedbackRestoreButton', 'Restore Talon Defender');
        cta.setAttribute?.('aria-label', text(
            'youtubeAdFeedbackRestoreAria',
            'Restore Talon Defender (view plans)'
        ));

        append(logoWrap, logo);
        append(copy, title);
        append(copy, detail);
        if (daily) {
            root.setAttribute('data-daily', daily.status);
            if (daily.status === 'used') {
                detail.id = OVERLAY_ID + '-detail';
                root.setAttribute('aria-describedby', detail.id);
            }
            root.setAttribute('data-banner', '');
            const button = (className, label, handler) => {
                const node = doc.createElement('button');
                node.type = 'button';
                node.className = className;
                node.textContent = label;
                for (const type of ['pointerdown','mousedown','mouseup','keydown','keyup','dblclick']) {
                    node.addEventListener(type, event => event.stopPropagation());
                }
                node.addEventListener('click', event => {
                    event.stopPropagation();
                    if (!event.isTrusted || !node.isConnected || node.disabled) return;
                    handler();
                });
                append(copy, node);
                return node;
            };
            if (daily.status === 'ready') {
                // Keep the focused button across ad transitions. Its action
                // must always belong to the latest offer in this player.
                button('talon-daily-skip', text('youtubeDailySkip', 'Skip Ad for Free'), () => daily?.use?.());
            }
            if (daily.status !== 'handling') {
                const close = button('talon-daily-close', '×', daily.dismiss);
                close.setAttribute('aria-label', text('youtubeDailyClose', 'Dismiss'));
                cta.addEventListener('click', event => event.stopPropagation());
            }
        }
        if (daily?.status !== 'handling') append(copy, cta);
        append(root, logoWrap);
        append(root, copy);
        titleElement = title;
        detailElement = detail;
        ctaElement = cta;
        return root;
    };

    const updateOverlayContent = () => {
        if ( !overlayElement ) { return; }
        overlayElement.setAttribute?.('data-mode', mode);
        if ( mode === EXPIRED_MODE ) {
            if (daily?.status === 'handling') {
                const headline = text('youtubeAdFeedbackActiveTitle', 'Talon Defender is shortening this ad');
                if (titleElement.textContent !== headline) titleElement.textContent = headline;
                overlayElement.setAttribute('role', 'status');
                overlayElement.setAttribute('aria-label', headline);
                return;
            }
            overlayElement.setAttribute?.('role', 'region');
            if (daily?.status === 'restore' || daily?.status === 'used') {
                const headline = text('youtubeAdFeedbackExpiredTitle', 'Talon Defender could skip ads like this');
                if (titleElement.textContent !== headline) titleElement.textContent = headline;
                overlayElement.setAttribute('aria-label', headline);
                if (daily.status === 'used') {
                    const detail = text('youtubeDailyUsed',
                        "You've used today's free ad skip. Reactivate your protection to skip YouTube ads automatically.");
                    if (detailElement.textContent !== detail) detailElement.textContent = detail;
                }
                // createOverlay already supplies the localized restore link and accessible name.
                return;
            }
            if (daily?.status === 'ready') {
                const headline = text('youtubeDailyReady', 'Want to skip this YouTube ad?');
                if (titleElement.textContent !== headline) titleElement.textContent = headline;
                overlayElement.setAttribute('aria-label', 'Talon Defender. ' + headline);
                const link = text('youtubeDailyUpgrade', 'Skip Unlimited Ads');
                if (ctaElement.textContent !== link) ctaElement.textContent = link;
                ctaElement.setAttribute('aria-label', link);
                return;
            }
            overlayElement.setAttribute?.(
                'aria-label',
                text('youtubeAdFeedbackExpiredAria',
                    'Talon Defender could skip ads like this. Your protection is paused. Reactivate to skip annoying YouTube ads.')
            );
            if ( titleElement ) {
                titleElement.textContent = text('youtubeAdFeedbackExpiredTitle',
                    'Talon Defender could skip ads like this');
            }
            if ( detailElement ) {
                detailElement.textContent = text('youtubeAdFeedbackExpiredDetail',
                    'Your protection is paused. Reactivate to skip annoying YouTube ads');
            }
            if ( ctaElement ) { ctaElement.href = trialExpiredUrl(); }
            return;
        }
        overlayElement.setAttribute?.('role', 'status');
        overlayElement.setAttribute?.(
            'aria-label',
            text('youtubeAdFeedbackActiveAria',
                'Talon Defender is shortening this YouTube ad and getting you back to your video faster.')
        );
        if ( titleElement ) {
            titleElement.textContent = text('youtubeAdFeedbackActiveTitle',
                'Talon Defender is shortening this ad');
        }
        if ( detailElement ) {
            detailElement.textContent = text('youtubeAdFeedbackActiveDetail',
                'Getting you back to your video faster.');
        }
    };

    const overlaySize = (player, available) => {
        const width = Number(player.clientWidth) || 0;
        const height = daily ? Number(player.clientHeight) : 0;
        if (daily) {
            if (available < 104) return 'strip';
            if (width < 360 || height < 202 || available < 152) return 'narrow';
            if (width < 600 || height < 340 || available < 224) return 'medium';
            return 'regular';
        }
        return (width > 0 && width <= 520) || (height > 0 && height < 190) ? 'narrow' : 'regular';
    };

    const nativeSelector = '.ytp-skip-ad-button,.ytp-ad-skip-button,.ytp-ad-skip-button-modern,' +
        '.ytp-ad-skip-button-slot,[id^="skip-button:"]';
    const avoidNativeSkip = root => root?.hasAttribute?.('data-banner');
    const placeOverlay = player => {
        const root = overlayElement;
        if (!root) return;
        const avoid = avoidNativeSkip(root);
        let top = 0, bottom = player.clientHeight;
        if (avoid) {
            const box = player.getBoundingClientRect();
            const scale = box.height / player.clientHeight || 1;
            for (const button of player.querySelectorAll(nativeSelector)) {
                if (button.closest(PLAYER_SELECTOR) !== player ||
                    button.checkVisibility?.({checkVisibilityCSS:true, checkOpacity:true}) === false) continue;
                const r = button.getBoundingClientRect();
                if (!r.width || !r.height || r.height > box.height / 2 ||
                    r.top >= box.bottom || r.bottom <= box.top || r.left >= box.right || r.right <= box.left) continue;
                const above = (r.top - box.top) / scale - 5;
                const below = (r.bottom - box.top) / scale + 5;
                if (above - top >= bottom - below) bottom = Math.min(bottom, above);
                else top = Math.max(top, below);
            }
        }
        const space = bottom - top;
        const setSize = size => {
            if (root.getAttribute('data-size') !== size) root.setAttribute('data-size', size);
        };
        const size = overlaySize(player, space);
        setSize(size);
        if (!avoid) return;
        // Use the rendered translation's height and avoid moving a button
        // unless the native control really needs the space.
        if (root.offsetHeight > space) setSize('strip');
        const half = root.offsetHeight / 2;
        const y = Math.max(top + half, Math.min(player.clientHeight / 2, bottom - half));
        const value = y === player.clientHeight / 2 ? '' : y + 'px';
        if (root.style.top !== value) root.style.top = value;
    };

    let placementObserver, playerResize;
    const watchPlacement = player => {
        if (!avoidNativeSkip(overlayElement)) return;
        // Theater mode and responsive layouts can shrink the player without
        // changing its controls. Refit before the next frame is painted.
        if (!playerResize && win.ResizeObserver) {
            playerResize = new win.ResizeObserver(() => {
                if (daily?.player === player) placeOverlay(player);
            });
            playerResize.observe(player);
        }
        if (placementObserver || !win.MutationObserver) return;
        // A native button can arrive between the normal feedback polls.
        placementObserver = new win.MutationObserver(records => {
            if (daily?.player !== player) return;
            if (records.some(record => record.type === 'attributes'
                ? record.target.matches(nativeSelector)
                : [...record.addedNodes, ...record.removedNodes].some(node =>
                    node.matches?.(nativeSelector) || node.querySelector?.(nativeSelector)))) {
                placeOverlay(player);
            }
        });
        placementObserver.observe(player, {subtree:true, childList:true, attributeFilter:['class','style','hidden']});
    };
    const removeOverlay = () => {
        playerResize?.disconnect();
        playerResize = undefined;
        placementObserver?.disconnect();
        placementObserver = undefined;
        removeElement(overlayElement);
        overlayElement = undefined;
    };

    const ensureOverlay = () => {
        const player = daily?.player || protectedPlayer || findPlayer();
        if ( player === null ) { return { root: null, created: false }; }
        ensureStyle();
        let created = false;
        if ( !overlayElement && !daily ) {
            try {
                overlayElement = doc.getElementById?.(OVERLAY_ID) || null;
            } catch {
                overlayElement = null;
            }
        }
        if ( !overlayElement ) {
            overlayElement = createOverlay();
            created = overlayElement !== null;
        }
        if ( overlayElement && overlayElement.parentElement !== player ) {
            append(player, overlayElement);
        }
        updateOverlayContent();
        placeOverlay(player);
        watchPlacement(player);
        overlayElement?.setAttribute?.(
            'data-state',
            'expanded'
        );
        return { root: overlayElement, created };
    };

    const setActive = (value, options = {}) => {
        const requestedMode = options?.mode === EXPIRED_MODE
            ? EXPIRED_MODE
            : PROTECTED_MODE;
        const nextActive = value === true;
        if ( nextActive === false ) {
            if (
                options?.mode !== undefined &&
                active &&
                mode !== requestedMode
            ) {
                return false;
            }
            const changed = active || overlayElement !== undefined;
            active = false;
            removeOverlay();
            titleElement = undefined;
            detailElement = undefined;
            ctaElement = undefined;
            daily = protectedPlayer = undefined;
            return changed;
        }

        if ( listening === false ) {
            win.addEventListener?.('pagehide', stop);
            listening = true;
        }
        const nextDaily = requestedMode === EXPIRED_MODE ? options.daily ?? options.reminder : undefined;
        if (daily?.status !== nextDaily?.status || daily?.player !== nextDaily?.player) {
            removeOverlay();
        }
        daily = nextDaily;
        protectedPlayer = requestedMode === PROTECTED_MODE ? options.player : undefined;
        active = true;
        mode = requestedMode;
        const { root } = ensureOverlay();
        if ( root === null ) { return false; }
        return true;
    };

    const refresh = () => {
        if ( active ) { setActive(true, { mode, daily, player: protectedPlayer }); }
    };

    const stop = (options = {}) => {
        if ( options?.mode && active && mode !== options.mode ) { return; }
        setActive(false);
        removeElement(styleElement);
        styleElement = undefined;
        win.removeEventListener?.('pagehide', stop);
        listening = false;
    };

    return {
        revision: 4,
        isActive: () => active,
        getMode: () => mode,
        refresh,
        setActive,
        stop,
    };
};

if ( global.__talonYoutubeAdFeedbackTest === true ) {
    global.__talonYoutubeAdFeedbackCreateController = createController;
    return;
}

const controller = createController(global);
global.TalonYoutubeAdFeedbackController = controller;

})(globalThis);

void 0;
