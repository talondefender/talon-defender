/******************************************************************************/
// Presentation only. The background owns eligibility and all protection
// lifecycle changes; this observer never starts, stops, or changes playback.
(function talonYoutubeEntitlementObserver(global) {

if ( global.TalonYoutubeEntitlementObserverController ) {
    global.TalonYoutubeEntitlementObserverController.start?.();
    return;
}

const AD_STATE_SELECTOR = '.html5-video-player.ad-showing,#movie_player.ad-showing';
const CHECK_INTERVAL_MS = 500;
// Keep the card through one missed poll. This never grants playback rights.
const BANNER_HOLD_MS = 750;
const EARLY_CLICK_MS = 8000;
const HIDDEN_CHECK_INTERVAL_MS = 1500;
const BREAK_GAP_MS = 2200;
const POLICY_TIMEOUT_MS = 2000;
const POLICY_RETRY_MS = 1000;
const MAX_POLICY_RETRIES = 8;
const POLICY_STORAGE_KEYS = new Set([
    'talonEntitlement', 'filteringModeDetails', 'autoBackoffSubsystemsV1',
]);

const createController = env => {
    const win = env.window || env;
    const doc = env.document;
    const chromeApi = env.chrome || win.chrome;
    const ownerId = chromeApi?.runtime?.id;
    const detached = () => ownerId !== chromeApi?.runtime?.id;
    let state = 'unknown';
    let active = false;
    let generation = 0;
    let intervalId;
    let retryTimerId;
    let requestTimerId;
    let boundaryTimerId;
    let labelTimerId;
    let cancelRequest;
    let retries = 0;
    let daily, request, dismissed, review, offered, queued, banner;
    let policyForWatchPage = '';
    // Compare videos locally without treating a timestamp or playlist change
    // as a new video. YouTube can reuse the player without firing an event.
    const watchPageKey = () => {
        const loc = win.location;
        if (loc?.pathname !== '/watch' || !loc.search) return '';
        const ids = new URLSearchParams(loc.search).getAll('v');
        return ids.length === 1 && /^[\w-]+$/.test(ids[0])
            ? loc.origin + '/watch?v=' + ids[0] : loc.href;
    };

    const visible = node => !!node?.isConnected && !node.hidden &&
        node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) !== false &&
        Array.from(node.getClientRects()).some(rect => rect.width > 0 && rect.height > 0);
    const ownedVideo = player => {
        const videos = Array.from(player.querySelectorAll('video.html5-main-video')).filter(video =>
            !video.ended && visible(video) && video.closest('.html5-video-player,#movie_player') === player);
        if (videos.length === 1) return videos[0];
        const playing = videos.filter(video => !video.paused);
        return playing.length === 1 ? playing[0] : null;
    };
    // Sponsored end cards can keep a native Skip button over an ended
    // video. Require an ad marker inside the same player's interstitial.
    const interstitial = player => Array.from(player?.querySelectorAll?.('[id^="video-interstitial-"]') || [])
        .find(panel => panel.closest('.html5-video-player,#movie_player') === player &&
            Array.from(panel.querySelectorAll('[id^="ad-badge:"],[id^="timed-pie-countdown:"]')).some(visible));
    // Keep the last ad's media identity across policy refreshes and watch
    // navigation. A player can carry its old ad class onto ordinary content.
    const adSignals = new WeakMap();
    const mediaSignals = new WeakMap();
    let recentWatch, watchContent;
    const onContent = video => global.TalonYoutubePlayback?.ongoingContent(
        watchContent, video, watchPageKey()
    ) === true;
    const additionalControls = '.ytp-ad-skip-button-slot,[id^="skip-button:"]';
    const skipSelector = '.ytp-skip-ad-button,.ytp-ad-skip-button,.ytp-ad-skip-button-modern,' + additionalControls;
    const inactive = node => node.disabled || node.matches(':disabled') ||
        node.closest('a,[hidden],[inert],[aria-hidden="true"],[aria-disabled="true"]');
    const nativeButtons = (player, owned) => new Set(Array.from(player.querySelectorAll(skipSelector))
        .filter(node => owned(node) && !inactive(node) &&
            (!node.matches(additionalControls) || node.matches('button,[role="button"]')) &&
            !node.querySelector?.('button,[role="button"],a')));
    const hasVideoAd = player => {
        const claimed = request?.claimed && request.player === player;
        if (claimed) request.awaitingControl = false;
        const marked = player.classList.contains('ad-showing');
        if (!marked && request?.player === player && request.confirmOpening) {
            request.lostMarker = true;
        }
        const video = ownedVideo(player);
        const src = video?.currentSrc;
        let previous = adSignals.get(player);
        if (!previous && video) {
            const moved = mediaSignals.get(video);
            // A retired watch player can be hidden instead of removed.
            // Do not inherit history from a different, still-visible player.
            if (moved && moved.player !== player && !visible(moved.player)) {
                previous = moved;
            } else if (recentWatch && recentWatch.page && recentWatch.page === watchPageKey() &&
                Date.now() < recentWatch.until && !visible(recentWatch.owner.deref())) {
                // Both the player and video were rebuilt. Carry no controls,
                // offer or gesture, only observations of the old ad.
                const {src, index, total, seconds} = recentWatch;
                previous = {player, src, index, total, seconds, paired:new Set(), buttons:new Set()};
            }
            if (previous) adSignals.set(player, previous);
        }
        const owned = node => node.closest('.html5-video-player,#movie_player') === player && visible(node);
        const badges = Array.from(player.querySelectorAll('.ytp-ad-badge')).filter(owned);
        if (!marked && !badges.length) {
            if (!request && (!previous || Date.now() >= previous.gap?.until)) {
                watchContent = global.TalonYoutubePlayback?.observeContent(watchContent, video, watchPageKey());
            }
            if (previous) {
                // Keep the original deadline while observing which media
                // actually plays between markers. A later break is independent.
                const until = previous.gap?.until ?? Date.now() + BREAK_GAP_MS;
                previous.gap = {video, src, until};
                for (const button of previous.buttons) {
                    if (button.isConnected === false || (button.closest('.html5-video-player,#movie_player') === player &&
                        (!visible(button) || inactive(button)))) {
                        (previous.resetButtons ??= new Set()).add(button);
                    }
                }
                previous.returned = undefined;
            }
            return false;
        }
        if (previous && recentWatch?.owner.deref() === player) recentWatch.until = Date.now() + BREAK_GAP_MS;
        const changed = previous?.src && src && (previous.video !== video || previous.src !== src);
        // Badge text and accessibility labels can tick down on the main
        // video. Only a new ad position, or a new native control backed by
        // the countdown, can corroborate a handoff to different media.
        const position = global.TalonYoutubePlayback?.podPosition?.(
            player, node => win.getComputedStyle?.(node)
        ) ?? {};
        const {index, total, seconds} = position;
        const buttons = nativeButtons(player, owned);
        if (!previous && daily === 'ready' && global.TalonYoutubePlayback) {
            watchContent = global.TalonYoutubePlayback.guardOpening(watchContent, video, watchPageKey(), position);
        }
        // Do not seed the ad history from the movie while the first ad
        // loads. A real inline Skip can still work without altering playback.
        if (onContent(video)) {
            if (previous && !(Date.now() >= previous.gap?.until)) return false;
            const firstSample = watchContent.markedAt === undefined && !watchContent.openingPod;
            if (!global.TalonYoutubePlayback.lateFirstAd(watchContent, video, marked, position)) {
                // A pre-roll with a delayed label needs a second observation.
                // Recheck once between polls, with all normal eligibility checks.
                if (firstSample && (watchContent.openingPod || watchContent.markedAt !== undefined) && !buttons.size &&
                    labelTimerId === undefined && doc.visibilityState === 'visible') {
                    labelTimerId = win.setTimeout?.(() => {
                        labelTimerId = undefined;
                        tick();
                    }, 260);
                }
                // A click during the first sample can wait for confirmation.
                // A real YouTube control is usable even without a numbered
                // badge or timer. Neither authorizes changing playback here.
                if (watchContent.openingPod || (marked && Array.from(buttons).some(
                    button => button.matches(skipSelector)))) return true;
                return buttons.size > 0 && ((marked && seconds > 0) ||
                    (badges.length > 0 && position.knownBadge && (marked || seconds > 0)));
            }
            watchContent = watchContent.prior;
        }
        const duringGap = previous?.gap ?? previous?.returned;
        const reset = changed && previous.seconds != null && seconds > previous.seconds + 1;
        const advanced = changed && index > (previous.index || 1) &&
            (reset || (previous.index && previous.total === total));
        const newControl = changed && (marked || badges.length > 0) && seconds > 0 &&
            Array.from(buttons).some(button => !previous.buttons.has(button) ||
                previous.resetButtons?.has(button));
        const delayed = marked && newControl && duringGap?.video === video && duringGap.src === src;
        // The same player can switch directly to a shorter pre-roll on a
        // different watch page. Require independent evidence on that page.
        // A new URL, a redrawn label or an old Skip alone is insufficient.
        const page = watchPageKey();
        const newWatch = changed && previous.page && page && page !== previous.page &&
            previous.src !== src && marked && position.knownBadge && index === 1 &&
            badges.some(badge => !previous.badges?.has(badge)) && seconds > 0 &&
            Math.abs(video.duration - video.currentTime - seconds) <= 1;
        let confirmed = false;
        if (newWatch) {
            const sample = previous.nextWatch;
            if (sample?.page !== page || sample.video !== video || sample.src !== src) {
                previous.nextWatch = {page, video, src, seconds, time:video.currentTime};
            } else {
                confirmed = newControl && seconds < sample.seconds && video.currentTime > sample.time;
            }
        } else if (previous) {
            previous.nextWatch = undefined;
        }
        // A numbered clockless pair may never supply a timer on either
        // clip. Require a new source at its start and a matching pair.
        const pairedStart = advanced && marked && previous.page === page && previous.src !== src &&
            previous.seconds == null && previous.index === 1 && index === 2 && total === previous.total &&
            video.currentTime >= 0 && video.currentTime <= 4 && video.duration > 0 && video.duration <= 120 &&
            !position.hasClock;
        const fresh = pairedStart || seconds > 0 && (confirmed || advanced || (newControl && reset) ||
            (delayed && (seconds > (previous.seconds ?? 0) + 1 || seconds < duringGap.seconds)));
        if (delayed) duringGap.seconds = seconds;
        // A reset badge can precede the next native button by several
        // seconds. Keep the original gesture pending, with no authority to
        // speed up this media or to show a review over the possible ad.
        if (claimed && !marked && badges.length && reset && !fresh) {
            request.awaitingControl = true;
            return true;
        }
        const standalone = badges.some(badge => !previous?.paired.has(badge));
        if (!marked && !standalone && !fresh) return false;
        // A short blink over uninterrupted playback does not start a new
        // break. Waiting longer with that marker still up adds no evidence.
        const gap = previous?.gap;
        if (gap && src && !fresh && Date.now() < gap.until && gap.video === video && gap.src === src) {
            previous.returned = gap;
            previous.gap = undefined;
        }
        const returned = previous?.returned;
        if (!fresh && ((changed && !previous.gap) ||
            (returned && returned.video === video && returned.src === src))) {
            // A marker can blink while the same ad loads its native control.
            // A new, usable Skip only authorizes that control, never a boost.
            if (!changed && marked && returned && previous.page === page &&
                Array.from(buttons).some(button => button.matches(skipSelector) &&
                    (!previous.buttons.has(button) || previous.resetButtons?.has(button)))) {
                previous.nativeOnly = true;
                return true;
            }
            // A claimed break has its own source and button checks. Never
            // authorize a new gesture from a carried marker.
            return !!claimed;
        }
        if (src) {
            const paired = marked ? new Set(badges) :
                fresh || !previous ? new Set() : previous.paired;
            const sameMedia = previous && !changed;
            const signal = {player, video, src, paired, index, total, seconds, buttons,
                hasClock:position.hasClock, knownBadge:position.knownBadge,
                page:sameMedia && previous.page || page, badges:new Set(badges),
                nativeOnly:confirmed || (sameMedia && previous.nativeOnly)};
            adSignals.set(player, signal);
            mediaSignals.set(video, signal);
            recentWatch = {owner:new WeakRef(player), page:watchPageKey(), src, index, total, seconds,
                until:Date.now() + BREAK_GAP_MS};
        }
        return true;
    };
    const playingAd = player => {
        const video = ownedVideo(player);
        return video?.currentSrc && !video.paused && !video.ended && !video.seeking &&
            !video.error && video.readyState >= 2 ? video : null;
    };
    const resetDaily = () => {
        if (daily === 'ready' && !detached()) stopDailyControls();
        queued = banner = offered = undefined;
        request = undefined;
        review?.cancel();
        review = undefined;
        daily = undefined;
    };
    const stopDailyControls = () => {
        try { doc.dispatchEvent(new win.Event('talon-youtube-daily-stop')); } catch {}
    };

    // Keep the clicked player and source in this isolated document. The
    // background can only claim this request once, on the original ad.
    const takeDailyRequest = () => {
        const item = request;
        if (!item || item.claimed || Date.now() > item.expires || !item.valid()) return;
        item.claimed = true;
        tick();
        return item;
    };

    const completedSkip = player => {
        dismissed = { player };
        review = win.createTalonYoutubeReview?.({ isAdShowing, ownedVideo, elementIsActionable: visible });
        review?.handled(player, 'daily');
    };

    // A pending click exists only in this document. It cannot reserve the
    // allowance or reach the playback worker until the live ad checks pass.
    const useDailySkip = card => {
        if (card !== offered || queued || request || daily !== 'ready' || state !== 'expired' ||
            !policyForWatchPage || policyForWatchPage !== watchPageKey() ||
            doc.visibilityState !== 'visible' || doc.hasFocus?.() === false) return;
        const {player, panel} = card;
        if (!visible(player) || player !== doc.getElementById('movie_player') ||
            panel !== interstitial(player)) return;
        // A loading source or two paused elements can resolve between polls.
        // Fill missing identity at click time, but never replace a known one.
        const video = ownedVideo(player);
        const src = video?.currentSrc;
        if (!panel && ((card.video && card.video !== video) || (card.src && card.src !== src))) return;
        if (isAdShowing() && (panel || (video && playingAd(player) === video))) {
            return beginDailySkip(player, panel, video);
        }
        queued = {player, video, src, page:policyForWatchPage, expires:Date.now() + EARLY_CLICK_MS,
            intro:video && onContent(video) && !adSignals.has(player) ? watchContent : undefined};
        tick();
    };

    const beginDailySkip = async (player, panel, video) => {
        queued = offered = undefined;
        const route = watchPageKey();
        const item = { player, panel, interstitial, hasVideoAd, video, src: video?.currentSrc,
            controlsOnly: !panel && (onContent(video) || adSignals.get(player)?.nativeOnly === true),
            expires: Date.now() + 4000,
            valid: () => request === item && active && state === 'expired' &&
                doc.visibilityState === 'visible' && watchPageKey() === route };
        if (!panel && onContent(video) && watchContent.openingPod) {
            item.confirmOpening = () => {
                const signal = adSignals.get(player);
                return item.valid() && !item.lostMarker && signal?.video === video && signal.src === item.src &&
                    video.currentSrc === item.src && !signal.nativeOnly && !onContent(video);
            };
        }
        request = item;
        setExpiredFeedback(true, {status:'handling', player});
        let result;
        try {
            result = await chromeApi.runtime.sendMessage({ what: 'useYoutubeDailySkip' });
        } catch { /* A closed worker cannot authorize playback. */ }
        try { doc.dispatchEvent(new win.Event('talon-youtube-daily-disarm')); } catch {}
        if (request !== item) return;
        const current = item.valid();
        request = undefined;
        if (!current || !result?.daily) return refresh();
        const completed = result.success && item.claimed && !item.awaitingControl;
        if (item.resetDue) return refresh({ completed: completed ? { player, route } : undefined });
        daily = result.daily;
        if (daily === 'used') stopDailyControls();
        if (completed) completedSkip(player);
        tick();
    };

    const isSupportedDocument = () => {
        try {
            return (!win.top || win.top === win) &&
                /(^|\.)youtube(?:-nocookie)?\.com$/i.test(win.location?.hostname || '');
        } catch {
        }
        return false;
    };

    const setExpiredFeedback = (value, offer) => {
        try {
            if ( value ) {
                return win.TalonYoutubeAdFeedbackController?.setActive?.(
                    true, { mode: 'expired', daily: offer }
                ) === true;
            }
            offered = queued = banner = undefined;
            win.TalonYoutubeAdFeedbackController?.stop?.({ mode: 'expired' });
        } catch {
        }
        return false;
    };

    const isAdShowing = () => {
        try {
            if (daily) {
                const player = doc.getElementById('movie_player');
                return visible(player) && (hasVideoAd(player) || !!interstitial(player));
            }
            const player = doc.querySelector?.(AD_STATE_SELECTOR);
            if ( !player || player.hidden === true ) { return false; }
            const style = win.getComputedStyle?.(player);
            if ( style && (style.display === 'none' || style.visibility === 'hidden' ||
                Number(style.opacity) === 0) ) { return false; }
            const rects = player.getClientRects?.();
            return !rects || rects.length !== 0;
        } catch {
        }
        return false;
    };

    // A new watch page, replacement player or different media cancels an
    // early click. The one allowed source transition is the actual pre-roll
    // loading over an observed intro. Require its own matching clock or a
    // short, numbered first ad that advances across two observations.
    const checkQueued = (player, video, panel, showing) => {
        const click = queued;
        if (click.player !== player || click.page !== watchPageKey() || click.expires <= Date.now() ||
            doc.hasFocus?.() === false || (click.video && click.video !== video) ||
            (panel && click.video)) {
            queued = undefined;
            return false;
        }
        click.video ??= video;
        if (video?.currentSrc && click.src && click.src !== video.currentSrc) {
            if (!click.intro || (click.replacement && click.replacement !== video.currentSrc)) {
                queued = undefined;
                return false;
            }
            click.replacement = video.currentSrc;
            const signal = adSignals.get(player);
            click.sample ??= {prior:click.intro, startup:true, position:0, peak:0};
            if (!showing || signal?.video !== video || signal.src !== video.currentSrc ||
                !global.TalonYoutubePlayback?.lateFirstAd(click.sample, video,
                    player.classList.contains('ad-showing'), signal)) return false;
        } else {
            if (click.replacement) {
                queued = undefined;
                return false;
            }
            if (!click.src && video?.currentSrc) click.src = video.currentSrc;
        }
        return showing && (panel || (video && playingAd(player) === video));
    };

    const tick = () => {
        // Chrome can leave timers alive after replacing an extension. Retire
        // this observer without stopping the new document owner's controls.
        if (detached()) {
            stop();
            return false;
        }
        // The navigation event may be missing or fire before the URL changes.
        // Recheck only when entering, leaving or changing watch videos.
        if (active && state === 'expired' && policyForWatchPage !== watchPageKey()) {
            onNavigate();
            return false;
        }
        const eligible = active && state === 'expired';
        const showing = eligible && isAdShowing();
        if (daily) {
            const player = doc.getElementById('movie_player');
            // The allowance determines the visible action. A player marker
            // alone cannot authorize a playback change or a review.
            const presenting = showing || (eligible && visible(player) &&
                player.classList.contains('ad-showing'));
            if (dismissed) {
                // Only a dismissal can follow a rebuild. Never transfer an
                // offer, a gesture or a successful skip to replacement media.
                if (dismissed.closed && player && dismissed.src) {
                    const video = ownedVideo(player);
                    const now = Date.now();
                    if (player !== dismissed.player) {
                        const recent = now - dismissed.seenAt < BREAK_GAP_MS;
                        // Wait briefly for the replacement to attach its source.
                        if (recent && presenting && !video?.currentSrc) {
                            setExpiredFeedback(false);
                            return false;
                        }
                        const continued = recent && video?.currentTime >= dismissed.position - 0.5 &&
                            video.currentTime <= dismissed.position + BREAK_GAP_MS / 1000 + 0.5;
                        if (video?.currentSrc === dismissed.src && (video === dismissed.video || continued)) {
                            dismissed.player = player;
                        }
                    }
                    if (presenting && player === dismissed.player && video?.currentSrc === dismissed.src) {
                        dismissed.video = video;
                        dismissed.position = video.currentTime;
                        dismissed.seenAt = now;
                    }
                }
                if ((player !== dismissed.player && (presenting || !dismissed.closed)) ||
                    (dismissed.gapUntil !== undefined && Date.now() >= dismissed.gapUntil)) {
                    dismissed = undefined;
                } else if (presenting) {
                    dismissed.gapUntil = undefined;
                } else if (dismissed.closed) {
                    // A viewer dismissal covers a pair even if the marker blinks.
                    dismissed.gapUntil ??= Date.now() + BREAK_GAP_MS;
                } else {
                    dismissed = undefined;
                }
            }
            const video = visible(player) ? ownedVideo(player) : null;
            const holding = !presenting && banner && banner.player === player && video &&
                banner.video === video && banner.src === video.currentSrc &&
                Date.now() - banner.seenAt <= BANNER_HOLD_MS;
            if (!presenting && !holding) {
                review?.content();
                setExpiredFeedback(false);
                return false;
            }
            if (presenting) review?.ad();
            const panel = interstitial(player);
            if (request?.valid() && request.player === player && visible(player)) {
                return setExpiredFeedback(true, {status: 'handling', player});
            }
            if (request || daily === 'pending' || !visible(player) || dismissed?.player === player ||
                doc.visibilityState !== 'visible' ||
                player.clientWidth < 300 || player.clientHeight < 165) {
                setExpiredFeedback(false);
                return false;
            }
            const dismiss = () => {
                const video = ownedVideo(player);
                dismissed = { player, closed: true, video, src: video?.currentSrc,
                    position: video?.currentTime, seenAt: Date.now() };
                setExpiredFeedback(false);
            };
            if (presenting) banner = {player, video, src:video?.currentSrc, seenAt:Date.now()};
            offered = undefined;
            if (daily === 'used') return setExpiredFeedback(true, {status:daily, player, dismiss});
            if (queued && checkQueued(player, video, panel, showing)) {
                void beginDailySkip(player, panel, video);
                return true;
            }
            if (queued) return setExpiredFeedback(true, {status:'handling', player});
            const card = {player, panel, video, src:video?.currentSrc};
            offered = card;
            return setExpiredFeedback(true, {status:daily, player, dismiss,
                waiting:!showing || (!panel && !playingAd(player)), use:() => useDailySkip(card)});
        }
        setExpiredFeedback(showing);
        return showing;
    };

    const clearTimers = () => {
        cancelRequest?.();
        cancelRequest = undefined;
        if ( intervalId !== undefined ) { win.clearInterval?.(intervalId); }
        if ( retryTimerId !== undefined ) { win.clearTimeout?.(retryTimerId); }
        if ( requestTimerId !== undefined ) { win.clearTimeout?.(requestTimerId); }
        if ( boundaryTimerId !== undefined ) { win.clearTimeout?.(boundaryTimerId); }
        if ( labelTimerId !== undefined ) { win.clearTimeout?.(labelTimerId); }
        labelTimerId = undefined;
        intervalId = retryTimerId = requestTimerId = undefined;
        boundaryTimerId = undefined;
    };

    const refreshDetectionTimer = () => {
        if ( intervalId !== undefined ) { win.clearInterval?.(intervalId); }
        intervalId = undefined;
        if ( active === false || state !== 'expired' ) { return; }
        intervalId = win.setInterval?.(tick, doc.visibilityState === 'hidden'
            ? HIDDEN_CHECK_INTERVAL_MS : CHECK_INTERVAL_MS);
    };

    const refresh = async ({ resetRetries = true, completed } = {}) => {
        if ( active === false ) { return false; }
        const epoch = ++generation;
        const route = watchPageKey();
        if (route !== policyForWatchPage) dismissed = undefined;
        policyForWatchPage = route;
        resetDaily();
        clearTimers();
        state = 'unknown';
        setExpiredFeedback(false);
        if ( resetRetries ) { retries = 0; }
        let policy;
        try {
            const request = chromeApi?.runtime?.sendMessage?.({ what: 'getYoutubeFeedbackPolicy' });
            policy = await Promise.race([
                Promise.resolve(request),
                new Promise(resolve => {
                    cancelRequest = () => resolve(undefined);
                    requestTimerId = win.setTimeout?.(() => resolve(undefined), POLICY_TIMEOUT_MS);
                }),
            ]);
        } catch {
        }
        if ( active === false || epoch !== generation ) {
            if (!active || (state !== 'unknown' && daily !== 'ready')) stopDailyControls();
            return false;
        }
        if ( requestTimerId !== undefined ) { win.clearTimeout?.(requestTimerId); }
        requestTimerId = undefined;
        cancelRequest = undefined;
        if ( policy?.ready !== true ) {
            stopDailyControls();
            if ( retries < MAX_POLICY_RETRIES ) {
                retries += 1;
                retryTimerId = win.setTimeout?.(() => {
                    retryTimerId = undefined;
                    if ( active && epoch === generation ) { refresh({ resetRetries: false }); }
                }, Math.min(retries, 4) * POLICY_RETRY_MS);
            }
            return false;
        }
        state = policy.enabled !== true ? 'disabled'
            : policy.expired === true ? 'expired' : 'entitled';
        if (state === 'expired' && policyForWatchPage && ['ready', 'used', 'pending'].includes(policy.daily)) {
            daily = policy.daily;
        }
        if (daily !== 'ready') stopDailyControls();
        if ( Number.isFinite(policy.refreshAfterMs) && policy.refreshAfterMs > 0 ) {
            boundaryTimerId = win.setTimeout?.(() => {
                boundaryTimerId = undefined;
                if ( active && epoch === generation ) {
                    dismissed = undefined;
                    if (policy.dailyReset && request) {
                        request.resetDue = true;
                        return;
                    }
                    refresh();
                }
            }, Math.min(2147483647, Math.max(50, policy.refreshAfterMs)));
        }
        refreshDetectionTimer();
        if (daily && completed && completed.route === watchPageKey() &&
            completed.player === doc.getElementById('movie_player')) completedSkip(completed.player);
        return tick();
    };

    const onStorageChanged = (changes, areaName) => {
        if ( areaName !== 'local' && areaName !== 'session' && areaName !== 'managed' ) { return; }
        // Another tab can reserve or refund while our policy is still in flight.
        if (areaName === 'local' && !request && changes.youtubeDailySkipV1 &&
            (daily || (state === 'unknown' && policyForWatchPage))) {
            refresh();
            return;
        }
        if ( areaName === 'managed' || Object.keys(changes || []).some(key => POLICY_STORAGE_KEYS.has(key)) ) {
            refresh();
        }
    };
    const onRuntimeMessage = (message, sender, respond) => {
        if ( message?.youtubeFeedbackPolicyChanged === true ) {
            respond?.(true);
            refresh();
        }
    };
    const onPlaying = ({target} = {}) => {
        if (daily !== 'ready' || request || !(target?.currentTime <= 4)) return;
        const player = doc.getElementById('movie_player');
        if (!player || target !== ownedVideo(player) || player.classList.contains('ad-showing') ||
            Array.from(player.querySelectorAll('.ytp-ad-badge')).some(visible) || interstitial(player)) return;
        watchContent = global.TalonYoutubePlayback?.observeContent(watchContent, target, watchPageKey(), true);
    };
    const onBlur = () => {
        if (!queued) return;
        queued = undefined;
        tick();
    };
    const onVisibilityChange = () => {
        if ( doc.visibilityState !== 'hidden' ) { refresh(); }
        else {
            request = undefined;
            review?.cancel();
            if (daily) setExpiredFeedback(false);
            refreshDetectionTimer();
        }
    };
    const onNavigate = () => {
        // The first ad and the viewer's click can precede YouTube's finish
        // event for this same video. Keep the original, single-use request.
        if (daily && policyForWatchPage === watchPageKey() && (!request || request.valid())) {
            tick();
            return;
        }
        refresh();
    };

    const stop = () => {
        recentWatch = watchContent = undefined;
        active = false;
        resetDaily();
        dismissed = undefined;
        policyForWatchPage = '';
        generation += 1;
        state = 'unknown';
        clearTimers();
        setExpiredFeedback(false);
        if (!detached()) {
            chromeApi?.storage?.onChanged?.removeListener?.(onStorageChanged);
            chromeApi?.runtime?.onMessage?.removeListener?.(onRuntimeMessage);
        }
        doc.removeEventListener?.('playing', onPlaying, true);
        doc.removeEventListener?.('visibilitychange', onVisibilityChange);
        doc.removeEventListener?.('yt-navigate-finish', onNavigate);
        win.removeEventListener?.('blur', onBlur);
        win.removeEventListener?.('pagehide', stop);
        // Keep one dormant BFCache wake listener. No timers or DOM survive stop.
    };

    const start = () => {
        if ( detached() || isSupportedDocument() === false ) { return Promise.resolve(false); }
        if ( active === false ) {
            active = true;
            chromeApi?.storage?.onChanged?.addListener?.(onStorageChanged);
            chromeApi?.runtime?.onMessage?.addListener?.(onRuntimeMessage);
            doc.addEventListener?.('playing', onPlaying, true);
            win.addEventListener?.('blur', onBlur);
            doc.addEventListener?.('visibilitychange', onVisibilityChange);
            doc.addEventListener?.('yt-navigate-finish', onNavigate);
            win.addEventListener?.('pagehide', stop);
            win.removeEventListener?.('pageshow', start);
            win.addEventListener?.('pageshow', start);
        }
        return refresh();
    };

    return {
        revision: 3,
        getState: () => state,
        isActive: () => active,
        init: start,
        start,
        refresh,
        stop,
        tick,
        isAdShowing,
        takeDailyRequest,
    };
};

if ( global.__talonYoutubeEntitlementObserverTest === true ) {
    global.__talonYoutubeEntitlementObserverCreateController = createController;
    return;
}
const controller = createController(global);
global.TalonYoutubeEntitlementObserverController = controller;
controller.init();
})(globalThis);

void 0;
