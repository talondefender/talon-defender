/******************************************************************************/
// Important!
// Isolate from global scope
(function talonYoutubeAdSkip(global) {

if ( global.TalonYoutubeAdSkipController ) {
    if ( global.TalonYoutubeAdSkipController.revision === 2 ) {
        global.TalonYoutubeAdSkipController.refresh?.();
    }
    return;
}

// BEGIN shared YouTube playback decisions
function createTalonPlaybackDecisions() {
    const adRate = 16;

    function visible(node, styleOf) {
        if (!node || node.isConnected === false) return false;
        const rects = node.getClientRects?.();
        if (rects && !Array.from(rects).some(rect => rect.width > 0 && rect.height > 0)) return false;
        if (node.checkVisibility && !node.checkVisibility({checkOpacity: true, checkVisibilityCSS: true})) return false;
        for (let parent = node; parent; parent = parent.parentElement) {
            if (parent.hidden || parent.inert || parent.getAttribute?.('aria-hidden') === 'true') return false;
            // checkVisibility includes ancestor opacity. On older engines or test DOMs, walk styles.
            if (!node.checkVisibility) {
                const style = styleOf(parent);
                if (style && (style.display === 'none' || style.visibility === 'hidden' ||
                    style.visibility === 'collapse' || style.opacity === '0')) return false;
            }
        }
        return true;
    }

    function owner(candidates, isVisible) {
        const shown = candidates.filter(video => !video.ended && isVisible(video));
        const main = shown.filter(video => video.matches('.html5-main-video'));
        const pool = main.length ? main : shown;
        if (pool.length === 1) return pool[0];
        const playing = pool.filter(video => !video.paused);
        return playing.length === 1 ? playing[0] : null;
    }

    function preferences(video, saved) {
        if (!saved) return {rate: video.playbackRate, muted: video.muted};
        if (video.playbackRate !== adRate) saved.rate = video.playbackRate;
        if (!video.muted) saved.muted = false;
        return saved;
    }

    function restore(video, saved) {
        // Restore only values Talon still owns. A changed rate or mute setting can belong to the viewer.
        try { if (video.playbackRate === adRate) video.playbackRate = saved.rate; } catch {}
        try { if (video.muted) video.muted = saved.muted; } catch {}
    }

    function ordinal(text) {
        const match = text.match(/\b(\d{1,2})\s*(?:of|\/|sur|de|von)\s*(\d{1,2})\b/i);
        if (!match || +match[1] < 1 || +match[1] > +match[2]) return null;
        return {index: +match[1], total: +match[2]};
    }

    function boundary(previous, video) {
        return previous.boundary || previous.video !== video || previous.src !== video.currentSrc ||
            video.currentTime + 0.5 < previous.lastPosition;
    }

    function nextPodSignal(previous, position, video) {
        if (!video || video.ended || video.readyState < 2 || !boundary(previous, video)) return false;
        if ((position.knownBadge || position.sponsored) && position.index > (previous.index || 1) &&
            (!previous.total || position.total === previous.total)) return true;
        return previous.seconds != null && position.seconds != null && position.seconds > previous.seconds + 1;
    }

    return {adRate, visible, owner, preferences, restore, ordinal, boundary, nextPodSignal};
}
// END shared YouTube playback decisions

const playback = createTalonPlaybackDecisions();
const SUBSYSTEM_ID = 'youtubeAdSkip';
const AD_PLAYBACK_RATE = playback.adRate;
const CHECK_INTERVAL_MS = 500;
const HIDDEN_CHECK_INTERVAL_MS = 1500;
const MUTATION_TICK_DELAY_MS = 750;
const NOTICE_CHECK_INTERVAL_MS = 1500;
const SKIP_CLICK_COOLDOWN_MS = 1000;
const GUARD_READY_TIMEOUT_MS = 250;
const AD_SURFACE_STYLE_ID = 'talon-youtube-ad-skip-style';

const YOUTUBE_HOST_RE = /(^|\.)youtube(?:-nocookie)?\.com$/i;
const INTERRUPTION_NOTICE_RE = /\bexperiencing\s+interruptions\b/i;

const AD_STATE_SELECTOR = [
    '.html5-video-player.ad-showing',
    '#movie_player.ad-showing',
].join(',');

const AD_INDICATOR_SELECTOR = [
    '.ytp-ad-badge',
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-container',
].join(',');

const PLAYER_SELECTOR = '.html5-video-player,#movie_player';

const SKIP_BUTTON_SELECTOR = [
    '.ytp-ad-skip-button',
    '.ytp-ad-skip-button-modern',
    '.ytp-ad-skip-button-container button',
    '.ytp-skip-ad-button',
    '[class*="ytp-ad-skip"]',
    '[class*="ytp-skip-ad"]',
    '[class*="skip-ad"]',
    'button.ytp-ad-skip-button',
    'button.ytp-skip-ad-button',
    'button[class*="ytp-ad-skip"]',
    'button[class*="ytp-skip-ad"]',
    'button[class*="skip-ad"]',
    '[id^="skip-button"]',
    '[id*="skip-button"] button',
    'button[aria-label*="Skip ad"]',
    'button[aria-label*="Skip Ad"]',
    'button[aria-label*="Skip ads"]',
    'button[aria-label*="Skip Ads"]',
    'button[aria-label*="skip ad"]',
    'button[aria-label*="skip ads"]',
    'button[title*="Skip ad"]',
    'button[title*="Skip Ad"]',
    'button[title*="Skip ads"]',
    'button[title*="Skip Ads"]',
    'button[title*="skip ad"]',
    'button[title*="skip ads"]',
].join(',');

const SKIP_BUTTON_FALLBACK_SELECTOR = 'button,[role="button"]';
const SKIP_ACTIVATION_SELECTOR = 'button,[role="button"],a';
const LEGACY_SKIP_CONTROL_SELECTOR = '.ytp-ad-skip-button,.ytp-ad-skip-button-modern,.ytp-skip-ad-button';
const SKIP_BUTTON_FALLBACK_TEXT_RE =
    /\bskip\s+(?:ad|ads)\b|\bskip\b.{0,24}\b(?:ad|ads)\b|\b(?:ad|ads)\b.{0,24}\bskip\b/i;

const AD_SURFACE_CSS = [
    '.ytp-ad-overlay-container,',
    '.ytp-ad-image-overlay,',
    '.ytp-ad-text-overlay,',
    '.ytp-ad-survey,',
    '.ytp-ad-companion-slot,',
    '.ytp-ad-player-overlay-layout__player-card-container,',
    '.ytp-ad-player-overlay-layout__ad-info-container,',
    '.ytp-ad-player-overlay-layout__ad-disclosure-banner-container,',
    'ytd-companion-slot-renderer,',
    'yt-mealbar-promo-renderer,',
    'ytd-ad-slot-renderer {',
    '  display: none !important;',
    '  visibility: hidden !important;',
    '}',
].join('\n');

const INTERRUPTION_NOTICE_SELECTOR = [
    'tp-yt-paper-toast',
    'yt-notification-action-renderer',
    'ytd-popup-container',
    '.ytp-popup',
    '.ytp-toast',
    '[role="alert"]',
    '[aria-live]',
].join(',');

const createController = env => {
    const win = env.window || env;
    const doc = env.document;
    const videoStates = new Map();
    const hiddenNotices = new Map();
    let active = true;
    let generation = 0;
    let queuedFrame;
    let queuedTimer;
    let ownedStyle;
    const ownedListeners = [];
    const listen = (target, type, handler) => {
        target?.addEventListener?.(type, handler);
        ownedListeners.push({ target, type, handler });
    };
    let playerObserver;
    let observedPlayer;
    let intervalId;
    let lastAdState = false;
    let tickScheduled = false;
    let lastNoticeCheckAt = 0;
    let noticeScanPending = false;
    let lastSkipClickAt = 0;
    let skipTransitionUntil = 0;
    let skipSource;
    let skipActivationCount = 0;

    const markState = value => {
        try {
            doc.documentElement?.setAttribute('data-talon-youtube-ad-skip', value);
        } catch {
        }
    };

    const markSkipActivation = element => {
        skipActivationCount += 1;
        try {
            doc.documentElement?.setAttribute(
                'data-talon-youtube-skip-activations',
                String(skipActivationCount)
            );
            const label = [
                element?.getAttribute?.('aria-label'),
                element?.getAttribute?.('title'),
                element?.textContent,
            ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim().slice(0, 80);
            if ( label ) {
                doc.documentElement?.setAttribute('data-talon-youtube-last-skip-label', label);
            }
        } catch {
        }
    };

    const isYouTubeHost = () =>
        YOUTUBE_HOST_RE.test(String(win.location?.hostname || ''));

    const queryAll = selector => {
        try {
            return Array.from(doc.querySelectorAll(selector));
        } catch {
        }
        return [];
    };

    const queryOne = selector => {
        try {
            return doc.querySelector(selector);
        } catch {
        }
        return null;
    };

    const installAdSurfaceStyle = () => {
        try {
            if ( doc.getElementById?.(AD_SURFACE_STYLE_ID) !== null ) { return true; }
            const style = doc.createElement?.('style');
            if ( !style ) { return false; }
            ownedStyle = style;
            style.id = AD_SURFACE_STYLE_ID;
            style.textContent = AD_SURFACE_CSS;
            const parent = doc.head || doc.documentElement;
            if ( typeof parent?.appendChild === 'function' ) {
                parent.appendChild(style);
                return true;
            }
            if ( typeof parent?.append === 'function' ) {
                parent.append(style);
                return true;
            }
        } catch {
        }
        return false;
    };

    const elementIsActionable = element => {
        if ( !element ) { return false; }
        try {
            if ( element.disabled === true || element.hidden === true ) { return false; }
            if ( element.getAttribute?.('aria-disabled') === 'true' ) { return false; }
            return playback.visible(element, node => win.getComputedStyle?.(node));
        } catch {
            return false;
        }
    };

    const skipControlLooksLikeAdSkip = element => {
        try {
            if ( element.matches?.(SKIP_BUTTON_SELECTOR) ) { return true; }
        } catch {
        }
        const text = [
            element.getAttribute?.('aria-label'),
            element.getAttribute?.('title'),
            element.textContent,
        ].filter(Boolean).join(' ');
        if ( SKIP_BUTTON_FALLBACK_TEXT_RE.test(text) ) { return true; }
        // A short label is safe only inside the very player showing an ad.
        // It must not turn unrelated Skip/navigation controls into ad signals.
        const label = element.getAttribute?.('aria-label') ||
            element.getAttribute?.('title') || element.textContent || '';
        if ( /^skip$/i.test(String(label).trim()) === false ) { return false; }
        try {
            return element.closest?.(PLAYER_SELECTOR)?.matches?.(AD_STATE_SELECTOR) === true;
        } catch {
        }
        return false;
    };

    const skipButtonCandidates = () => {
        const candidates = [];
        const seen = new Set();
        const addCandidate = element => {
            if ( !element || seen.has(element) ) { return; }
            seen.add(element);
            candidates.push(element);
        };
        for ( const element of queryAll(SKIP_BUTTON_SELECTOR) ) {
            try {
                const control = element.closest?.(SKIP_ACTIVATION_SELECTOR);
                if ( control ) {
                    addCandidate(control);
                    continue;
                }
                const children = Array.from(element.querySelectorAll?.(SKIP_ACTIVATION_SELECTOR) || []);
                if ( children.length !== 0 ) {
                    for ( const child of children ) { addCandidate(child); }
                    continue;
                }
                // Keep role-less legacy controls, but never count a container,
                // countdown, or label as a successful button activation.
                if ( element.matches?.(LEGACY_SKIP_CONTROL_SELECTOR) ) {
                    addCandidate(element);
                }
            } catch {
            }
        }
        for ( const button of queryAll(SKIP_BUTTON_FALLBACK_SELECTOR) ) {
            if ( skipControlLooksLikeAdSkip(button) ) {
                addCandidate(button);
            }
        }
        return candidates;
    };

    const dispatchSkipActivationEvents = button => {
        // The page-world guard records only native Skip-control callbacks.
        // Current players reject synthetic DOM clicks before running them.
        try {
            if ( typeof win.CustomEvent === 'function' ) {
                const request = new win.CustomEvent('talon-youtube-native-skip', {
                    bubbles: true, composed: true, cancelable: true,
                });
                if ( button.dispatchEvent(request) === false ) {
                    markSkipActivation(button);
                    return true;
                }
            }
        } catch { }
        const eventTypes = [
            'pointerover',
            'mouseover',
            'pointerdown',
            'mousedown',
            'pointerup',
            'mouseup',
        ];
        try {
            button.focus?.({ preventScroll: true });
        } catch {
        }
        for ( const type of eventTypes ) {
            try {
                const Ctor = type.startsWith('pointer') && typeof win.PointerEvent === 'function'
                    ? win.PointerEvent
                    : win.MouseEvent;
                if ( typeof Ctor !== 'function' ) { continue; }
                const buttons = type.endsWith('down') ? 1 : 0;
                const event = new Ctor(type, {
                    bubbles: true,
                    button: 0,
                    buttons,
                    cancelable: true,
                    composed: true,
                    view: win,
                });
                button.dispatchEvent?.(event);
            } catch {
            }
        }
        let dispatched = false;
        try {
            button.click();
            dispatched = true;
        } catch {
            try {
                button.dispatchEvent(new win.MouseEvent('click', {
                    bubbles: true, button: 0, cancelable: true, composed: true, view: win,
                }));
                dispatched = true;
            } catch {
            }
        }
        if ( dispatched ) { markSkipActivation(button); }
        return dispatched;
    };

    const clickSkipButtons = () => {
        const now = Date.now();
        if ( now - lastSkipClickAt < SKIP_CLICK_COOLDOWN_MS ) { return false; }
        for ( const button of skipButtonCandidates() ) {
            if ( elementIsActionable(button) === false ) { continue; }
            // YouTube can start switching media inside its native click handler,
            // before its ad classes disappear. Hand it the user's media state.
            const player = button.closest?.(PLAYER_SELECTOR);
            const video = player && ownedVideo(player);
            const position = video && playerPodPosition(player);
            const source = position?.index || position?.seconds != null
                ? {player, video, src: video.currentSrc, lastPosition: video.currentTime, ...position} : null;
            restoreVideos();
            if ( dispatchSkipActivationEvents(button) ) {
                lastSkipClickAt = now;
                skipTransitionUntil = now + SKIP_CLICK_COOLDOWN_MS;
                skipSource = source;
                return true;
            }
        }
        return false;
    };

    const isAdShowing = () => {
        if ( queryOne(AD_STATE_SELECTOR) !== null ) { return true; }
        if ( queryAll(AD_INDICATOR_SELECTOR).some(elementIsActionable) ) { return true; }
        return skipButtonCandidates().some(elementIsActionable);
    };

    const restoreNotice = (element, saved) => {
            for ( const [property, owned] of [ ['display', 'none'], ['visibility', 'hidden'] ] ) {
                if ( element.style?.getPropertyValue?.(property) !== owned || element.style?.getPropertyPriority?.(property) !== 'important' ) { continue; }
                element.style.setProperty(property, saved[property], saved[`${property}Priority`]);
            }
            if ( element.hidden === true ) { element.hidden = saved.hidden; }
            if ( element.getAttribute?.('aria-hidden') === 'true' ) {
                if ( saved.aria === null || saved.aria === undefined ) { element.removeAttribute?.('aria-hidden'); }
                else { element.setAttribute?.('aria-hidden', saved.aria); }
            }
    };

    const hideInterruptionNotice = element => {
        const text = String(element?.textContent || '');
        if ( INTERRUPTION_NOTICE_RE.test(text) === false ) { return false; }
        if ( hiddenNotices.has(element) === false ) {
            if ( hiddenNotices.size >= 256 ) { return false; }
            hiddenNotices.set(element, {
                hidden: element.hidden,
                aria: element.getAttribute?.('aria-hidden'),
                display: element.style?.getPropertyValue?.('display') || '',
                displayPriority: element.style?.getPropertyPriority?.('display') || '',
                visibility: element.style?.getPropertyValue?.('visibility') || '',
                visibilityPriority: element.style?.getPropertyPriority?.('visibility') || '',
            });
        }
        try {
            element.style?.setProperty?.('display', 'none', 'important');
            element.style?.setProperty?.('visibility', 'hidden', 'important');
            element.setAttribute?.('aria-hidden', 'true');
            element.hidden = true;
            return true;
        } catch {
        }
        return false;
    };

    const suppressInterruptionNotices = root => {
        let elements;
        if ( root?.nodeType === 1 || root?.nodeType === 11 ) {
            elements = [];
            try {
                if ( root.nodeType === 1 &&
                    root.matches?.(INTERRUPTION_NOTICE_SELECTOR) ) {
                    elements.push(root);
                }
                elements.push(...root.querySelectorAll?.(INTERRUPTION_NOTICE_SELECTOR) || []);
            } catch {
            }
        } else {
            elements = queryAll(INTERRUPTION_NOTICE_SELECTOR);
        }

        let suppressed = false;
        for ( const element of elements || [] ) {
            if ( hideInterruptionNotice(element) ) {
                suppressed = true;
            }
        }
        return suppressed;
    };

    const nodeMayContainInterruptionNotice = node => {
        if ( node?.nodeType === 3 ) {
            const text = String(node.textContent || '');
            if ( INTERRUPTION_NOTICE_RE.test(text) ) { return true; }
            node = node.parentElement;
        }
        if ( node?.nodeType !== 1 && node?.nodeType !== 11 ) { return false; }
        try {
            return (node.nodeType === 1 &&
                node.matches?.(INTERRUPTION_NOTICE_SELECTOR)) ||
                (typeof node.querySelector === 'function' &&
                    node.querySelector(INTERRUPTION_NOTICE_SELECTOR) !== null);
        } catch {
        }
        return false;
    };

    const suppressInterruptionNoticeNodes = records => {
        let suppressed = false;
        let noticeCandidate = false;
        for ( const record of records || [] ) {
            for ( let node of record.addedNodes || [] ) {
                if ( nodeMayContainInterruptionNotice(node) ) {
                    noticeCandidate = true;
                }
                if ( node?.nodeType === 3 ) {
                    node = node.parentElement;
                }
                if ( suppressInterruptionNotices(node) ) {
                    suppressed = true;
                }
            }
        }
        if ( suppressed ) {
            lastNoticeCheckAt = Date.now();
        }
        if ( noticeCandidate ) {
            noticeScanPending = true;
        }
        return suppressed;
    };

    const observePlayerState = () => {
        if ( typeof win.MutationObserver !== 'function' ) { return; }
        const player = queryOne(PLAYER_SELECTOR);
        if ( player === null || player === observedPlayer ) { return; }
        if ( playerObserver !== undefined ) {
            try {
                playerObserver.disconnect();
            } catch {
            }
            playerObserver = undefined;
        }
        observedPlayer = player;
        try {
            playerObserver = new win.MutationObserver(scheduleTick);
            playerObserver.observe(player, {
                attributes: true,
                attributeFilter: [ 'class' ],
            });
        } catch {
            playerObserver = undefined;
            observedPlayer = undefined;
        }
    };

    const handleAdVideo = video => {
        if ( !video ) { return; }
        videoStates.set(video, playback.preferences(video, videoStates.get(video)));
        try {
            video.muted = true;
        } catch {
        }
        try {
            if ( Number(video.playbackRate) < AD_PLAYBACK_RATE ) {
                video.playbackRate = AD_PLAYBACK_RATE;
            }
        } catch {
        }
    };

    const restoreVideo = video => {
        const saved = videoStates.get(video);
        if ( !saved ) { return; }
        playback.restore(video, saved);
        videoStates.delete(video);
    };

    const ownedVideo = player => playback.owner(
        Array.from(player.querySelectorAll('video')).filter(video => video.closest(PLAYER_SELECTOR) === player),
        elementIsActionable
    );
    const playerPodPosition = player => {
        const scoped = selector => Array.from(player.querySelectorAll(selector)).filter(node =>
            node.closest(PLAYER_SELECTOR) === player && elementIsActionable(node)
        );
        const labels = scoped('.ytp-ad-badge,.ytp-ad-text,.ytp-ad-pod-position,.ytp-ad-simple-ad-badge');
        const position = labels.map(label => playback.ordinal(label.getAttribute('aria-label') || label.textContent || ''))
            .find(Boolean);
        const clock = scoped('.ytp-ad-duration-remaining,.ytp-ad-duration-remaining-text')[0];
        const time = clock?.textContent?.trim().match(/^(\d{1,2}):(\d{2})$/);
        return {...position, knownBadge: !!position, seconds: time ? +time[1] * 60 + +time[2] : null};
    };

    const adPlayerVideos = () => {
        const players = new Set(queryAll(AD_STATE_SELECTOR));
        for ( const marker of [...queryAll(AD_INDICATOR_SELECTOR), ...skipButtonCandidates()] ) {
            const owner = marker.closest?.(PLAYER_SELECTOR);
            if ( owner && elementIsActionable(marker) ) { players.add(owner); }
        }
        const videos = new Set();
        for ( const player of players ) {
            const active = ownedVideo(player);
            if ( active ) { videos.add(active); }
        }
        return videos;
    };

    const restoreVideos = () => {
        for ( const video of videoStates.keys() ) {
            restoreVideo(video);
        }
    };

    const setAdFeedbackActive = active => {
        try {
            win.TalonYoutubeAdFeedbackController?.setActive?.(active, { mode: 'protected' });
        } catch {
        }
    };

    const tick = () => {
        if ( active === false ) { return false; }
        for ( const element of hiddenNotices.keys() ) {
            if ( element.isConnected === false ) {
                restoreNotice(element, hiddenNotices.get(element));
                hiddenNotices.delete(element);
            }
        }
        if ( isYouTubeHost() === false ) { return false; }
        installAdSurfaceStyle();
        observePlayerState();
        const now = Date.now();
        let suppressedNotice = false;
        if ( lastAdState || noticeScanPending ||
            now - lastNoticeCheckAt >= NOTICE_CHECK_INTERVAL_MS ) {
            lastNoticeCheckAt = now;
            noticeScanPending = false;
            suppressedNotice = suppressInterruptionNotices();
        }
        let adShowing = isAdShowing();
        const transitionTimedOut = skipTransitionUntil !== 0 && now >= skipTransitionUntil;
        if ( transitionTimedOut ) { skipTransitionUntil = 0; }
        // Give a still-running ad one ordinary handling tick before retrying a
        // no-op control; otherwise repeated no-op clicks could suspend speedup.
        const skipClicked = adShowing && !transitionTimedOut ? clickSkipButtons() : false;
        // A native Skip click can synchronously return to the video. Do not
        // speed up that content or leave feedback visible until the next tick.
        if ( skipClicked ) { adShowing = isAdShowing(); }
        if (adShowing && skipSource && now < skipTransitionUntil &&
            playback.nextPodSignal(skipSource, playerPodPosition(skipSource.player), ownedVideo(skipSource.player))) {
            skipTransitionUntil = 0;
        }
        if (!adShowing || !skipTransitionUntil) skipSource = null;
        if ( adShowing && now < skipTransitionUntil ) {
            // Do not reapply 16x/mute/play while native Skip is settling. If the
            // click did nothing, ordinary bounded ad handling resumes afterward.
            // Feedback describes the whole ad-handling session, including the
            // native handoff. Hiding here recreates it on every retry/next ad.
            setAdFeedbackActive(true);
            lastAdState = true;
            return true;
        }
        if ( adShowing ) {
            const adVideos = adPlayerVideos();
            for ( const video of videoStates.keys() ) {
                if ( !adVideos.has(video) ) { restoreVideo(video); }
            }
            for ( const video of adVideos ) {
                handleAdVideo(video);
            }
            setAdFeedbackActive(Array.from(adVideos).some(video => Number(video.playbackRate) >= AD_PLAYBACK_RATE));
            lastAdState = true;
            return true;
        }
        if ( lastAdState ) {
            restoreVideos();
            lastAdState = false;
        }
        setAdFeedbackActive(false);
        skipTransitionUntil = 0;
        return suppressedNotice || skipClicked;
    };

    const scheduleTick = () => {
        if ( active === false || tickScheduled ) { return; }
        tickScheduled = true;
        const epoch = generation;
        const run = () => {
            if ( active === false || epoch !== generation ) { return; }
            tickScheduled = false;
            queuedFrame = queuedTimer = undefined;
            tick();
        };
        try {
            if ( doc.visibilityState !== 'hidden' &&
                typeof win.requestAnimationFrame === 'function' ) {
                queuedFrame = win.requestAnimationFrame(run);
                return;
            }
            if ( typeof win.setTimeout === 'function' ) {
                queuedTimer = win.setTimeout(run, MUTATION_TICK_DELAY_MS);
                return;
            }
        } catch {
        }
        run();
    };

    const shouldRun = async () => {
        const guard = win.TalonBreakageGuard;
        try {
            const ready = guard?.whenReady?.();
            if ( ready?.then ) {
                await Promise.race([
                    ready,
                    new Promise(resolve => win.setTimeout?.(resolve, GUARD_READY_TIMEOUT_MS)),
                ]);
            }
            return guard?.shouldRunSubsystem?.(SUBSYSTEM_ID) !== false;
        } catch {
        }
        return true;
    };

    const refreshTimer = () => {
        if ( active === false ) { return; }
        if ( intervalId !== undefined ) {
            win.clearInterval(intervalId);
        }
        const delay = doc.visibilityState === 'hidden'
            ? HIDDEN_CHECK_INTERVAL_MS
            : CHECK_INTERVAL_MS;
        intervalId = win.setInterval(tick, delay);
    };

    const start = async () => {
        if ( isYouTubeHost() === false ) { return { started: false }; }
        if ( queuedFrame !== undefined ) { win.cancelAnimationFrame?.(queuedFrame); }
        if ( queuedTimer !== undefined ) { win.clearTimeout?.(queuedTimer); }
        queuedFrame = queuedTimer = undefined;
        tickScheduled = false;
        const epoch = ++generation;
        markState('entered');
        const allowed = await shouldRun();
        if ( epoch !== generation ) { return { started: false }; }
        if ( allowed === false ) {
            stop();
            markState('suppressed');
            return { started: false };
        }
        active = true;
        if ( ownedListeners.length === 0 ) {
            listen(doc, 'visibilitychange', onVisibilityChange);
            listen(doc, 'yt-navigate-finish', onNavigateFinish);
            listen(win, 'pagehide', stop);
        }
        markState('running');
        tick();
        if ( intervalId === undefined ) {
            refreshTimer();
        }
        return { started: true };
    };

    const stop = () => {
        active = false;
        generation += 1;
        if ( queuedFrame !== undefined ) { win.cancelAnimationFrame?.(queuedFrame); }
        if ( queuedTimer !== undefined ) { win.clearTimeout?.(queuedTimer); }
        queuedFrame = queuedTimer = undefined;
        tickScheduled = false;
        for ( const { target, type, handler } of ownedListeners.splice(0) ) {
            target?.removeEventListener?.(type, handler);
        }
        ownedStyle?.remove?.();
        ownedStyle = undefined;
        for ( const [element, saved] of hiddenNotices ) { restoreNotice(element, saved); }
        hiddenNotices.clear();
        if ( playerObserver !== undefined ) {
            try {
                playerObserver.disconnect();
            } catch {
            }
            playerObserver = undefined;
            observedPlayer = undefined;
        }
        if ( intervalId !== undefined ) {
            win.clearInterval(intervalId);
            intervalId = undefined;
        }
        restoreVideos();
        try {
            win.TalonYoutubeAdFeedbackController?.stop?.({ mode: 'protected' });
        } catch {
        }
        lastAdState = false;
        skipTransitionUntil = 0;
        skipSource = null;
        markState('stopped');
    };

    const onVisibilityChange = () => refreshTimer();
    const onNavigateFinish = () => {
        noticeScanPending = true;
        scheduleTick();
    };

    const init = () => { start().catch(() => {}); };

    return {
        revision: 2,
        isActive: () => active,
        init,
        refresh: start,
        restoreVideos,
        scheduleTick,
        start,
        stop,
        suppressInterruptionNoticeNodes,
        suppressInterruptionNotices,
        tick,
    };
};

if ( global.__talonYoutubeAdSkipTest === true ) {
    global.__talonYoutubeAdSkipCreateController = createController;
    return;
}

const controller = createController(global);
global.TalonYoutubeAdSkipController = controller;
controller.init();

})(globalThis);

void 0;
