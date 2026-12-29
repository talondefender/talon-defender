// Page-world support for the native YouTube Skip control. The paid guard
// owns its normal lifetime. A daily offer can only collect callbacks until
// the worker authorizes one short handoff for the selected player.
(function installNativeSkip(win) {
    if (win.TalonYoutubeNativeSkipController) return;
    const doc = win.document;
    const SKIP_REQUEST_EVENT = 'talon-youtube-native-skip';
    const NATIVE_SKIP_SELECTOR = '.ytp-skip-ad-button,.ytp-ad-skip-button,.ytp-ad-skip-button-modern,.ytp-ad-skip-button-slot,[id^="skip-button:"]';
    const interstitial = node => node?.closest?.('[id^="video-interstitial-"]')
        ?.querySelector?.('[id^="ad-badge:"],[id^="timed-pie-countdown:"]');
    // A second ad can have a badge and clock without the player class.
    // Recheck both here, independently of isolated-world candidate selection.
    const timedBadge = player => {
        const ownsVisible = node => node.isConnected && !node.hidden &&
            node.closest('.html5-video-player,#movie_player') === player &&
            !node.closest('[hidden],[inert],[aria-hidden="true"]') &&
            node.checkVisibility?.({checkOpacity:true, checkVisibilityCSS:true}) !== false &&
            Array.from(node.getClientRects()).some(rect => rect.width > 0 && rect.height > 0);
        return Array.from(player.querySelectorAll?.('.ytp-ad-badge') || []).some(ownsVisible) &&
            Array.from(player.querySelectorAll('.ytp-ad-duration-remaining,.ytp-ad-duration-remaining-text'))
                .some(clock => ownsVisible(clock) && /^(?!0{1,2}:00$)\d{1,2}:[0-5]\d$/.test(clock.textContent.trim()));
    };
    const skipCallbacks = new WeakMap();
    // The browser owns one-shot handlers. Keep page listeners unwrapped.
    const browserDispatch = new WeakSet();
    const add = win.EventTarget?.prototype?.addEventListener;
    const remove = win.EventTarget?.prototype?.removeEventListener;
    const hooks = [];
    let installed = false, paid = false, daily = false;
    let armedUntil = 0, armedPlayer, armedRoute, deadline;
    // The observer runs in a separate world. Use the same conservative
    // identity here, including the full URL for ambiguous video IDs.
    const watchPageKey = () => {
        const loc = win.location;
        if (loc?.pathname !== '/watch' || !loc.search) return '';
        const ids = new URLSearchParams(loc.search).getAll('v');
        return ids.length === 1 && /^[\w-]+$/.test(ids[0])
            ? loc.origin + '/watch?v=' + ids[0] : loc.href;
    };
    const activateSkipControl = request => {
        if (!installed || (!paid && (!armedUntil || Date.now() >= armedUntil ||
            doc.visibilityState !== 'visible' || armedRoute !== watchPageKey()))) return false;
        const button = request?.target;
        try {
            if ( !button?.matches?.(NATIVE_SKIP_SELECTOR) || button.isConnected === false ||
                button.disabled || button.matches(':disabled') || button.hidden ||
                button.getAttribute?.('aria-disabled') === 'true' ) { return false; }
            const player = button.closest?.('.html5-video-player,#movie_player');
            if (!player || (!player.classList?.contains('ad-showing') &&
                !interstitial(button) && !timedBadge(player))) return false;
            if (!paid && player !== armedPlayer) return false;
            const style = win.getComputedStyle?.(button);
            if ( style && (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) ) { return false; }
            const rects = button.getClientRects?.();
            if ( rects && rects.length === 0 ) { return false; }
            const callbacks = (skipCallbacks.get(button) || []).filter(entry => !entry.signal?.aborted);
            if ( callbacks.length === 0 || typeof win.MouseEvent !== 'function' ||
                button.onclick || browserDispatch.has(button) ) { return false; }
            const rect = button.getBoundingClientRect?.();
            const event = new win.MouseEvent('click', { bubbles: true, cancelable: true, composed: true,
                view: win, button: 0, detail: 1,
                clientX: rect ? rect.x + rect.width / 2 : 0,
                clientY: rect ? rect.y + rect.height / 2 : 0 });
            // Invoke the page's native Skip callback, rather than claiming that
            // a software DOM click is trusted browser input. The callback-only
            // context omits that browser-input flag; genuine DOM events and all
            // ordinary page listeners remain untouched.
            let stopped = false;
            const stopImmediate = () => {
                stopped = true;
                event.stopImmediatePropagation();
            };
            const context = new Proxy(event, { get(target, key) {
                if (key === 'stopImmediatePropagation') return stopImmediate;
                if ( key === 'isTrusted' ) { return undefined; }
                if ( key === 'target' || key === 'currentTarget' ) { return button; }
                if ( key === 'composedPath' ) { return () => request.composedPath?.() || [button, player]; }
                const value = Reflect.get(target, key, target);
                return typeof value === 'function' ? value.bind(target) : value;
            } });
            const invoke = () => {
                let invoked = false;
                // Target capture listeners precede ordinary listeners, preserving
                // registration order within each group. Immediate cancellation
                // also stops later listeners on the same target.
                let invokedBubble = false;
                callbacks.sort((a, b) => Number(b.capture) - Number(a.capture));
                for ( const entry of callbacks ) {
                    if (stopped || (!entry.capture && event.cancelBubble && !invokedBubble)) break;
                    // An earlier handler can remove or abort a later handler.
                    // A new registration of the same function is a new entry.
                    if ( !installed || entry.signal?.aborted || !skipCallbacks.get(button)?.includes(entry) ) continue;
                    const { callback } = entry;
                    if (!entry.capture) invokedBubble = true;
                    try {
                        if ( typeof callback === 'function' ) { callback.call(button, context); }
                        else { callback.handleEvent(context); }
                        invoked = true;
                    } catch { }
                }
                return invoked || stopped;
            };
            if (typeof button.dispatchEvent === 'function') {
                // Existing target capture handlers must retain their order.
                if (callbacks.some(entry => entry.capture)) return false;
                // Let the browser run ancestor capture first. Only deliver
                // the callback context if this exact click reaches the
                // button. Avoid invoking the target a second time.
                const atButton = click => {
                    if (click !== event || click.cancelBubble || click.defaultPrevented ||
                        button.onclick || browserDispatch.has(button)) return;
                    if (invoke()) click.stopImmediatePropagation();
                };
                add.call(button, 'click', atButton, true);
                try {
                    button.dispatchEvent(event);
                } finally {
                    remove.call(button, 'click', atButton, true);
                }
                // A canceled click is still a completed dispatch. Falling
                // through to another click would bypass a one-shot guard.
            } else if (!invoke()) return false;
            request.preventDefault?.();
            return true;
        } catch { }
        return false;
    };

    const installSkipControlBridge = () => {
        const proto = win.EventTarget?.prototype;
        if ( !proto ) { return; }
        for ( const method of ['addEventListener', 'removeEventListener'] ) {
            const native = proto[method];
            if ( typeof native !== 'function' ) { continue; }
            const wrapped = new Proxy(native, { apply(target, thisArg, args) {
                const result = Reflect.apply(target, thisArg, args);
                if ( !installed || args[0] !== 'click' ) { return result; }
                try {
                    const callback = args[1];
                    const options = args[2];
                    const capture = options === true || options?.capture === true;
                    // Recycled controls can shed their class before cleanup.
                    if (method === 'removeEventListener' ? !skipCallbacks.has(thisArg) :
                        thisArg.matches?.(NATIVE_SKIP_SELECTOR) !== true) return result;
                    if (method === 'addEventListener' && options?.once && !options.signal?.aborted) {
                        browserDispatch.add(thisArg);
                    }
                    let entries = (skipCallbacks.get(thisArg) || []).filter(entry => !entry.signal?.aborted);
                    if ( method === 'removeEventListener' ) {
                        entries = entries.filter(entry => entry.callback !== callback || entry.capture !== capture);
                    } else if ( options?.once !== true &&
                        (typeof callback === 'function' || typeof callback?.handleEvent === 'function') &&
                        entries.length < 8 && !entries.some(entry => entry.callback === callback && entry.capture === capture) ) {
                        entries.push({ callback, capture, signal: options?.signal });
                    }
                    skipCallbacks.set(thisArg, entries);
                } catch { }
                return result;
            } });
            proto[method] = wrapped;
            hooks.push({proto, method, native, wrapped});
        }
        doc.addEventListener(SKIP_REQUEST_EVENT, activateSkipControl);
    };


    const disarm = () => {
        armedUntil = 0;
        armedPlayer = armedRoute = undefined;
        if (deadline !== undefined) win.clearTimeout(deadline);
        deadline = undefined;
    };
    const stopIfIdle = () => {
        if (!installed || paid || daily) return;
        installed = false;
        doc.removeEventListener?.(SKIP_REQUEST_EVENT, activateSkipControl);
        doc.removeEventListener?.('talon-youtube-daily-stop', stopDaily);
        doc.removeEventListener?.('talon-youtube-daily-disarm', disarm);
        win.removeEventListener?.('pagehide', stopDaily);
        for (const {proto, method, native, wrapped} of hooks.splice(0)) {
            if (proto[method] === wrapped) proto[method] = native;
        }
    };
    const stopDaily = () => {
        daily = false;
        disarm();
        stopIfIdle();
    };
    const start = () => {
        if (installed) return;
        installed = true;
        installSkipControlBridge();
        doc.addEventListener('talon-youtube-daily-stop', stopDaily);
        doc.addEventListener('talon-youtube-daily-disarm', disarm);
        win.addEventListener('pagehide', stopDaily);
    };
    win.TalonYoutubeNativeSkipController = {
        activateSkipControl,
        startPaid() { paid = true; stopDaily(); start(); },
        stopPaid() { paid = false; stopIfIdle(); },
        prepareDaily() {
            if (win !== win.top || win.location.pathname !== '/watch') return;
            daily = true;
            start();
        },
        armDaily() {
            const player = doc.getElementById('movie_player');
            if (!daily || paid || !player || (!player.classList.contains('ad-showing') && !timedBadge(player) &&
                !player.querySelector('[id^="video-interstitial-"] [id^="ad-badge:"],'+
                    '[id^="video-interstitial-"] [id^="timed-pie-countdown:"]')) ||
                win.location.pathname !== '/watch' || doc.visibilityState !== 'visible') return;
            disarm();
            armedPlayer = player;
            armedRoute = watchPageKey();
            if (!armedRoute) return disarm();
            armedUntil = Date.now() + 30000;
            deadline = win.setTimeout(disarm, 30000);
        },
    };
})(globalThis);
void 0;
