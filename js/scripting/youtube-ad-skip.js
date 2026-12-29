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

const playback = global.TalonYoutubePlayback;
const SUBSYSTEM_ID = 'youtubeAdSkip';
const AD_PLAYBACK_RATE = playback.adRate;
const CHECK_INTERVAL_MS = 500;
const HIDDEN_CHECK_INTERVAL_MS = 1500;
const MUTATION_TICK_DELAY_MS = 750;
const NOTICE_CHECK_INTERVAL_MS = 1500;
const SKIP_CLICK_COOLDOWN_MS = 1000;
const BREAK_GAP_MS = 2200;
const GUARD_READY_TIMEOUT_MS = 250;
const AD_SURFACE_STYLE_ID = 'talon-youtube-ad-skip-style';

const YOUTUBE_HOST_RE = /(^|\.)youtube(?:-nocookie)?\.com$/i;
const INTERRUPTION_NOTICE_RE = /\bexperiencing\s+interruptions\b/i;

const AD_STATE_SELECTOR = [
    '.html5-video-player.ad-showing',
    '#movie_player.ad-showing',
].join(',');

const AD_INDICATOR_SELECTOR = '.ytp-ad-badge';

const PLAYER_SELECTOR = '.html5-video-player,#movie_player';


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
    '.ytp-toast',
    '[role="alert"]',
    '[role="status"]',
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
    const retryAt = new WeakMap();
    const settling = new Map();
    const streams = new Map();
    let detachedWatch = new WeakMap();
    let retiredWatch, watchContent;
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

    // Some players leave their last badge onscreen after the class clears.
    // It cannot authorize another click or continued acceleration by itself.
    const pairedBadges = new Map();
    const panelTimers = new WeakMap();
    const { skipButtonCandidates, dispatchSkipActivationEvents, playerPodPosition, observeSkipReset, freshSkip, panelClickDeadline, nativeSkip } =
        global.createTalonYoutubeSkipControls(win, queryAll, markSkipActivation, pairedBadges);

    const clickSkipButtons = (now, retryLater) => {
        const watch = doc.getElementById('movie_player');
        const buttons = skipButtonCandidates();
        // The watch player can appear after an autoplay preview in the DOM.
        if (watch && buttons.length > 1) {
            const primary = button => button.closest(PLAYER_SELECTOR) === watch;
            buttons.sort((a, b) => Number(primary(b)) - Number(primary(a)));
        }
        for ( const button of buttons ) {
            if ( elementIsActionable(button) === false ) { continue; }
            // YouTube can start switching media inside its native click handler,
            // before its ad classes disappear. Hand it the user's media state.
            const player = button.closest?.(PLAYER_SELECTOR);
            if (!player || retryLater.has(player) || now < (retryAt.get(player) ?? 0)) continue;
            const video = ownedVideo(player);
            const source = streams.get(player);
            // Inline ads can share the movie stream. Only a native control
            // can act there, never a generic label or a rate change.
            if (player === watch && playback.ongoingContent(watchContent, video, watchId()) &&
                !nativeSkip(button) && !button.closest('[id^="video-interstitial-"]')) continue;
            // A newly presented button on an unnumbered second ad may be
            // visible before its handler is ready. Retry it once on that
            // same advancing stream, without authorizing acceleration.
            const retry = source?.boundary && source.handoffClick;
            const retryHandoff = retry && retry.button === button && retry.video === video &&
                retry.src === video?.currentSrc && now <= retry.until && !video.paused &&
                !video.ended && !video.seeking && !video.error && video.readyState >= 2 &&
                video.currentTime > retry.position && !source.resetButton;
            if (source?.boundary && !retryHandoff && !freshSkip(source, button, player, video)) continue;
            if (video) restoreVideo(video);
            const panel = button.closest('[id^="video-interstitial-"]');
            if (panel && !panelTimers.has(panel)) panelTimers.set(panel, {});
            const position = playerPodPosition(player);
            let clickUntil = panel
                ? panelClickDeadline(panelTimers.get(panel), panel, now)
                // A native-only inline control may have no accelerated stream.
                // Its displayed countdown still bounds any review credit.
                : playback.clickDeadline(video, now, source ?? {}, position);
            const retryDOM = retryHandoff || (source?.button === button && !source.boundary &&
                !source.resetButton && !source.retriedDOM);
            const click = !panel && playback.clickSnapshot(video, now, position);
            const handoffClick = source?.boundary && !retryHandoff && click?.src &&
                video.readyState >= 2 && nativeSkip(button)
                ? {...click, button, until: now + 3000}
                : undefined;
            if ( dispatchSkipActivationEvents(button, retryDOM) ) {
                if (panel ? !panel.isConnected :
                    button.isConnected === false && player === watch && !watchAdShowing()) clickUntil = now + 500;
                retryAt.set(player, now + SKIP_CLICK_COOLDOWN_MS);
                settling.set(player, now + SKIP_CLICK_COOLDOWN_MS);
                if (source) {
                    if (source.button !== button || source.resetButton) source.retriedDOM = false;
                    if (retryDOM) source.retriedDOM = true;
                    source.button = button;
                    source.handoffClick = handoffClick;
                    source.resetButton = undefined;
                    source.returnedUntil = undefined;
                }
                // The click can remove the ad synchronously, even on the first tick.
                if (player && video) review?.handled(player, 'skip', clickUntil, position, click);
                return true;
            }
        }
        return false;
    };

    const isAdShowing = () => {
        for (const [badge, previousOwner] of pairedBadges) {
            const owner = badge.closest(PLAYER_SELECTOR);
            // The same badge can linger across a watch URL change.
            if (!owner || !elementIsActionable(badge) || previousOwner !== owner) {
                pairedBadges.delete(badge);
            } else if (!owner.matches(AD_STATE_SELECTOR)) {
                const last = streams.get(owner);
                if (last && playback.nextPodSignal(last, playerPodPosition(owner), ownedVideo(owner))) {
                    pairedBadges.delete(badge);
                }
            }
        }
        if ( queryAll(AD_STATE_SELECTOR).some(elementIsActionable) ) { return true; }
        if ( queryAll(AD_INDICATOR_SELECTOR).some(marker =>
            !pairedBadges.has(marker) && marker.closest(PLAYER_SELECTOR) && elementIsActionable(marker)) ) { return true; }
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

    const isInterruptionNotice = element =>
        element?.tagName !== 'YTD-POPUP-CONTAINER' &&
        INTERRUPTION_NOTICE_RE.test(String(element?.textContent || '')) &&
        !element.querySelector?.(INTERRUPTION_NOTICE_SELECTOR + ',[role="menu"],[role="dialog"]');

    const hideInterruptionNotice = element => {
        if ( !isInterruptionNotice(element) ) { return false; }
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

    // A successful rate write on a buffering ad saves no time. Keep the
    // comparison on the original media and verify progress before restoring.
    const observeProgress = (video, saved) => {
        const boost = saved?.boost;
        if (!boost || !review || video.seeking || video.error || video.readyState < 2 ||
            video.currentSrc !== boost.src || video.playbackRate !== AD_PLAYBACK_RATE ||
            boost.route !== review.watchPageKey?.() ||
            video.closest(PLAYER_SELECTOR) !== boost.player) return;
        const ordinary = boost.position + (Date.now() - boost.time) * boost.rate / 1000;
        if (!(video.currentTime > ordinary + 0.15)) return;
        saved.measured = true;
        saved.boost = undefined;
        review.handled(boost.player, 'shortened', undefined, boost);
    };

    // The same video element can start a new source before a class change
    // or the next poll. Release the ad's playback settings before it plays.
    const onMediaLoad = event => {
        const video = event.currentTarget;
        const saved = videoStates.get(video);
        if (saved && (event.type === 'emptied' || (saved.src && saved.src !== video.currentSrc))) {
            restoreVideo(video);
        }
    };

    const handleAdVideo = video => {
        if ( !video ) { return; }
        const saved = playback.preferences(video, videoStates.get(video));
        if (!videoStates.has(video)) {
            video.addEventListener?.('emptied', onMediaLoad);
            video.addEventListener?.('loadstart', onMediaLoad);
            videoStates.set(video, saved);
        }
        saved.src = video.currentSrc;
        observeProgress(video, saved);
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
        if (review && !saved.measured && !video.paused && !video.seeking && video.readyState >= 2 &&
            video.playbackRate === AD_PLAYBACK_RATE && saved.rate > 0 && saved.rate < AD_PLAYBACK_RATE &&
            (!saved.boost || saved.boost.src !== video.currentSrc)) {
            const player = video.closest(PLAYER_SELECTOR);
            const stream = streams.get(player);
            saved.boost = {player, src:video.currentSrc, time:Date.now(), position:video.currentTime,
                rate:saved.rate, index:stream?.index, total:stream?.total, route:review.watchPageKey?.()};
            // At 16x a short ad can finish before the normal half-second
            // tick. Take one early sample while the ad still owns the media.
            if (saved.sample !== undefined) win.clearTimeout(saved.sample);
            if (video.currentSrc && player === doc.getElementById('movie_player') &&
                doc.visibilityState === 'visible') {
                saved.sample = win.setTimeout(() => {
                    saved.sample = undefined;
                    if (active && videoStates.get(video) === saved) observeProgress(video, saved);
                }, 130);
            }
        }
    };

    const restoreVideo = video => {
        const saved = videoStates.get(video);
        if ( !saved ) { return; }
        video.removeEventListener?.('emptied', onMediaLoad);
        video.removeEventListener?.('loadstart', onMediaLoad);
        if (saved.sample !== undefined) win.clearTimeout(saved.sample);
        if (active) observeProgress(video, saved);
        playback.restore(video, saved);
        videoStates.delete(video);
    };

    const ownedVideo = player => playback.owner(
        Array.from(player.querySelectorAll('video')).filter(video => video.closest(PLAYER_SELECTOR) === player),
        elementIsActionable
    );

    // Timestamp and playlist edits do not change the selected video.
    const watchId = () => {
        if (win.location?.pathname !== '/watch' || !win.location.search) return;
        const ids = new URLSearchParams(win.location.search).getAll('v');
        if (ids.length === 1 && /^[\w-]+$/.test(ids[0])) return ids[0];
    };
    // Preserve the last ad across a short marker gap within a video.
    const rememberGaps = (players, id, badges) => {
        const now = Date.now();
        const watch = doc.getElementById('movie_player');
        for (const [player, stream] of streams) {
            // YouTube can park the previous player in the page and move
            // its video to a new watch player without disconnecting either.
            const moved = stream.watch && watch && player !== watch &&
                (stream.video.closest(PLAYER_SELECTOR) === watch || !elementIsActionable(player));
            const changed = id && stream.watchId && id !== stream.watchId;
            const carried = changed && stream.gapUntil === undefined && players.has(player) &&
                ((stream.marked && player.matches(AD_STATE_SELECTOR)) ||
                 (stream.badge && stream.badge === badges.get(player)));
            if (moved || player.isConnected === false || now >= stream.gapUntil || (changed && !carried)) {
                // The watch container can be replaced around the same video
                // while its old ad UI is still present. Only carry media
                // observations, never a button, click or authorization.
                if (stream.watch && stream.src && (moved || player.isConnected === false)) {
                    const {video, src, lastPosition, boundary, index, total, seconds, watchId} = stream;
                    const until = stream.gapUntil ?? now + BREAK_GAP_MS;
                    const media = {src, lastPosition, index, total, seconds, watchId, watch:true};
                    detachedWatch.set(video, {until, stream:{...media, video, boundary}});
                    // Both DOM nodes may be replaced at once. Keep only the
                    // previous ad measurements for this selected video.
                    retiredWatch = {until, media};
                }
                settling.delete(player);
                streams.delete(player);
            } else if (carried) {
                // The URL can switch before the player retires its old ad UI.
                // Wait for a new ad signal, even if the media changes later.
                stream.boundary = true;
                stream.handoffClick = undefined;
                stream.carried = true;
                stream.gapSrc = undefined;
                stream.watchId = id;
                settling.delete(player);
            } else if (players?.has(player)) {
                if (stream.gapUntil !== undefined) stream.returnedUntil = stream.gapUntil;
                stream.gapUntil = undefined;
            } else {
                observeSkipReset(stream, player);
                stream.handoffClick = undefined;
                if (stream.carried && stream.gapUntil === undefined) {
                    stream.gapSrc = ownedVideo(player)?.currentSrc;
                }
                stream.gapUntil ??= now + BREAK_GAP_MS;
            }
        }
    };

    const adPlayerVideos = () => {
        const players = new Set(queryAll(AD_STATE_SELECTOR).filter(elementIsActionable));
        const id = watchId();
        const badges = new Map();
        for ( const marker of queryAll(AD_INDICATOR_SELECTOR) ) {
            const owner = marker.closest?.(PLAYER_SELECTOR);
            if (!owner || !elementIsActionable(marker)) continue;
            badges.set(owner, marker);
            if (owner.matches(AD_STATE_SELECTOR)) pairedBadges.set(marker, owner);
            if (!pairedBadges.has(marker)) players.add(owner);
        }
        rememberGaps(players, id, badges);
        const videos = new Set();
        for ( const player of players ) {
            const active = ownedVideo(player);
            if (!active) continue;
            const position = playerPodPosition(player);
            if (player === doc.getElementById('movie_player') && !streams.has(player)) {
                watchContent = playback.guardOpening(watchContent, active, id, position);
            }
            if (player === doc.getElementById('movie_player') &&
                playback.ongoingContent(watchContent, active, id)) {
                if (streams.has(player) || !playback.lateFirstAd(watchContent, active,
                    player.matches(AD_STATE_SELECTOR), position)) continue;
                watchContent = watchContent.prior;
            }
            if (!streams.has(player) && player === doc.getElementById('movie_player')) {
                let prior = detachedWatch.get(active);
                if (!prior && retiredWatch && id && retiredWatch.media.watchId === id) {
                    // Require a fresh countdown, ordinal or native control.
                    prior = {until:retiredWatch.until, stream:{...retiredWatch.media, video:active, boundary:true}};
                }
                retiredWatch = undefined;
                if (prior) {
                    detachedWatch.delete(active);
                    if (Date.now() < prior.until) {
                        // Keep the replacement's marker identity even if we
                        // reject this video as content below. A watch URL
                        // change on the next tick must not erase that boundary.
                        prior.stream.marked = player.matches(AD_STATE_SELECTOR);
                        prior.stream.badge = badges.get(player);
                        streams.set(player, prior.stream);
                    }
                }
            }
            const previous = streams.get(player);
            observeSkipReset(previous, player);
            if (previous && !previous.src && previous.video === active && !previous.button) {
                previous.src = active.currentSrc;
            }
            if (previous && playback.boundary(previous, active)) {
                // A lingering class is not evidence that the replacement
                // stream is another ad. Keep looking for a fresh Skip button.
                // Following a watch change, distinguish a fresh pre-roll
                // from the old marker blinking over the selected video.
                const newPreroll = previous.carried && previous.gapSrc &&
                    Date.now() < previous.returnedUntil && player.matches(AD_STATE_SELECTOR) &&
                    badges.has(player) && badges.get(player) !== previous.badge &&
                    position.knownBadge && position.seconds > 0 && active.readyState >= 2 &&
                    active.currentSrc && active.currentSrc !== previous.gapSrc;
                if (!newPreroll && !playback.nextPodSignal(previous, position, active)) {
                    previous.boundary = true;
                    continue;
                }
                if (previous.button) settling.delete(player);
                streams.delete(player);
            } else if (previous && (previous.button ? !elementIsActionable(previous.button) :
                previous.returnedUntil !== undefined)) {
                // Both a native skip and an accelerated ad can return to the
                // same clip. A returning marker alone cannot reclassify an
                // advancing stream. Preserve recovery for a stationary player.
                if (previous.returnedUntil === undefined || Date.now() < previous.returnedUntil ||
                    active.currentTime > previous.lastPosition) continue;
                streams.delete(player);
            }
            const stream = streams.get(player) || {video:active, src:active.currentSrc};
            stream.watch = player === doc.getElementById('movie_player');
            stream.watchId ??= id;
            stream.marked = player.matches(AD_STATE_SELECTOR);
            stream.badge = badges.get(player);
            stream.lastPosition = active.currentTime;
            if (position.index) Object.assign(stream, position);
            if (position.seconds != null) stream.seconds = position.seconds;
            streams.set(player, stream);
            videos.add(active);
        }
        return videos;
    };

    const restoreVideos = () => {
        for ( const video of videoStates.keys() ) {
            restoreVideo(video);
        }
    };

    // The invitation belongs only to the watch player. A sidebar preview can
    // keep its own ad marker long after the main video has resumed.
    const watchAdShowing = () => {
        const player = doc.getElementById('movie_player');
        if (!player) return false;
        if (player.matches(AD_STATE_SELECTOR)) return true;
        const markers = player.querySelectorAll(
            '.ytp-ad-badge,[id^="video-interstitial-"] [id^="ad-badge:"],' +
            '[id^="video-interstitial-"] [id^="timed-pie-countdown:"]'
        );
        return Array.from(markers).some(marker =>
            !pairedBadges.has(marker) && marker.closest(PLAYER_SELECTOR) === player && elementIsActionable(marker));
    };
    const review = win.createTalonYoutubeReview?.({
        isAdShowing: watchAdShowing, ownedVideo, elementIsActionable,
    });

    const setAdFeedbackActive = (active, player) => {
        try {
            win.TalonYoutubeAdFeedbackController?.setActive?.(active, { mode: 'protected', player });
        } catch {
        }
    };

    const tick = () => {
        if ( active === false ) { return false; }
        for ( const element of hiddenNotices.keys() ) {
            if ( element.isConnected === false || !isInterruptionNotice(element) ) {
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
        let adVideos = adShowing ? adPlayerVideos() : null;
        const watch = doc.getElementById('movie_player');
        if (watch && !streams.has(watch) && !watchAdShowing()) {
            const id = watchId();
            if (id) watchContent = playback.observeContent(watchContent, ownedVideo(watch), id);
        }
        const retryLater = new Set();
        for (const [player, until] of settling) {
            if (now < until && player.isConnected !== false) continue;
            settling.delete(player);
            // Give a no-op one tick of acceleration before the next retry.
            if (adVideos?.has(ownedVideo(player))) retryLater.add(player);
        }
        if (adShowing && review && watchAdShowing()) {
            const stream = streams.get(watch);
            const returning = stream?.returnedUntil !== undefined && !stream.boundary && !stream.button;
            review.ad(retryLater.has(watch), returning ? watch : undefined);
        }
        const skipClicked = adShowing && clickSkipButtons(now, retryLater);
        // A native Skip click can synchronously return to the video. Do not
        // speed up that content or leave feedback visible until the next tick.
        if ( skipClicked ) {
            adShowing = isAdShowing();
            if (adShowing) adVideos = adPlayerVideos();
        }
        if ( adShowing ) {
            // A native click protects only its own player during handoff.
            // An unrelated preview must not suspend the watch player's work.
            const watchShowing = watchAdShowing();
            if (!watchShowing) settling.delete(watch);
            for ( const video of videoStates.keys() ) {
                if ( !adVideos.has(video) ) { restoreVideo(video); }
            }
            let target = settling.has(watch) ? watch : undefined;
            for ( const video of adVideos ) {
                const player = video.closest(PLAYER_SELECTOR);
                if (!settling.has(player)) handleAdVideo(video);
                if (settling.has(player) || Number(video.playbackRate) >= AD_PLAYBACK_RATE) {
                    if (!target || player === watch) target = player;
                }
            }
            target ??= settling.keys().next().value;
            setAdFeedbackActive(!!target, target);
            if (review && !watchShowing) review.content();
            lastAdState = true;
            return true;
        }
        if (streams.size) rememberGaps();
        if ( lastAdState ) {
            restoreVideos();
            lastAdState = false;
        }
        setAdFeedbackActive(false);
        review?.content();
        settling.clear();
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

    // A short program can start and receive a marker between two polls.
    // Record the unmarked source even when its first frame is at time zero.
    const onPlaying = ({target} = {}) => {
        if (!active || !(target?.currentTime <= 4)) return;
        const player = doc.getElementById('movie_player');
        if (!player || streams.has(player) || target !== ownedVideo(player) || watchAdShowing()) return;
        watchContent = playback.observeContent(watchContent, target, watchId(), true);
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
            doc.addEventListener?.('playing', onPlaying, true);
            listen(doc, 'visibilitychange', onVisibilityChange);
            listen(doc, 'yt-navigate-finish', onNavigateFinish);
            if (review) {
                listen(doc, 'yt-navigate-start', review.navigation);
                listen(doc, 'fullscreenchange', review.cancel);
                listen(doc, 'enterpictureinpicture', review.cancel);
            }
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
        review?.cancel();
        generation += 1;
        if ( queuedFrame !== undefined ) { win.cancelAnimationFrame?.(queuedFrame); }
        if ( queuedTimer !== undefined ) { win.clearTimeout?.(queuedTimer); }
        queuedFrame = queuedTimer = undefined;
        tickScheduled = false;
        doc.removeEventListener?.('playing', onPlaying, true);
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
        settling.clear();
        streams.clear();
        watchContent = undefined;
        detachedWatch = new WeakMap();
        retiredWatch = undefined;
        pairedBadges.clear();
        markState('stopped');
    };

    const onVisibilityChange = () => {
        if (doc.visibilityState !== 'visible') review?.cancel();
        refreshTimer();
    };
    const onNavigateFinish = () => {
        review?.navigation();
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
