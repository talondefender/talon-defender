// Runs only with the isolated YouTube controller. Never change the player or
// put extension storage, navigation targets or rating data into the page.
(function installYoutubeReview(win) {
    if (win !== win.top || win.createTalonYoutubeReview || win.chrome?.extension?.inIncognitoContext) return;
    const doc = win.document;
    const api = win.chrome;
    const send = async (action, token) => {
        try {
            return await api.runtime.sendMessage({ what: 'youtubeReview', action, token });
        } catch { return {}; }
    };

    const styles = `
        :host { all: initial; position: absolute; top: 14px; right: 14px; z-index: 2147483645;
            display: block; width: 280px; max-width: calc(100% - 28px); color-scheme: dark; }
        section { box-sizing: border-box; padding: 14px 16px 10px; border-radius: 16px;
            background: #0b192bf7; border: 1px solid #48d2e294; color: #f5f9ff;
            box-shadow: 0 6px 24px #0005; font: 14px/1.35 "Segoe UI", Roboto, sans-serif;
            text-align: left; overflow-wrap: anywhere; transition: opacity 180ms ease; }
        header { display: flex; gap: 8px; align-items: center; font-weight: 650; font-size: 15px; }
        img { width: 25px; height: 25px; border-radius: 50%; background: white; }
        p { color: #deeffb; margin: 7px 0 2px; text-wrap: balance; }
        button { background: none; border: 0; padding: 0; font: inherit; color: #bdd5e6;
            cursor: pointer; border-radius: 5px; min-height: 26px; }
        button:hover { color: white; }
        button:focus-visible { outline: 2px solid #79edf6; outline-offset: 1px; }
        header button { margin-left: auto; min-width: 26px; font: 22px/1 sans-serif; }
        div { display: flex; justify-content: space-between; }
        div button { width: 19%; font: 30px/40px "Segoe UI Symbol", sans-serif; color: #ffce60; }
        div button:hover { color: #ffe7a5; }
        footer { text-align: right; font-size: 13px; }
        @media (prefers-reduced-motion: reduce) { section { transition: none; } }
    `;

    function showCard(state, finish) {
        const { player, skipped } = state;
        const host = doc.createElement('div');
        host.id = 'talon-youtube-review';
        const root = host.attachShadow({ mode: 'closed' });
        const text = (key, fallback) => api.i18n.getMessage(key) || fallback;
        const add = (parent, tag, content) => {
            const node = doc.createElement(tag);
            if (content) node.textContent = content;
            parent.appendChild(node);
            return node;
        };
        add(root, 'style', styles);
        const section = add(root, 'section');
        const title = add(section, 'header');
        const logo = add(title, 'img');
        logo.src = api.runtime.getURL('icons/icon128.png');
        logo.alt = '';
        add(title, 'span', state.daily ? text('youtubeReviewBack', 'Back to your video!')
            : skipped ? text('youtubeReviewSkipped', 'Another ad skipped!')
            : text('youtubeReviewShortened', 'Another ad shortened!'));
        const question = text('youtubeReviewQuestion', 'Support Talon Defender with a quick rating.');
        section.setAttribute('aria-label', question);
        const close = add(title, 'button', '×');
        close.title = text('youtubeReviewDismiss', 'Dismiss and never ask again');
        close.setAttribute('aria-label', close.title);
        const copy = add(section, 'p', question);
        copy.setAttribute('role', 'status');
        const stars = add(section, 'div');
        stars.setAttribute('role', 'group');
        stars.setAttribute('aria-label', question);
        let remaining = 8000;
        let timer, start, fading, submitted = false;
        const pause = () => {
            if (timer === undefined) return;
            win.clearTimeout(timer);
            remaining -= win.performance.now() - start;
            timer = undefined;
        };
        const resume = () => {
            if (submitted || timer !== undefined || section.matches(':hover') || root.activeElement) return;
            start = win.performance.now();
            timer = win.setTimeout(() => {
                submitted = true;
                void send('ignored', state.token);
                section.style.opacity = '0';
                fading = win.setTimeout(() => finish(false), 180);
            }, remaining);
        };
        const respond = (event, action) => {
            if (!event.isTrusted || submitted || !host.isConnected) return;
            submitted = true;
            pause();
            if (action === 'rate' || action === 'store') {
                state.responding = true;
                void send(action, state.token);
                copy.textContent = text('popupReviewThanks', 'Thank you for your feedback.');
                stars.remove();
                section.querySelector('footer')?.remove();
                close.remove();
                fading = win.setTimeout(() => finish(false), 1300);
            } else {
                finish(false);
                void send(action, state.token);
            }
        };
        // Keep YouTube's player shortcuts and click-to-pause outside this card.
        for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick',
            'keydown', 'keyup', 'keypress']) {
            section.addEventListener(type, event => {
                event.stopPropagation();
                if (type === 'keydown' && event.key === 'Escape') respond(event, 'close');
            });
        }
        close.addEventListener('click', event => respond(event, 'close'));
        const highlight = score => Array.from(stars.children).forEach((button, i) => {
            button.textContent = i < score ? '★' : '☆';
        });
        for (let score = 1; score <= 5; score++) {
            const button = add(stars, 'button', '☆');
            button.setAttribute('aria-label', text('popupReviewStarAria',
                'Rate Talon Defender {rating} out of 5 stars').replace('{rating}', String(score)));
            button.addEventListener('focus', () => highlight(score));
            button.addEventListener('blur', () => highlight(0));
            button.addEventListener('pointerenter', () => highlight(score));
            button.addEventListener('click', event => respond(event, score >= 4 ? 'store' : 'rate'));
        }
        stars.addEventListener('pointerleave', () => highlight(0));
        add(add(section, 'footer'), 'button', text('youtubeReviewLater', 'Maybe later'))
            .addEventListener('click', event => respond(event, 'later'));
        section.addEventListener('pointerenter', pause);
        section.addEventListener('pointerleave', resume);
        section.addEventListener('focusin', pause);
        section.addEventListener('focusout', () => queueMicrotask(() => {
            if (host.isConnected) resume();
        }));
        player.appendChild(host);
        return {
            start() {
                // A modal, covering element or clipped ancestor can leave the
                // card laid out but unreachable. The closed shadow tree
                // retargets hits on its buttons to the host in the document.
                for (const button of root.querySelectorAll('button')) {
                    const rect = button.getBoundingClientRect();
                    if (!rect.width || !rect.height ||
                        doc.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) !== host) {
                        return false;
                    }
                }
                resume();
                return true;
            },
            host,
            remove() {
                pause();
                win.clearTimeout(fading);
                host.remove();
            },
        };
    }

    win.createTalonYoutubeReview = ({ isAdShowing, ownedVideo, elementIsActionable }) => {
        let pending, card, timer, listening = false;
        const inView = player => {
            const rect = player.getBoundingClientRect();
            return rect.top >= -10 && rect.right <= win.innerWidth + 10 &&
                rect.top + 225 <= win.innerHeight && rect.right >= 300;
        };
        const eligible = player => doc.visibilityState === 'visible' && !doc.fullscreenElement &&
            !doc.pictureInPictureElement && win.location.pathname === '/watch' &&
            /^(www\.)?youtube\.com$/.test(win.location.hostname) &&
            player?.isConnected && player === doc.getElementById('movie_player') &&
            !player.matches('.ytp-fullscreen,.ytp-live,.ytp-live-stream,.ytp-player-minimized') &&
            !player.closest('ytd-miniplayer,ytd-reel-video-renderer,ytd-shorts') &&
            player.clientWidth >= 400 && player.clientHeight >= 300 && elementIsActionable(player) && inView(player);
        const cancel = (notify = true) => {
            const token = pending?.token;
            pending = undefined;
            win.clearTimeout(timer);
            timer = undefined;
            if (listening) {
                api.storage.onChanged.removeListener(onStorage);
                api.runtime.onMessage.removeListener(onMessage);
                listening = false;
            }
            if (card) {
                card.remove();
                card = undefined;
                if (notify) void send('interrupted', token);
            }
        };
        const onStorage = (changes, area) => {
            if (area === 'local' && ((!pending?.responding && changes.popupReviewResponded?.newValue) ||
                changes.talonEntitlement || changes.filteringModeDetails || changes.autoBackoffSubsystemsV1)) cancel();
        };
        const onMessage = message => {
            if (message?.youtubeFeedbackPolicyChanged) cancel();
        };
        const watchPageKey = () => {
            const loc = win.location;
            if (loc.pathname !== '/watch' || !loc.search) return loc.href;
            const ids = new URLSearchParams(loc.search).getAll('v');
            return ids.length === 1 && /^[\w-]+$/.test(ids[0])
                ? loc.origin + '/watch?v=' + ids[0] : loc.href;
        };
        const navigation = () => {
            if (pending && pending.url !== watchPageKey()) cancel();
        };
        const handled = (player, kind, clickUntil, position, click) => {
            if (!eligible(player)) return;
            const url = watchPageKey();
            if (pending?.player === player && pending.url === url && !pending.skipped) return;
            pending = { player, skipped: kind === 'skip', daily: kind === 'daily', url, clickUntil, click,
                // An unnumbered automatic skip may be the first ad of a pair.
                // The daily controller already waits for the break to settle.
                moreAds: kind !== 'daily' && (!position?.total || position.index < position.total) };
        };
        const ad = (timedOut, returningPlayer) => {
            // The same stream's ad marker can blink back after measured
            // acceleration. Restart the content check without counting twice
            // or extending its deadline. Never restart a claim already sent.
            if (pending?.waiting && pending.player === returningPlayer &&
                !pending.skipped && !pending.daily && !listening && !card) {
                win.clearTimeout(timer);
                timer = undefined;
                pending = { ...pending, waiting: false };
                return;
            }
            if (card || pending?.waiting || (timedOut && pending?.skipped)) cancel();
        };
        const playing = (state, video) => eligible(state.player) && watchPageKey() === state.url &&
            !state.player.matches('.ad-showing,.ad-interrupting') &&
            !elementIsActionable(state.player.querySelector('.ytp-live-badge')) &&
            video?.matches('.html5-main-video') && !video.error && !video.paused && !video.ended &&
            !video.seeking && video.readyState >= 2 && video.playbackRate > 0 && video.playbackRate < 16 &&
            Number.isFinite(video.duration) && video.duration > 0;
        const content = () => {
            if (!pending) return;
            const state = pending;
            if (!eligible(state.player) || state.url !== watchPageKey()) return cancel();
            if (card || state.waiting) return;
            // A dispatched click is only a candidate. The ad must disappear
            // early, then the resumed video must actually advance.
            const video = ownedVideo(state.player);
            const now = Date.now();
            if (state.skipped && !state.deadline && now >= state.clickUntil) {
                if (!win.TalonYoutubePlayback?.inlineJump(state.click, video, now)) return cancel();
                state.inline = true;
            }
            if (state.inline && (video !== state.click.video || video.currentSrc !== state.click.src)) return cancel();
            // Give a buffering player a bounded opportunity to start. No
            // polling or listeners survive this controller's normal teardown.
            state.deadline ??= now + 10000;
            if (now > state.deadline) return cancel();
            if (!playing(state, video)) return;
            const position = video.currentTime;
            const source = video.currentSrc;
            state.waiting = true;
            const current = () => pending === state && !isAdShowing() && playing(state, video) &&
                ownedVideo(state.player) === video && source === video.currentSrc && video.currentTime > position;
            // Allow the full handoff interval if the player announced more
            // ads. A following ad cancels this timer before it counts.
            timer = win.setTimeout(async () => {
                if (pending !== state) return;
                if (!current()) return cancel();
                try {
                    listening = true;
                    api.storage.onChanged.addListener(onStorage);
                    api.runtime.onMessage.addListener(onMessage);
                    const result = await send(state.daily ? 'daily' : 'skip');
                    const granted = result?.attempt > 0 && result.token;
                    if (!current()) {
                        if (granted) void send('release', result.token);
                        if (pending === state) cancel();
                        return;
                    }
                    if (!granted) return cancel();
                    state.token = result.token;
                    card = showCard(state, cancel);
                    if (!current() || !elementIsActionable(card.host) || !card.start()) {
                        cancel(false);
                        void send('release', state.token);
                        return;
                    }
                    const receipt = await send('shown', state.token);
                    if (!receipt?.shown) {
                        if (pending === state) cancel(false);
                        void send('release', state.token);
                    }
                } catch {
                    if (state.token) void send('release', state.token);
                    if (pending === state) cancel();
                }
            }, state.moreAds ? 2200 : 1000);
        };
        return { ad, handled, content, cancel, navigation, watchPageKey };
    };
})(globalThis);

void 0;
