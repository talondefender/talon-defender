// Shared candidate selection and activation for both YouTube skip modes.
// Loading this file neither inspects the page nor starts an automatic skip.
(function installSkipControls(global) {
if (global.createTalonYoutubeSkipControls) return;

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
        const forward = text.match(/\b(\d{1,2})\s*(?:of|\/|sur|de|von|di|van|av|af)\s*(\d{1,2})\b/i);
        const reverse = !forward && (text.match(/\b(\d{1,2})\s*개\s*중\s*(\d{1,2})\b/) ||
            text.match(/\b(\d{1,2})\s*本中\s*(\d{1,2})\s*本目/));
        if (!forward && !reverse) return null;
        const index = Number(forward ? forward[1] : reverse[2]);
        const total = Number(forward ? forward[2] : reverse[1]);
        return index > 0 && index <= total ? {index, total} : null;
    }

    // Compare the observed transition with the original media clock. A click
    // in the last fraction of a second may coincide with the natural ending.
    function clickDeadline(video, now, stream, position) {
        const remaining = video && Number.isFinite(video.duration) && video.playbackRate > 0
            ? (video.duration - video.currentTime) * 1000 / video.playbackRate : Infinity;
        // An inline ad can end well before the media file. The displayed
        // second is rounded up. A retry cannot extend that ad's first bound.
        if (stream && position?.seconds != null) {
            const rate = Math.max(1, video?.playbackRate || 1);
            const earliest = now + Math.max(0, position.seconds - 1) * 1000 / rate;
            stream.countdownEnd = Math.min(stream.countdownEnd ?? Infinity, earliest);
        }
        return Math.min(now + Math.min(2200, remaining - 100), stream?.countdownEnd ?? Infinity);
    }

    function clickSnapshot(video, now, position) {
        if (!video || video.seeking || video.paused || video.error || video.ended) return;
        return {video, src:video.currentSrc, time:now, position:video.currentTime,
            rate:video.playbackRate, seconds:position?.seconds};
    }

    // The rounded clock cannot prove a final-second click beat the ad's end.
    // Accept only a short jump on that stream at the transition. Both callers
    // must still observe the resumed video advance before counting it.
    function inlineJump(click, video, now) {
        if (click?.seconds !== 1 || click.video !== video || !click.src || click.src !== video.currentSrc ||
            video.ended || video.error || now < click.time || now - click.time > 650) return false;
        const gain = video.currentTime - click.position - (now - click.time) * click.rate / 1000;
        return gain > 0.15 && gain <= 1.15;
    }

    // The player can announce a break before replacing the movie. Remember
    // ordinary watch playback locally, without retaining the player or DOM.
    // An isolated sample at startup may already be an ad awaiting its label.
    function observeContent(previous, video, page, starting = false) {
        if (!page || !video?.currentSrc || video.paused || video.ended || video.seeking ||
            video.error || video.readyState < 2 || !(starting ? video.currentTime >= 0 : video.currentTime > 0)) return previous;
        const src = video.currentSrc;
        const position = video.currentTime;
        // A new source can play briefly before its first ad label. Retain
        // just the preceding movie on this watch page, including its high
        // water mark so a seek back to the start cannot qualify as a new ad.
        if (previous?.page !== page) previous = undefined;
        if (previous?.prior?.src === src) previous = previous.prior;
        const same = previous?.src === src;
        const prior = same || !previous?.playing ? previous?.prior :
            {page, src:previous.src, position:previous.position, peak:previous.peak, playing:true};
        const playing = position >= 1 || (same && (previous.playing || position > previous.position));
        const peak = same ? Math.max(previous.peak, position) : position;
        // A playing event very close to zero can precede the first poll.
        // Two advancing, unmarked polls establish ordinary playback.
        const initialPlay = starting && !same && position <= 0.05;
        const startup = position < 1 && (!same || (previous.startup &&
            (previous.position === position || previous.initialPlay)));
        return {page, src, position, playing, peak, prior, startup, initialPlay};
    }

    function ongoingContent(sample, video, page) {
        return !!sample?.playing && sample.page === page && sample.src === video?.currentSrc;
    }

    // A player can announce the first ad before either the first content
    // poll or the countdown. Preserve whether we saw only a startup sample.
    function guardOpening(sample, video, page, position) {
        if (!page || !video?.currentSrc || (sample?.page === page && sample.playing) ||
            position.index > 1 || !(video.currentTime >= 0 && video.currentTime <= 4)) {
            return sample;
        }
        const seen = sample?.page === page && sample.src === video.currentSrc;
        if (position.seconds > 0) {
            // A first frame already marked as an ad may match immediately.
            // A source seen playing without the marker needs corroboration,
            // even when the program happens to be exactly as long as the ad.
            if (!seen && Math.abs(video.duration - video.currentTime - position.seconds) <= 1) return sample;
        } else if (!seen && video.duration <= 120) {
            // A short standalone pre-roll may start already marked and
            // never supply a clock. A source change can still identify it.
            return sample;
        }
        const time = video.currentTime;
        return { page, src:video.currentSrc, playing:true, peak:time, position:time,
            startup:seen && sample.startup && time >= sample.position,
            prior:sample?.page === page ? sample.prior : undefined };
    }

    // A source provisionally treated as content can still prove it is an ad.
    // Neither the class, an ordinal nor a clock qualifies it alone.
    function lateFirstAd(sample, video, marked, position) {
        const time = video.currentTime;
        const remaining = video.duration - time;
        const opening = sample.openingPod;
        sample.openingPod = undefined;
        if (position.hasClock) sample.sawClock = true;
        if (!marked ||
            video.paused || video.ended || video.seeking || video.error || video.readyState < 2 ||
            !Number.isFinite(remaining) || remaining <= 0 || position.seconds > remaining + 1 ||
            sample.peak > 4 || time > 4 || time < sample.position) return false;
        // A short pre-roll can start one sample before its label and never
        // expose a numeric timer. Require a paired first position or both a
        // visible ad badge and Skip preview. No ordinary, already advancing
        // program, single generic label, or conflicting clock qualifies.
        const matchesMedia = position.seconds > 0 && Math.abs(position.seconds - remaining) <= 1;
        const paired = position.index === 1 && position.total > 1;
        if (sample.startup && video.duration <= 120 && (paired || position.preview) &&
            (!sample.sawClock || matchesMedia)) {
            // Keep an early click pending when the timer arrives between
            // observations. Once seen, that timer must corroborate playback.
            if (opening ? opening.duration === video.duration && opening.total === position.total &&
                time >= opening.time && time - opening.time <= 1.5 : time <= 1.5) {
                sample.openingPod = opening ?? {time, duration:video.duration, total:position.total};
                if (!sample.sawClock) return time - sample.openingPod.time >= 0.2;
            }
        }
        if (!position.knownBadge || position.index !== 1 || !(position.seconds > 0)) return false;
        // A handoff from an earlier program supplies independent evidence.
        // At startup a matching clock alone cannot identify the source.
        if (sample.prior) return matchesMedia;
        // A pre-roll inside a longer stream may have its own clock. A
        // stationary countdown can also announce a break while the movie
        // is playing. Require the clock to advance with that same media,
        // allowing for whole-second rounding, before either mode acts.
        // On long media, a moving short ad timer can still be over the
        // program. Only collect and confirm samples matching the clip.
        if (video.duration > 120 && !matchesMedia) return false;
        sample.markedAt ??= time;
        sample.markedSeconds ??= position.seconds;
        const elapsed = time - sample.markedAt;
        const counted = sample.markedSeconds - position.seconds;
        return elapsed >= 0.2 && counted > 0 && Math.abs(elapsed - counted) < 1;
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

    return {adRate, visible, owner, preferences, restore, ordinal, clickDeadline, clickSnapshot, inlineJump,
        observeContent, ongoingContent, guardOpening, lateFirstAd, boundary, nextPodSignal};
}

const playback = global.TalonYoutubePlayback = createTalonPlaybackDecisions();

const PLAYER_SELECTOR = '.html5-video-player,#movie_player';
const AD_STATE_SELECTOR = '.html5-video-player.ad-showing,#movie_player.ad-showing';
const LEGACY_SKIP_CONTROL_SELECTOR = '.ytp-ad-skip-button,.ytp-ad-skip-button-modern,.ytp-skip-ad-button';
const NATIVE_SKIP_SELECTOR = LEGACY_SKIP_CONTROL_SELECTOR + ',.ytp-ad-skip-button-slot,[id^="skip-button:"]';
const BUTTON_SELECTOR = 'button,[role="button"]';
const UNRELATED_SURFACE = 'dialog,menu,form,[role="dialog"],[role="alertdialog"],[role="menu"],[role="form"]';
const SKIP_LABEL = /^skip(?:\s+ads?)?$/i;

// Read-only signals shared by the daily offer and the playback controllers.
playback.podPosition = (player, styleOf) => {
    const scoped = selector => Array.from(player.querySelectorAll(selector)).filter(node =>
        node.closest(PLAYER_SELECTOR) === player && !node.disabled && node.getAttribute?.('aria-disabled') !== 'true' &&
        playback.visible(node, styleOf)
    );
    const labels = scoped('.ytp-ad-badge,.ytp-ad-text,.ytp-ad-pod-position,.ytp-ad-simple-ad-badge');
    const position = labels.map(label => playback.ordinal(label.getAttribute?.('aria-label') || label.textContent || ''))
        .find(Boolean);
    const clock = scoped('.ytp-ad-duration-remaining,.ytp-ad-duration-remaining-text')[0];
    const time = clock?.textContent?.trim().match(/^(\d{1,2}):([0-5]\d)$/);
    const preview = !position && !clock && labels.some(node => node.matches?.('.ytp-ad-badge,.ytp-ad-simple-ad-badge')) &&
        scoped('.ytp-ad-preview-container,.ytp-ad-preview-text').length > 0;
    return {...position, knownBadge: !!position, preview, hasClock: !!clock,
        seconds: time ? +time[1] * 60 + +time[2] : null};
};

global.createTalonYoutubeSkipControls = (win, queryAll, markSkipActivation = () => {}, pairedBadges) => {
    const visible = node => playback.visible(node, element => win.getComputedStyle?.(element));
    const ownsMarker = (root, player, selector) => Array.from(root.querySelectorAll(selector))
        .some(marker => !pairedBadges?.has(marker) && marker.closest(PLAYER_SELECTOR) === player && visible(marker));

    // Some ad pairs reuse a single native control across the countdown.
    // A media change or a timeout alone never rearms a still-visible button.
    const observeSkipReset = (stream, player) => {
        const button = stream?.button;
        if (!button || stream.resetButton || !button.matches(NATIVE_SKIP_SELECTOR) || !visible(player)) return;
        // The player can park the entire button outside the DOM, or disable
        // only its slot. freshSkip still requires a new stream and reattachment
        // to this same player before the button can be used again.
        if (button.isConnected === false || (button.closest(PLAYER_SELECTOR) === player &&
            (button.disabled || button.matches(':disabled') || button.closest('[aria-disabled="true"]') || !visible(button)))) {
            stream.resetButton = button;
        }
    };

    // An interstitial can time out independently of the underlying video.
    // Keep the earliest plausible end of its rounded countdown across retries.
    const panelClickDeadline = (state, panel, now) => {
        const clock = panel.querySelector('[id^="timed-pie-countdown:"]');
        const value = clock?.textContent?.trim();
        if (clock && visible(clock) && /^\d{1,3}$/.test(value)) {
            const earliest = now + Math.max(0, Number(value) - 1) * 1000;
            state.panelEnd = Math.min(state.panelEnd ?? Infinity, earliest);
        }
        return Math.min(now + 500, state.panelEnd ?? Infinity);
    };

    const eligibleSkip = button => {
        // A matching parent, a promotional sentence or an anchor must never
        // authorize a click. Native button identities work in every locale.
        if (button.closest('a,#talon-youtube-ad-feedback,#talon-youtube-ad-feedback-live,#talon-youtube-review,[aria-disabled="true"]') ||
            button.disabled || button.matches(':disabled') ||
            button.querySelector(BUTTON_SELECTOR + ',a') || !visible(button)) return false;
        const player = button.closest(PLAYER_SELECTOR);
        if (!player || !visible(player)) return false;
        const label = button.getAttribute('aria-label') || button.getAttribute('title') || button.textContent || '';
        const panel = button.closest('[id^="video-interstitial-"]');
        if (!button.matches(NATIVE_SKIP_SELECTOR)) {
            if (!SKIP_LABEL.test(label.trim())) return false;
            // A generic Skip in a setup dialog can share the player with an
            // ad. An independently verified sponsored panel can itself be a dialog.
            const surface = button.closest(UNRELATED_SURFACE);
            if (surface && surface !== player && player.contains(surface) &&
                !(panel && surface.contains(panel))) return false;
        }
        if (panel) return ownsMarker(panel, player, '[id^="ad-badge:"],[id^="timed-pie-countdown:"]');
        return player.matches(AD_STATE_SELECTOR) || ownsMarker(player, player, '.ytp-ad-badge');
    };

    const freshSkip = (stream, button, player, video) => button !== stream.button ||
        (stream.resetButton === button && button.matches(NATIVE_SKIP_SELECTOR) &&
            button.closest(PLAYER_SELECTOR) === player && eligibleSkip(button) &&
            video?.currentSrc && !video.paused && !video.ended && !video.seeking &&
            !video.error && video.readyState >= 2);

    const skipButtonCandidates = () => {
        const candidates = new Set();
        for (const element of queryAll(NATIVE_SKIP_SELECTOR)) {
            // Some older players use a role-less Skip element. A wrapper
            // with interactive descendants is never itself a control.
            if ((element.matches(BUTTON_SELECTOR) || element.matches(LEGACY_SKIP_CONTROL_SELECTOR)) &&
                eligibleSkip(element)) candidates.add(element);
        }
        for (const button of queryAll(BUTTON_SELECTOR)) {
            const label = button.getAttribute('aria-label') || button.getAttribute('title') || button.textContent || '';
            if (SKIP_LABEL.test(label.trim()) && eligibleSkip(button)) candidates.add(button);
        }
        return [...candidates];
    };

    const dispatchSkipActivationEvents = (button, retryDOM = false) => {
        if (!eligibleSkip(button)) return false;
        // A listener can run without skipping the ad. After the same button
        // survives the normal cooldown on the same ad, try the DOM path
        // once so onclick and delegated handlers can receive the retry.
        try {
            if ( !retryDOM && typeof win.CustomEvent === 'function' ) {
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
        // A programmatic click doesn't require focus. Leave the viewer's
        // search field, comment editor or other keyboard target untouched.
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
        if (!eligibleSkip(button)) return false;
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

    const playerPodPosition = player => playback.podPosition(player, node => win.getComputedStyle?.(node));

    return { skipButtonCandidates, dispatchSkipActivationEvents, playerPodPosition, observeSkipReset,
        freshSkip, panelClickDeadline, nativeSkip: button => button.matches(NATIVE_SKIP_SELECTOR) };
};
})(globalThis);
void 0;
