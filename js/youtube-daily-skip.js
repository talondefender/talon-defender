// A manual skip is scoped to one click and one ad break in the requesting document.
// The expired profile never receives an automatic protection registration.
const KEY = 'youtubeDailySkipV1';
const REVIEW = 'youtubeDailyReviewV1';
const RESERVATION = 'youtubeDailyReservation';
// Four seconds to claim the gesture, up to 28 seconds for the break, plus
// headroom for the worker to persist the result.
const RESERVATION_MS = 40000;

// YouTube can replace the current route without replacing the document.
// Chrome keeps sender.url at the initial page in that case. Only trust the
// browser's current tab URL on the same origin as the sending document.
export function isCurrentWatchPage(sender) {
    try {
        const original = new URL(sender.url);
        const current = new URL(sender.tab?.url ?? sender.url);
        return current.origin === original.origin &&
            /^https:\/\/(?:www\.)?youtube\.com$/.test(current.origin) &&
            current.pathname === '/watch' && current.search.length > 1;
    } catch { return false; }
}

export function localDay(now) {
    const date = new Date(now);
    return date.getFullYear() * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
}

// The page binds its Skip callback before making the button visible. Collect
// that binding only after eligibility is confirmed. This cannot click a
// button, change playback or install the paid player guard.
export async function prepareDailyControls(scripting, target) {
    // Make the shared position reader available before the offer. Loading
    // these definitions alone never installs a controller or changes media.
    await scripting.executeScript({target, world: 'ISOLATED', injectImmediately: true,
        files: ['js/scripting/youtube-skip-controls.js']});
    await scripting.executeScript({target, world: 'MAIN', injectImmediately: true,
        files: ['js/scripting/youtube-native-skip.js']});
    await scripting.executeScript({target, world: 'MAIN', injectImmediately: true,
        func: () => { globalThis.TalonYoutubeNativeSkipController?.prepareDaily(); }});
}

export async function executeDailySkip(scripting, details) {
    const { target } = details;
    await scripting.executeScript({target, world: 'ISOLATED', injectImmediately: true,
        files: ['js/scripting/youtube-skip-controls.js']});
    // Older controls can still accept the ordinary DOM activation sequence.
    await scripting.executeScript({target, world: 'MAIN', injectImmediately: true,
        func: () => { globalThis.TalonYoutubeNativeSkipController?.armDaily(); }}).catch(() => {});
    return scripting.executeScript({...details, injectImmediately: true});
}

export function createDailySkip({storage, policy, prepare, execute, now = Date.now}) {
    let busy = false;
    const pendingMs = async (saved, time) => {
        const pending = saved?.pending;
        if (!pending?.id || !Number.isFinite(pending.until) || pending.until <= time) return 0;
        // Session storage survives a worker restart but not a browser exit.
        // If unavailable, the bounded local lease still prevents concurrent use.
        if (pending.session) {
            try {
                if ((await storage.session.get(RESERVATION))[RESERVATION] !== pending.id) return 0;
            } catch {}
        }
        return Math.min(RESERVATION_MS, pending.until - time);
    };
    const describe = async sender => {
        const access = await policy(sender);
        if (!access.dailyEligible) return access;
        const saved = (await storage.local.get(KEY))[KEY];
        const time = now();
        const remaining = await pendingMs(saved, time);
        if (remaining) {
            return {...access, daily:'pending',
                refreshAfterMs: Math.min(remaining + 50, access.refreshAfterMs ?? Infinity)};
        }
        const next = new Date(time);
        next.setHours(24, 0, 0, 0);
        const daily = saved?.day >= localDay(time) ? 'used' : 'ready';
        if (daily === 'ready' && prepare && sender.tab.active) {
            await prepare({tabId: sender.tab.id, documentIds: [sender.documentId]}).catch(() => {});
        }
        const resetAfterMs = next.getTime() - time + 50;
        // Only a calendar reset can wait for the current break to finish.
        // A simultaneous or earlier access change must take priority.
        if (resetAfterMs < (access.refreshAfterMs ?? Infinity)) {
            return { ...access, daily, dailyReset: true, refreshAfterMs: resetAfterMs };
        }
        return { ...access, daily };
    };
    const use = async sender => {
        if (busy || sender?.tab?.active !== true || sender.tab.incognito ||
            sender.frameId !== 0 || !sender.documentId) return {};
        busy = true;
        try {
            const access = await policy(sender);
            if (!access.ready || !access.enabled || !access.expired || !access.dailyEligible) return {};
            const saved = (await storage.local.get(KEY))[KEY];
            const time = now();
            if (await pendingMs(saved, time)) return {};
            const previous = saved?.day ? {day:saved.day, count:saved.count} : undefined;
            const day = localDay(time);
            if (previous?.day >= day) return { daily: 'used' };
            // Keep the last completed day intact. Only a successful result
            // below may replace it. Other tabs see the local change immediately.
            const count = Math.min(3, (Number.isInteger(previous?.count) ? previous.count : 0) + 1);
            const pending = {id: crypto.randomUUID(), until: time + RESERVATION_MS};
            try {
                await storage.session.set({[RESERVATION]: pending.id});
                pending.session = true;
            } catch {}
            await storage.local.set({ [KEY]: { ...previous, pending } });
            let success = false;
            try {
                const results = await execute({
                    target: { tabId: sender.tab.id, documentIds: [sender.documentId] },
                    world: 'ISOLATED', func: runManualYoutubeSkip,
                });
                success = results?.length === 1 && results[0]?.result === true;
            } catch { /* Document closed or site permission withdrawn. */ }
            // An old result must not erase a newer reservation or completion.
            if ((await storage.local.get(KEY))[KEY]?.pending?.id !== pending.id) return {};
            if (success) await storage.local.set({ [KEY]: { day, count } });
            else if (previous) await storage.local.set({ [KEY]: previous });
            else await storage.local.remove(KEY);
            if (pending.session) {
                try { await storage.session.remove(RESERVATION); } catch {}
            }
            if (!success) return { daily: 'ready' };
            // One use can authorize one subsequent review check in this
            // document. A review response never changes the skip allowance.
            try {
                await storage.session.set({ [REVIEW]: {
                    document: sender.documentId, until: now() + 60000,
                } });
            } catch { /* A missing review grant never changes a completed skip. */ }
            return { daily: 'used', success: true };
        } catch { return {}; }
        finally { busy = false; }
    };
    return { describe, use };
}

export async function consumeDailyReview(storage, sender, time) {
    const grant = (await storage.session.get(REVIEW))[REVIEW];
    if (!grant || grant.document !== sender.documentId ||
        !Number.isFinite(grant.until) || grant.until <= time) return false;
    await storage.session.remove(REVIEW);
    return true;
}

// Chrome serializes this packaged function into the isolated world. It needs
// the live, single-use gesture kept by the top-frame presentation controller.
export async function runManualYoutubeSkip() {
    const request = globalThis.TalonYoutubeEntitlementObserverController?.takeDailyRequest?.();
    if (!request?.valid()) return false;
    const { player, valid } = request;
    const playback = globalThis.TalonYoutubePlayback;
    const controls = globalThis.createTalonYoutubeSkipControls(window,
        selector => Array.from(player.querySelectorAll(selector)));
    const showing = () => request.hasVideoAd?.(player) ?? player.classList.contains('ad-showing');
    const samePlayer = () => valid() && player.isConnected &&
        player === document.getElementById('movie_player');
    const visible = node => playback.visible(node, element => getComputedStyle(element));
    const owner = () => playback.owner(Array.from(player.querySelectorAll('video')).filter(video =>
        video.closest('.html5-video-player,#movie_player') === player), visible);
    const playable = video => video?.currentSrc && !video.paused && !video.error &&
        !video.ended && !video.seeking && video.readyState >= 2;
    const actionable = button => visible(button) &&
        button.closest('.html5-video-player,#movie_player') === player &&
        !button.closest('#talon-youtube-ad-feedback,#talon-youtube-ad-feedback-live,[aria-disabled="true"]') &&
        !button.disabled && !button.matches(':disabled');
    const panel = () => request.interstitial?.(player);
    if (!samePlayer() || !visible(player)) return false;
    if (request.panel ? panel() !== request.panel : !showing() || owner() !== request.video ||
        !playable(request.video) || request.video.currentSrc !== request.src) return false;

    // Only the clicked player can continue this break. YouTube may advance
    // the ordinal, reset a clock, replace the media or briefly return to content.
    const stream = (video, position) => ({
        video, src: video?.currentSrc, lastPosition: video?.currentTime,
        attempts: 0, retryAt: 0, settlingUntil: 0, deadline: Date.now() + 18000, ...position,
    });
    return new Promise(resolve => {
        let ad = stream(request.video, controls.playerPodPosition(player));
        const opening = ad;
        ad.controlsOnly = ad.nativeOnly = request.controlsOnly;
        const gapMs = 2200;
        let finished = false, credited = false, gapUntil = 0, boundaryAt = 0;
        let timer, deadline, observer, navigationUntil = 0;
        const events = ['ended', 'emptied', 'loadstart', 'seeking', 'pause', 'error'];
        // A rate write can succeed while the player stalls or ignores it.
        // Compare progress on the original stream with the viewer's own speed.
        const observeProgress = () => {
            const { video, boost } = ad;
            if (!boost || video.currentSrc !== ad.src || video.seeking) return;
            const normal = boost.position + (Date.now() - boost.time) * boost.rate / 1000;
            if (video.currentTime > normal + 0.15) ad.gained = true;
        };
        const restore = () => {
            if (!ad.saved) return;
            observeProgress();
            ad.boost = undefined;
            playback.restore(ad.video, ad.saved);
            ad.saved = undefined;
        };
        const finish = () => {
            if (finished) return;
            finished = true;
            clearInterval(timer);
            clearTimeout(deadline);
            observer?.disconnect();
            for (const name of events) player.removeEventListener(name, mediaChanged, true);
            window.removeEventListener('pagehide', finish);
            window.removeEventListener('blur', finish);
            document.removeEventListener('visibilitychange', finish);
            document.removeEventListener('yt-navigate-start', suspend);
            document.removeEventListener('yt-navigate-finish', resume);
            restore();
            resolve(credited);
        };
        const credit = (transition = boundaryAt || (gapUntil && gapUntil - gapMs) || Date.now()) => {
            // A click dispatch alone says nothing about whether it worked.
            // Require an early transition or measured time saved. Keep any
            // confirmed success from an earlier ad in the same break.
            if (ad.gained || (ad.attempts && transition < ad.clickUntil &&
                (!ad.ended || ad.endedEarly))) credited = true;
        };
        // A timestamp or playlist edit can fire the same events as a new
        // watch video. Stop touching media until the original request, ad
        // and player have all been revalidated.
        const suspend = () => {
            if (finished || navigationUntil) return;
            navigationUntil = Date.now() + gapMs;
            restore();
        };
        const resume = () => {
            if (finished || !navigationUntil) return;
            if (Date.now() >= navigationUntil || !samePlayer() ||
                (ad.panel ? panel() !== ad.panel :
                    !showing() || ad.video !== owner() || ad.src !== ad.video?.currentSrc ||
                    !playable(ad.video))) return finish();
            navigationUntil = 0;
            tick();
        };
        const mediaChanged = event => {
            if (event.target !== ad.video || navigationUntil) return;
            const v = ad.video;
            if ((v.ended || event.type === 'ended') && !ad.ended && v.currentSrc === ad.src) {
                ad.ended = true;
                ad.endedEarly = Number.isFinite(v.duration) && v.currentTime >= v.duration - 0.1 &&
                    Date.now() < ad.clickUntil;
            }
            if (gapUntil) return;
            if (panel() || !showing()) return tick();
            if (event.type === 'error') return finish();
            if (v.ended || !v.currentSrc || v.currentSrc !== ad.src ||
                ['ended','emptied','loadstart'].includes(event.type)) {
                restore();
                ad.boundary = true;
                boundaryAt ||= Date.now();
                if (v.ended || event.type === 'ended') credit();
            } else if (!ad.settlingUntil && !ad.boundary) {
                // A viewer pause or seek cancels this request.
                finish();
            }
        };
        const accelerate = video => {
            if (!Number.isFinite(video.duration) || video.duration <= 0 ||
                !(video.playbackRate > 0 && video.playbackRate < playback.adRate)) return;
            ad.saved = playback.preferences(video, ad.saved);
            try {
                video.playbackRate = playback.adRate;
                if (video.playbackRate === playback.adRate) {
                    video.muted = true;
                    ad.boost = { position: video.currentTime, time: Date.now(), rate: ad.saved.rate };
                }
            } catch { restore(); }
        };
        const activate = (button, now) => {
            if (now < ad.retryAt || ad.attempts >= 3 || !button) return false;
            restore();
            ad.attempts++;
            if (ad.panel) {
                ad.clickUntil = controls.panelClickDeadline(ad, ad.panel, now);
            } else {
                const position = controls.playerPodPosition(player);
                ad.clickUntil = playback.clickDeadline(ad.video, now, ad, position);
                ad.click = playback.clickSnapshot(ad.video, now, position);
            }
            ad.settlingUntil = now + 1000;
            ad.retryAt = ad.settlingUntil + 500;
            const retryDOM = ad.button === button && !ad.resetButton && !ad.retriedDOM;
            if (controls.dispatchSkipActivationEvents(button, retryDOM)) {
                // Synchronous removal is direct evidence even in the last
                // second. A returning panel still cancels the pending gap.
                if (ad.panel ? !ad.panel.isConnected :
                    button.isConnected === false && !showing()) ad.clickUntil = now + 500;
                if (retryDOM) ad.retriedDOM = true;
                ad.button = button;
                ad.resetButton = undefined;
                return true;
            }
            ad.attempts--;
            ad.settlingUntil = 0;
            return false;
        };
        const check = () => {
            if (finished) return;
            if (!samePlayer()) return finish();
            const now = Date.now();
            if (navigationUntil) {
                if (now >= navigationUntil) finish();
                return;
            }
            observeProgress();
            if (gapUntil && now >= gapUntil) {
                if (!showing() && !panel()) credit();
                return finish();
            }
            // A sponsored card can replace the video entirely. Only operate
            // its own Skip control, never Replay, Learn more or the video below.
            const card = panel();
            if (card) {
                // A refresh can rebuild the placement without ending it.
                // Preserve its original countdown, attempts and cooldown.
                if (card === ad.panel || (ad.panel && card.id && card.id === ad.panel.id)) {
                    ad.panel = card;
                    gapUntil = 0;
                } else {
                    restore();
                    credit();
                    ad = stream(null, controls.playerPodPosition(player));
                    ad.panel = card;
                    boundaryAt = gapUntil = 0;
                }
                if (now >= ad.deadline) return finish();
                const button = controls.skipButtonCandidates().find(node => card.contains(node) && actionable(node));
                activate(button, now);
                return;
            }
            controls.observeSkipReset(ad, player);
            if (!showing()) {
                // Never accelerate, mute, pause or click through the watch video.
                // A brief loss of the ad class alone isn't the end of a pair.
                restore();
                if (!gapUntil) {
                    gapUntil = now + gapMs;
                    const {video, click} = ad;
                    // Snapshot a forward skip at the transition, before a
                    // later viewer seek or navigation can move the clock.
                    if (click && video.currentSrc === ad.src && (playback.inlineJump(click, video, now) ||
                        (now < ad.clickUntil &&
                            video.currentTime > click.position + (now - click.time) * click.rate / 1000 + 0.15))) {
                        ad.jump = video.currentTime;
                    }
                }
                // A completed seek followed by normal playback confirms an
                // early skip even if navigation ends the pair wait early.
                if (ad.jump !== undefined && ad.video.currentSrc === ad.src &&
                    playable(ad.video) && ad.video.currentTime > ad.jump) credited = true;
                // A disappearing class can flicker on the same unskipped ad.
                // Only commit immediately on measured progress or a handoff.
                if (ad.gained || (ad.video?.currentSrc && ad.video.currentSrc !== ad.src)) {
                    credit();
                    if (ad.total && ad.index === ad.total) return finish();
                }
                return;
            }
            if (request.awaitingControl) {
                restore();
                boundaryAt ||= gapUntil ? gapUntil - gapMs : now;
                gapUntil = 0;
                credit();
                if (now >= ad.deadline) finish();
                return;
            }
            const video = owner();
            if (!video || !video.currentSrc || video.ended || video.readyState < 2) {
                restore();
                boundaryAt ||= now;
                if (now - boundaryAt > 5000) finish();
                return;
            }
            const position = controls.playerPodPosition(player);
            const boundary = playback.boundary(ad, video);
            const next = playback.nextPodSignal(ad, position, video);
            if (gapUntil && !boundary) {
                // Same stream returned. Retain its cooldown and attempt count.
                if (!ad.button) {
                    ad.returnedUntil = gapUntil;
                    ad.returnPosition = ad.lastPosition;
                }
                ad.jump = undefined;
                gapUntil = 0;
            }
            if (boundary) {
                restore();
                boundaryAt ||= gapUntil ? gapUntil - gapMs : now;
                // A marker that blinks back on during content is no more
                // reliable than one that never disappeared. Require another
                // signal before speeding up the replacement stream.
                if (!next) {
                    if (gapUntil) credit();
                    gapUntil = 0;
                    ad.boundary = true;
                    if (now >= ad.deadline) return finish();
                    const fresh = controls.skipButtonCandidates().find(node =>
                        controls.freshSkip(ad, node, player, video) && actionable(node));
                    if (!fresh || !playable(video)) return;
                    credit();
                    ad = stream(video, position);
                    ad.controlsOnly = true;
                    boundaryAt = 0;
                    activate(fresh, now);
                    return;
                }
                if (!playable(video)) {
                    if (now - boundaryAt > 5000) finish();
                    return;
                }
                credit();
                ad = stream(video, position);
                boundaryAt = gapUntil = 0;
            } else {
                if (now < ad.settlingUntil) return;
                if (!playable(video)) return finish();
                if (ad.button && !actionable(ad.button)) ad.controlsOnly = true;
                boundaryAt = ad.settlingUntil = 0;
                ad.lastPosition = video.currentTime;
                if (position.index && !ad.index) Object.assign(ad, position);
                if (position.seconds != null) ad.seconds = position.seconds;
            }
            if (now >= ad.deadline) return finish();
            if (now >= ad.retryAt && ad.attempts < 3 &&
                activate(controls.skipButtonCandidates().find(button => actionable(button) &&
                    (!ad.nativeOnly || controls.nativeSkip(button))), now)) return;
            if (ad.returnedUntil !== undefined) {
                if (now < ad.returnedUntil || video.currentTime > ad.returnPosition) return;
                ad.returnedUntil = undefined;
            }
            // A click may precede the second observation of a pre-roll.
            // Upgrade only that exact clip, before a native click or handoff.
            if (ad === opening && ad.controlsOnly && !ad.attempts && request.confirmOpening?.()) {
                ad.controlsOnly = ad.nativeOnly = false;
            }
            if (!ad.controlsOnly) accelerate(video);
        };
        const tick = () => { try { check(); } catch { finish(); } };
        try {
            observer = new MutationObserver(tick);
            observer.observe(player, {attributes:true, attributeFilter:['class']});
            for (const name of events) player.addEventListener(name, mediaChanged, true);
            window.addEventListener('pagehide', finish);
            window.addEventListener('blur', finish);
            document.addEventListener('visibilitychange', finish);
            document.addEventListener('yt-navigate-start', suspend);
            document.addEventListener('yt-navigate-finish', resume);
            timer = setInterval(tick, 100);
            deadline = setTimeout(finish, 28000);
            tick();
        } catch { finish(); }
    });
}
