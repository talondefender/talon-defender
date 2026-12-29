import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { isCurrentWatchPage, runManualYoutubeSkip } from '../js/youtube-daily-skip.js';

const readSource = relativePath =>
  fs.readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8');
const expiredPolicy = { ready: true, enabled: true, expired: true };
const entitledPolicy = { ready: true, enabled: true, expired: false };
const disabledPolicy = { ready: true, enabled: false, expired: true };
const settle = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };

function createHarness(policy = expiredPolicy) {
  const state = {
    adShowing: true,
    feedbackCalls: [],
    intervals: [],
    listeners: new Map(),
    policy,
    requests: [],
    runtimeListener: null,
    skipStops: 0,
    storageListener: null,
    timeouts: [],
  };
  const indicator = { hidden: false, getClientRects: () => [{ width: 20, height: 20 }] };
  const addListener = (name, handler) => state.listeners.set(name, handler);
  const removeListener = (name, handler) => {
    if (state.listeners.get(name) === handler) state.listeners.delete(name);
  };
  const document = {
    visibilityState: 'visible',
    addEventListener: addListener,
    removeEventListener: removeListener,
    querySelector(selector) {
      assert.notEqual(selector, 'video', 'the observer must not control playback');
      return state.adShowing && selector.includes('ad-showing') ? indicator : null;
    },
    querySelectorAll(selector) {
      assert.notEqual(selector, 'video', 'the observer must not control playback');
      return state.adShowing && selector.includes('ytp-ad') ? [indicator] : [];
    },
  };
  const context = {
    __talonYoutubeEntitlementObserverTest: true,
    URLSearchParams,
    document,
    location: new URL('https:' + '//www.youtube.com/watch?v=fixture'),
    addEventListener: addListener,
    removeEventListener: removeListener,
    clearInterval(id) {
      const entry = state.intervals.find(value => value.id === id);
      if (entry) entry.cleared = true;
    },
    clearTimeout(id) {
      const entry = state.timeouts.find(value => value.id === id);
      if (entry) entry.cleared = true;
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    setInterval(handler, delay) {
      const entry = { id: state.intervals.length + 1, handler, delay, cleared: false };
      state.intervals.push(entry);
      return entry.id;
    },
    setTimeout(handler, delay) {
      const entry = { id: state.timeouts.length + 1, handler, delay, cleared: false };
      state.timeouts.push(entry);
      return entry.id;
    },
    TalonYoutubeAdFeedbackController: {
      setActive(active, options) {
        // The banner stays visible even while a click must wait. Keep the
        // playback eligibility assertions independent of the displayed copy.
        state.banner = options?.daily;
        state.offer = state.banner?.waiting ? undefined : state.banner;
        state.waiting = state.banner?.waiting ? state.banner : undefined;
        state.feedbackCalls.push({ active: active === true, mode: options?.mode });
        return true;
      },
      stop(options) {
        state.offer = undefined;
        state.banner = state.waiting = undefined;
        state.feedbackCalls.push({ active: false, mode: options?.mode });
      },
    },
    TalonYoutubeAdSkipController: { stop() { state.skipStops += 1; } },
    chrome: {
      runtime: {
        async sendMessage(request) {
          state.requests.push(request);
          return typeof state.policy === 'function' ? state.policy(request) : state.policy;
        },
        onMessage: {
          addListener(listener) { state.runtimeListener = listener; },
          removeListener(listener) {
            if (state.runtimeListener === listener) state.runtimeListener = null;
          },
        },
      },
      storage: {
        onChanged: {
          addListener(listener) { state.storageListener = listener; },
          removeListener(listener) {
            if (state.storageListener === listener) state.storageListener = null;
          },
        },
      },
    },
  };
  context.top = context;
  context.window = context;
  context.globalThis = context;
  return { context, document, state };
}

async function createController(policy) {
  const harness = createHarness(policy);
  vm.runInNewContext(await readSource('js/scripting/youtube-skip-controls.js'), harness.context);
  vm.runInNewContext(await readSource('js/scripting/youtube-entitlement-observer.js'), harness.context);
  return { ...harness, controller: harness.context.__talonYoutubeEntitlementObserverCreateController(harness.context) };
}

const dailyReady = { ...expiredPolicy, daily: 'ready', dailyEligible: true };
async function createDailyPlayer(policy = dailyReady) {
  const harness = await createController(policy);
  const { state, context, document } = harness;
  const visible = { isConnected: true, getClientRects: () => [{ width: 640, height: 360 }] };
  const videos = [];
  const player = {
    ...visible, clientWidth: 640, clientHeight: 360,
    classList: { contains: name => name === 'ad-showing' && state.adShowing },
    querySelectorAll: selector => selector === 'video.html5-main-video' ? videos : [],
  };
  const video = { ...visible, closest: () => player, currentSrc: 'ad', readyState: 4, paused: false };
  videos.push(video);
  document.getElementById = id => id === 'movie_player' ? player : null;
  state.handled = [];
  context.createTalonYoutubeReview = () => ({
    handled: (target, kind) => state.handled.push({target, kind}),
    cancel() {}, ad() {}, content() {},
  });
  return {...harness, player, video, videos};
}

test('a reservation or refund in another tab wins over a pending daily policy reply', async () => {
  for (const [before, after] of [['ready', 'used'], ['used', 'ready']]) {
    const pending = Promise.withResolvers();
    const {controller, state} = await createDailyPlayer(() => pending.promise);
    const start = controller.start();
    await settle();
    state.policy = {...dailyReady, daily: after};
    state.storageListener({youtubeDailySkipV1: {newValue: after === 'used' ? {day: 20261224} : undefined}}, 'local');
    pending.resolve({...dailyReady, daily: before});
    await start;
    await settle();
    assert.equal(state.offer?.status, after);
    assert.equal(state.requests.length, 2);
  }
});

test('midnight preserves an authorized break and refreshes the next offer after completion', async () => {
  const result = Promise.withResolvers();
  const {controller, state, player, video} = await createDailyPlayer({...dailyReady, refreshAfterMs: 100, dailyReset: true});
  await controller.start();
  const midnight = state.timeouts.find(entry => !entry.cleared && entry.delay === 100);
  state.policy = message => message.what === 'useYoutubeDailySkip' ? result.promise : dailyReady;
  const click = state.offer.use();
  const claimed = controller.takeDailyRequest();
  assert.ok(claimed?.valid());
  midnight.handler();
  await settle();
  assert.equal(claimed.valid(), true);
  assert.equal(state.offer?.status, 'handling');
  state.adShowing = false;
  result.resolve({daily: 'used', success: true});
  await click;
  assert.deepEqual(state.handled, [{target: player, kind: 'daily'}]);
  // The next day's allowance is available for the next break. A blink
  // of the just-completed marker is still part of the old one.
  state.adShowing = true;
  controller.tick();
  assert.equal(state.offer, undefined);
  state.adShowing = false;
  controller.tick();
  video.currentSrc = 'next day ad';
  state.adShowing = true;
  controller.tick();
  assert.equal(state.offer?.status, 'ready');
  assert.equal(state.requests.filter(r => r.what === 'useYoutubeDailySkip').length, 1);
});

test('a real policy change still cancels an active break immediately', async () => {
  const result = Promise.withResolvers();
  const {controller, state} = await createDailyPlayer({...dailyReady, refreshAfterMs: 100});
  await controller.start();
  state.policy = message => message.what === 'useYoutubeDailySkip' ? result.promise : entitledPolicy;
  const click = state.offer.use();
  const claimed = controller.takeDailyRequest();
  state.timeouts.find(entry => !entry.cleared && entry.delay === 100).handler();
  await settle();
  assert.equal(claimed.valid(), false);
  result.resolve({daily: 'used', success: true});
  await click;
  assert.equal(controller.getState(), 'entitled');
  assert.equal(state.offer, undefined);
  assert.equal(state.handled.length, 0);
});

test('a late navigation completion for the same video cannot cancel the requested skip', async () => {
  const pending = Promise.withResolvers();
  const {controller, state, context} = await createDailyPlayer();
  await controller.start();
  state.policy = message => message.what === 'useYoutubeDailySkip' ? pending.promise : dailyReady;
  const click = state.offer.use();
  const claimed = controller.takeDailyRequest();
  for (const suffix of ['', '&t=32s', '&list=playlist', '#comments']) {
    context.location = new URL('/watch?v=fixture' + suffix, context.location.href);
    state.listeners.get('yt-navigate-finish')();
    await settle();
    assert.ok(claimed.valid());
    assert.equal(state.offer?.status, 'handling');
  }
  state.adShowing = false;
  pending.resolve({daily: 'used', success: true});
  await click;
  assert.equal(state.handled.length, 1);
});

test('missing or ambiguous video IDs cannot inherit a request', async () => {
  for (const search of ['?list=demo', '?v=fixture&v=next', '?v=fixture&%76=next', '?v=']) {
    const pending = Promise.withResolvers();
    const {controller, context, state} = await createDailyPlayer();
    await controller.start();
    state.policy = message => message.what === 'useYoutubeDailySkip' ? pending.promise : dailyReady;
    const click = state.offer.use();
    context.location.search = search;
    assert.equal(controller.takeDailyRequest(), undefined);
    pending.resolve({daily:'ready'});
    await click;
  }
});

test('a video change before the worker replies cannot authorize the new video or its review', async () => {
  const pending = Promise.withResolvers();
  const {controller, state, context} = await createDailyPlayer();
  await controller.start();
  state.policy = message => message.what === 'useYoutubeDailySkip' ? pending.promise : dailyReady;
  const click = state.offer.use();
  context.location.search = '?v=next';
  context.location.href = 'https:' + '//www.youtube.com/watch?v=next';
  assert.equal(controller.takeDailyRequest(), undefined);
  controller.tick();
  await settle();
  pending.resolve({daily: 'used', success: true});
  await click;
  assert.equal(state.handled.length, 0);
  assert.equal(state.offer?.status, 'ready');
});

test('an ad ending or changing while the worker starts leaves the next stream alone', async () => {
  for (const change of ['end', 'replace', 'pause']) {
    const pending = Promise.withResolvers();
    const {controller, state, context, video, player} = await createDailyPlayer();
    await controller.start();
    state.policy = message => message.what === 'useYoutubeDailySkip' ? pending.promise : dailyReady;
    const click = state.offer.use();
    if (change === 'end') state.adShowing = false;
    if (change === 'replace') video.currentSrc = 'next';
    if (change === 'pause') video.paused = true;
    context.TalonYoutubeEntitlementObserverController = controller;
    vm.runInNewContext(await readSource('js/scripting/youtube-skip-controls.js'), context);
    const query = player.querySelectorAll;
    player.querySelectorAll = selector => selector === 'video' ? [video] : query(selector);
    video.matches = selector => selector === '.html5-main-video';
    const executed = await vm.runInNewContext('(' + runManualYoutubeSkip.toString() + ')()', context);
    assert.equal(executed, false);
    assert.equal(controller.takeDailyRequest(), undefined);
    assert.equal(video.playbackRate, undefined);
    assert.equal(video.muted, undefined);
    pending.resolve({daily: 'ready'});
    await click;
    assert.equal(state.handled.length, 0);
  }
});

test('daily media history follows a video moved out of a still-connected player', async () => {
  const {controller, state, document, player, video} = await createDailyPlayer();
  await controller.start();
  const old = state.offer;
  const next = {...player};
  player.hidden = true;
  document.getElementById = () => next;
  video.closest = () => next;
  video.currentSrc = 'main';
  controller.tick();
  assert.equal(state.offer, undefined);
  await old.use();
  assert.equal(state.requests.some(x => x.what === 'useYoutubeDailySkip'), false);
  controller.stop();
});

function controlledAd(player) {
  const node = textContent => ({isConnected:true, textContent, closest:sel => sel.includes('#movie_player') ? player : null,
    matches:() => false, getClientRects:() => [{width:32,height:16}]});
  const badge = node('Ad 1 of 1'), clock = node('0:01'), button = node('Skip');
  const ad = {badges:[badge], clocks:[clock], buttons:[], badge, clock, button};
  const query = player.querySelectorAll;
  player.querySelectorAll = sel => sel.includes('.ytp-ad-badge') ? ad.badges :
    sel.includes('duration-remaining') ? ad.clocks : sel.includes('ytp-skip-ad-button') ? ad.buttons : query(sel);
  return ad;
}

test('the free banner survives a delayed ad label, brief buffering and a missing marker', async () => {
  for (const daily of ['ready','used']) {
    const {controller, context, state, video, player} = await createDailyPlayer({...dailyReady, daily});
    let now = 1000;
    context.Date = {now:() => now};
    state.adShowing = false;
    Object.assign(video, {duration:15, currentTime:0.1});
    await controller.start();
    const ad = controlledAd(player);
    ad.clocks = ad.badges = [];
    state.adShowing = true;
    for (const step of ['unlabeled','marked','buffering','gap','return']) {
      now += 300;
      if (step === 'marked') {
        video.currentTime = 0.4;
        ad.badge.textContent = 'Ad 1 of 2';
        ad.badges = [ad.badge];
      }
      video.readyState = step === 'buffering' ? 1 : 4;
      state.adShowing = step !== 'gap';
      if (!state.adShowing) ad.badges = [];
      controller.tick();
      assert.equal(state.banner?.status, daily, step);
      assert.equal(typeof state.banner.use, daily === 'ready' ? 'function' : 'undefined');
    }
    state.adShowing = false;
    now += 1000;
    controller.tick();
    assert.equal(state.banner, undefined);
    assert.equal(state.requests.length, 1);
    controller.stop();
  }
});

test('one early click waits for a native Skip without reserving or accelerating the movie', async () => {
  const {controller, context, state, video, player} = await createDailyPlayer();
  state.adShowing = false;
  Object.assign(video, {duration:300, currentTime:32});
  await controller.start();
  const ad = controlledAd(player);
  ad.clocks = ad.badges = [];
  state.adShowing = true;
  controller.tick();
  const result = Promise.withResolvers();
  state.policy = msg => msg.what === 'useYoutubeDailySkip' ? result.promise : dailyReady;
  const card = state.banner;
  assert.equal(card.status, 'ready');
  await card.use();
  await card.use();
  context.location.search = '?v=fixture&t=40';
  state.listeners.get('yt-navigate-finish')();
  assert.equal(state.banner.status, 'handling');
  assert.equal(controller.takeDailyRequest(), undefined);
  assert.equal(state.requests.length, 1);
  ad.button.matches = selector => selector.includes('.ytp-skip-ad-button');
  ad.buttons = [ad.button];
  controller.tick();
  controller.tick();
  assert.equal(state.banner.status, 'handling');
  assert.equal(state.requests.filter(r => r.what === 'useYoutubeDailySkip').length, 1);
  const item = controller.takeDailyRequest();
  assert.equal(item?.controlsOnly, true);
  assert.equal(item.video, video);
  assert.equal(controller.takeDailyRequest(), undefined);
  result.resolve({daily:'ready'});
  await settle();
  assert.equal(state.banner.status, 'ready');
  assert.deepEqual(state.handled, []);
  controller.stop();
});

test('a click just after resume rechecks the player before the next banner poll', async () => {
  for (const kind of ['paused pair','no source','no element']) {
    const {controller, state, video, videos} = await createDailyPlayer();
    await controller.start();
    if (kind === 'paused pair') {
      video.paused = true;
      videos.push({...video, currentSrc:'spare'});
    }
    if (kind === 'no source') video.currentSrc = '';
    if (kind === 'no element') videos.length = 0;
    controller.tick();
    const button = state.banner;
    assert.equal(button.status, 'ready');
    assert.ok(button.waiting);
    videos.length = 0;
    videos.push(video);
    video.paused = false;
    video.currentSrc = 'ad';
    const result = button.use();
    assert.equal(controller.takeDailyRequest()?.video, video, kind);
    assert.equal(state.requests.length, 2);
    await result;
    controller.stop();
  }
});

test('a queued click can follow a confirmed initial pre-roll loading over the intro', async () => {
  const {controller, state, player, video} = await createDailyPlayer();
  state.adShowing = false;
  Object.assign(video, {duration:300, currentTime:1.5, currentSrc:'intro'});
  await controller.start();
  const ad = controlledAd(player);
  ad.clocks = ad.badges = [];
  state.adShowing = true;
  controller.tick();
  await state.banner.use();
  assert.equal(state.requests.length, 1);
  Object.assign(video, {currentSrc:'ad', currentTime:0.2, duration:15});
  ad.badge.textContent = 'Ad 1 of 2';
  ad.badges = [ad.badge];
  ad.clock.textContent = '0:15';
  ad.clocks = [ad.clock];
  controller.tick();
  const item = controller.takeDailyRequest();
  assert.equal(item?.src, 'ad');
  assert.equal(item?.controlsOnly, false);
  assert.equal(state.requests.length, 2);
  controller.stop();
});

test('an early click waits for progress on a clockless pair and rejects a conflicting or missing label', async () => {
  for (const kind of ['pair','single','mismatch','unmarked','frozen']) {
    const {controller, state, player, video} = await createDailyPlayer();
    state.adShowing = false;
    Object.assign(video, {duration:300, currentTime:1.5, currentSrc:'intro'});
    await controller.start();
    const ad = controlledAd(player);
    ad.clocks = ad.badges = [];
    state.adShowing = true;
    controller.tick();
    await state.banner.use();
    Object.assign(video, {currentSrc:'opening', currentTime:0.2, duration:12});
    ad.badge.textContent = kind === 'single' ? 'Ad 1 of 1' : 'Ad 1 of 2';
    if (kind !== 'unmarked') ad.badges = [ad.badge];
    if (kind === 'mismatch') {
      ad.clock.textContent = '0:25';
      ad.clocks = [ad.clock];
    }
    controller.tick();
    assert.equal(controller.takeDailyRequest(), undefined);
    assert.equal(state.requests.length, 1);
    ad.clocks = [];
    for (const t of [0.6, 1.1]) {
      if (kind !== 'frozen') video.currentTime = t;
      controller.tick();
    }
    assert.equal(state.requests.length, kind === 'pair' ? 2 : 1, kind);
    assert.equal(controller.takeDailyRequest()?.src, kind === 'pair' ? 'opening' : undefined, kind);
    controller.stop();
  }
});

test('a click during a brief marker gap needs a new native Skip before it can act', async () => {
  const {controller, state, player} = await createDailyPlayer();
  const ad = controlledAd(player);
  ad.clocks = ad.badges = [];
  await controller.start();
  state.adShowing = false;
  controller.tick();
  assert.equal(state.banner.status, 'ready');
  await state.banner.use();
  state.adShowing = true;
  controller.tick();
  assert.equal(state.requests.length, 1);
  assert.equal(controller.takeDailyRequest(), undefined);
  ad.button.matches = selector => selector.includes('.ytp-skip-ad-button');
  ad.buttons = [ad.button];
  controller.tick();
  assert.equal(controller.takeDailyRequest()?.controlsOnly, true);
  controller.stop();
});

test('an unconfirmed click expires or cancels without charging, reviewing or targeting another video', async () => {
  for (const kind of ['timeout','source','player','element','hidden','blur','route','policy','other tab','end','stop']) {
    const {controller, context, document, state, video, videos, player} = await createDailyPlayer();
    let now = 3000;
    context.Date = {now:() => now};
    Object.assign(video, {duration:30, currentTime:0.1, readyState:1});
    await controller.start();
    assert.equal(state.banner?.status, 'ready', kind);
    await state.banner.use();
    assert.equal(state.banner.status, 'handling', kind);
    assert.equal(controller.takeDailyRequest(), undefined);
    if (kind === 'timeout') now += 8100;
    if (kind === 'source') video.currentSrc = 'other';
    if (kind === 'player') document.getElementById = () => ({...player});
    if (kind === 'element') videos[0] = {...video, readyState:4};
    if (kind === 'hidden') {
      document.visibilityState = 'hidden';
      state.listeners.get('visibilitychange')();
      document.visibilityState = 'visible';
    }
    if (kind === 'blur') state.listeners.get('blur')();
    if (kind === 'route') context.location.search = '?v=other';
    if (kind === 'policy') {
      state.policy = entitledPolicy;
      await controller.refresh();
    }
    if (kind === 'other tab') {
      state.policy = {...dailyReady, daily:'pending'};
      state.storageListener({youtubeDailySkipV1:{}}, 'local');
      await settle();
      assert.equal(state.banner, undefined);
    }
    if (kind === 'end') {
      state.adShowing = false;
      now += 1200;
      controller.tick();
      state.adShowing = true;
    }
    if (kind === 'stop') controller.stop();
    video.readyState = 4;
    controller.tick();
    await settle();
    assert.equal(controller.takeDailyRequest(), undefined, kind);
    assert.equal(state.requests.some(r => r.what === 'useYoutubeDailySkip'), false, kind);
    assert.deepEqual(state.handled, []);
    if (kind === 'timeout') assert.equal(state.banner.status, 'ready');
    controller.stop();
  }
});

test('later watch videos keep expired feedback when the ad label arrives without a clock', async () => {
  for (const daily of ['ready','used']) {
    const {controller, context, state, player, video} = await createDailyPlayer({...dailyReady, daily});
    const ad = controlledAd(player);
    await controller.start();
    assert.equal(state.offer.status, daily);
    state.adShowing = false;
    ad.badges = ad.clocks = [];
    for (const name of ['other', 'next', 'late']) {
      context.location.search = '?v=' + name;
      Object.assign(video, {currentSrc:name, currentTime:1.7, duration:90});
      await controller.refresh();
    }
    state.adShowing = true;
    ad.badge.textContent = 'Ad';
    ad.badges = [ad.badge];
    controller.tick();
    const card = state.banner;
    assert.equal(card?.status, daily);
    assert.equal(card.player, player);
    assert.equal(typeof card.use, daily === 'ready' ? 'function' : 'undefined');
    if (daily === 'ready') assert.ok(card.waiting);
    ad.buttons = [ad.button];
    controller.tick();
    assert.equal(state.banner.status, card.status);
    assert.equal(controller.takeDailyRequest(), undefined);
    assert.ok(!state.requests.some(x => x.what === 'useYoutubeDailySkip'));
    card.dismiss();
    controller.tick();
    assert.equal(state.feedbackCalls.at(-1).active, false);
    context.location.search = '?v=another';
    await controller.refresh();
    assert.equal(state.feedbackCalls.at(-1).active, true);
    state.adShowing = false;
    ad.badges = ad.buttons = [];
    video.currentSrc = 'ordinary playback';
    controller.tick();
    assert.equal(state.feedbackCalls.at(-1).active, false);
    controller.stop();
  }
});

test('a second ad keeps the same banner without granting playback on a stale marker', async () => {
  for (const daily of ['ready','used']) {
    const {controller, context, state, player, video} = await createDailyPlayer({...dailyReady, daily});
    if (daily === 'used') delete context.TalonYoutubePlayback;
    const ad = controlledAd(player);
    ad.badge.textContent = 'Ad 1 of 2';
    await controller.start();
    const first = state.offer;
    video.currentSrc = 'second';
    ad.badges = [{...ad.badge, textContent:'Ad 2 of 2'}];
    ad.clocks = [];
    ad.buttons = [ad.button];
    controller.tick();
    assert.equal(state.banner?.status, daily);
    assert.equal(typeof state.banner.use, daily === 'ready' ? 'function' : 'undefined');
    if (daily === 'ready') {
      assert.ok(state.waiting);
      assert.equal(first.status, state.banner.status);
      assert.ok(!state.requests.some(x => x.what === 'useYoutubeDailySkip'));
      ad.clock.textContent = '0:29';
      ad.clocks = [ad.clock];
      controller.tick();
      assert.equal(state.offer?.status, 'ready');
      assert.equal(state.waiting, undefined);
    }
    controller.stop();
  }
});

test('a redrawn badge with unchanged wording and a stale timer does not authorize content', async () => {
  const {controller, state, video, player} = await createDailyPlayer();
  const ad = controlledAd(player);
  await controller.start();
  video.currentSrc = 'main';
  ad.badges = [{...ad.badge}];
  controller.tick();
  controller.tick();
  assert.equal(state.offer, undefined);
  ad.badges[0].textContent = 'Ad 2 of 2';
  ad.clock.textContent = '0:30';
  controller.tick();
  assert.equal(state.offer?.status, 'ready');
  controller.stop();
});

test('an early ad indicator waits for the first ad without losing the daily offer', async () => {
  for (const labeled of [true, false]) {
    const {controller, state, video, player} = await createDailyPlayer();
    const ad = controlledAd(player);
    ad.badges = ad.clocks = [];
    state.adShowing = false;
    Object.assign(video, {currentSrc:'movie', currentTime:90});
    await controller.start();
    video.currentTime += 0.5;
    controller.tick();
    state.adShowing = true;
    if (labeled) {
      ad.badges = [ad.badge];
      ad.clocks = [ad.clock];
    }
    controller.tick();
    video.currentTime += 1;
    controller.tick();
    assert.equal(state.offer, undefined);
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    Object.assign(video, {currentSrc:'first ad', currentTime:0});
    ad.badges = [ad.badge];
    ad.clocks = [ad.clock];
    controller.tick();
    assert.equal(state.offer?.status, 'ready');
    assert.deepEqual(state.handled, []);
    controller.stop();
  }
});

test('a conflicting clock at startup leaves the free skip unclaimed until the actual ad', async () => {
  for (const sampled of [false, true]) {
    const {controller, state, video, player} = await createDailyPlayer();
    Object.assign(video, {currentTime:0.2, currentSrc:'movie', duration:300});
    state.adShowing = false;
    await controller.start();
    if (!sampled) video.currentSrc = 'unobserved-movie';
    const ad = controlledAd(player);
    ad.clock.textContent = '0:08';
    state.adShowing = true;
    for (const time of [0.23, 0.75, 1.4]) {
      video.currentTime = time;
      controller.tick();
      assert.equal(state.offer, undefined);
      assert.equal(state.waiting?.status, 'ready');
      assert.equal(controller.takeDailyRequest(), undefined);
    }
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    Object.assign(video, {currentSrc:'real-ad', currentTime:0.1, duration:8});
    controller.tick();
    assert.equal(state.offer?.status, 'ready');
    controller.stop();
  }
});

test('a missing or late opening clock cannot spend a daily skip on the movie', async () => {
  for (const kind of ['class', 'badge', 'late clock', 'sampled short']) {
    const {controller, state, video, player} = await createDailyPlayer();
    Object.assign(video, {currentTime:0.2, currentSrc:'movie', duration:kind === 'sampled short' ? 45 : 300});
    state.adShowing = false;
    await controller.start();
    if (kind !== 'sampled short') video.currentSrc = 'unobserved-movie';
    const ad = controlledAd(player);
    ad.clock.textContent = '0:08';
    ad.clocks = [];
    if (kind === 'class') ad.badges = [];
    state.adShowing = true;
    for (const time of [0.23, 0.75, 1.4]) {
      if (kind === 'late clock' && time === 0.75) ad.clocks = [ad.clock];
      video.currentTime = time;
      controller.tick();
      assert.equal(state.offer, undefined, kind);
      assert.equal(state.waiting?.status, 'ready');
      assert.equal(controller.takeDailyRequest(), undefined);
    }
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    Object.assign(video, {currentSrc:'real-ad',currentTime:0.1,duration:8});
    controller.tick();
    assert.equal(state.offer?.status, 'ready');
    controller.stop();
  }
});

test('a late first-of-two label offers the daily action before either countdown or native Skip', async () => {
  for (const click of [true, false]) {
    const {controller, state, player, video} = await createDailyPlayer();
    state.adShowing = false;
    Object.assign(video, {currentTime:0.1, currentSrc:'first', duration:8});
    await controller.start();
    const ad = controlledAd(player);
    ad.clocks = [];
    ad.badge.textContent = 'Ad 1 of 2';
    video.currentTime = 0.25;
    state.adShowing = true;
    controller.tick();
    assert.equal(state.offer?.status, 'ready');
    assert.equal(state.waiting, undefined);
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    if (click) {
      const run = state.offer.use();
      const request = controller.takeDailyRequest();
      assert.equal(request.controlsOnly, true);
      assert.equal(request.confirmOpening(), false);
      video.currentTime = 0.65;
      controller.tick();
      assert.equal(request.confirmOpening(), true);
      video.currentSrc = 'other';
      assert.equal(request.confirmOpening(), false);
      await run;
    } else {
      video.currentTime = 0.65;
      controller.tick();
      assert.equal(state.offer?.status, 'ready');
      Object.assign(video, {currentSrc:'second', currentTime:0.2, duration:15});
      ad.badge.textContent = 'Ad 2 of 2';
      controller.tick();
      assert.equal(state.offer?.status, 'ready');
      assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    }
    controller.stop();
  }
});

test('a quick click can wait through the first timer appearing, but never a missing marker', async () => {
  for (const kind of ['timer', 'blink', 'conflict']) {
    const {controller, state, player, video} = await createDailyPlayer();
    state.adShowing = false;
    Object.assign(video, {currentTime:0.1, currentSrc:'first', duration:8});
    await controller.start();
    const ad = controlledAd(player);
    ad.clocks = [];
    ad.badge.textContent = 'Ad 1 of 2';
    state.adShowing = true;
    video.currentTime = 0.25;
    controller.tick();
    const run = state.offer.use();
    const request = controller.takeDailyRequest();
    video.currentTime = 0.35;
    if (kind === 'blink') {
      state.adShowing = false;
      ad.badges = [];
    } else {
      ad.clock.textContent = kind === 'timer' ? '0:08' : '0:30';
      ad.clocks = [ad.clock];
    }
    assert.equal(request.hasVideoAd(player), kind === 'timer', kind);
    assert.equal(request.confirmOpening(), false);
    state.adShowing = true;
    ad.badges = [ad.badge];
    if (kind === 'timer') ad.clock.textContent = '0:07';
    else ad.clocks = [];
    for (const t of [1.25, 1.55]) {
      video.currentTime = t;
      request.hasVideoAd(player);
      assert.equal(request.confirmOpening(), kind === 'timer', kind);
    }
    await run;
    controller.stop();
  }
});

test('a genuine native Skip can be used on an unnumbered opening without a clock', async () => {
  for (const kind of ['native', 'hidden', 'disabled', 'generic', 'unmarked']) {
    const {controller, state, player, video} = await createDailyPlayer();
    state.adShowing = false;
    Object.assign(video, {currentTime:0.1, currentSrc:'opening', duration:300});
    await controller.start();
    const ad = controlledAd(player);
    state.adShowing = kind !== 'unmarked';
    ad.clocks = ad.badges = [];
    ad.button.matches = sel => kind !== 'generic' && sel.includes('.ytp-skip-ad-button');
    ad.button.hidden = kind === 'hidden';
    ad.button.disabled = kind === 'disabled';
    ad.buttons = [ad.button];
    controller.tick();
    assert.equal(state.offer?.status, kind === 'native' ? 'ready' : undefined, kind);
    if (state.offer) {
      const run = state.offer.use();
      const request = controller.takeDailyRequest();
      assert.equal(request.controlsOnly, true);
      assert.equal(request.confirmOpening, undefined);
      await run;
    }
    controller.stop();
  }
});

test('a matching clock alone cannot offer the daily action over the opening movie', async () => {
  for (const [duration, start, handoff] of [[30, 0.1, true], [32, 1.6, true], [30, 0.1, false]]) {
    const {controller, state, video, player} = await createDailyPlayer();
    state.adShowing = false;
    Object.assign(video, {currentTime:start, currentSrc:'opening', duration});
    await controller.start();
    const ad = controlledAd(player);
    ad.clock.textContent = '0:30';
    state.adShowing = true;
    for (const elapsed of [0.05, 0.5, 0.9]) {
      video.currentTime = start + elapsed;
      controller.tick();
      assert.equal(state.offer, undefined);
      assert.equal(controller.takeDailyRequest(), undefined);
    }
    if (handoff) Object.assign(video, {currentSrc:'actual-ad', currentTime:0.1, duration:30});
    else {
      video.currentTime = start + 1.1;
      ad.clock.textContent = '0:29';
    }
    controller.tick();
    assert.equal(state.offer?.status, 'ready');
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    controller.stop();
  }
});

test('a delayed long first ad offers the daily action only after matching progress', async () => {
  for (const [duration, first, next, confirmed] of [
    [121, '2:01', '2:00', true], [180, '3:00', '2:59', true],
    [180, '3:00', '3:00', false], [300, '0:08', '0:07', false],
    [180, '2:59', '2:57', false],
  ]) {
    const {controller, state, video, player} = await createDailyPlayer();
    state.adShowing = false;
    Object.assign(video, {currentTime:0.1, currentSrc:'opening', duration});
    await controller.start();
    const ad = controlledAd(player);
    ad.clock.textContent = first;
    state.adShowing = true;
    video.currentTime = 0.3;
    controller.tick();
    assert.equal(state.offer, undefined);
    video.currentTime = 1.35;
    ad.clock.textContent = next;
    controller.tick();
    assert.equal(state.offer?.status, confirmed ? 'ready' : undefined, first + ' to ' + next);
    assert.equal(controller.takeDailyRequest(), undefined);
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    controller.stop();
  }
});

test('a longer countdown cannot offer a daily skip on a short opening movie', async () => {
  const {controller, state, video, player} = await createDailyPlayer();
  Object.assign(video, {currentTime:0.1, currentSrc:'movie', duration:20});
  state.adShowing = false;
  await controller.start();
  const ad = controlledAd(player);
  ad.clock.textContent = '0:30';
  state.adShowing = true;
  video.currentTime = 0.16;
  controller.tick();
  assert.equal(state.offer, undefined);
  assert.equal(controller.takeDailyRequest(), undefined);
  Object.assign(video, {currentSrc:'ad', currentTime:0.1, duration:30});
  controller.tick();
  assert.equal(state.offer?.status, 'ready');
  assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
  controller.stop();
});

test('the daily action waits for the ad when the opening countdown is frozen', async () => {
  for (const clock of ['0:08', '0:45']) {
    const {controller, state, video, player} = await createDailyPlayer();
    const ad = controlledAd(player);
    ad.badges = ad.clocks = [];
    state.adShowing = false;
    Object.assign(video, {currentSrc:'movie', currentTime:1.6, duration:90});
    await controller.start();
    state.adShowing = true;
    ad.badges = [ad.badge];
    ad.clocks = [ad.clock];
    ad.clock.textContent = clock;
    for (const time of [1.6, 2.1, 3.2]) {
      video.currentTime = time;
      controller.tick();
      assert.equal(state.offer?.status, undefined, clock);
    }
    Object.assign(video, {currentSrc:'actual-ad', currentTime:0.1, duration:8});
    ad.clock.textContent = '0:08';
    controller.tick();
    assert.equal(state.offer?.status, 'ready');
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    controller.stop();
  }
});

test('late first ad evidence restores the daily action only on the confirmed clip', async () => {
  for (const kind of ['midroll','startup','long movie','no badge','no clock','bad clock','rewind']) {
    const {controller, state, video, player} = await createDailyPlayer();
    const ad = controlledAd(player);
    ad.badges = ad.clocks = [];
    state.adShowing = false;
    Object.assign(video, kind === 'startup' ? {currentSrc:'ad', currentTime:1.6, duration:90} :
      {currentSrc:'movie', currentTime:90, duration:300});
    await controller.start();
    if (kind !== 'long movie' && kind !== 'startup') {
      Object.assign(video, {currentTime:1.6, duration:8, currentSrc:kind === 'rewind' ? 'movie' : 'ad'});
      controller.tick();
    }
    state.adShowing = true;
    ad.clock.textContent = kind === 'startup' ? '0:45' : kind === 'bad clock' ? '0:40' : '0:07';
    if (kind !== 'no badge') ad.badges = [ad.badge];
    if (kind !== 'no clock') ad.clocks = [ad.clock];
    controller.tick();
    video.currentTime += 0.5;
    if (kind === 'startup') ad.clock.textContent = '0:44';
    controller.tick();
    const eligible = kind === 'midroll' || kind === 'startup';
    assert.equal(state.offer?.status, eligible ? 'ready' : undefined, kind);
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    controller.stop();
  }
});

test('late first ad evidence allows a native control without authorizing a rate change', async () => {
  for (const kind of ['no clock','badge alone','hidden','disabled','no signal']) {
    const {controller, state, video, player} = await createDailyPlayer();
    const ad = controlledAd(player);
    ad.badges = ad.clocks = [];
    state.adShowing = false;
    Object.assign(video, {currentSrc:'clip', currentTime:1.6, duration:90});
    await controller.start();
    state.adShowing = kind !== 'badge alone' && kind !== 'no signal';
    if (kind !== 'no signal') ad.badges = [ad.badge];
    if (kind === 'badge alone') ad.clocks = [ad.clock];
    ad.buttons = [ad.button];
    ad.button.hidden = kind === 'hidden';
    ad.button.disabled = kind === 'disabled';
    controller.tick();
    const eligible = kind === 'no clock' || kind === 'badge alone';
    assert.equal(state.offer?.status, eligible ? 'ready' : undefined, kind);
    if (eligible) {
      const click = state.offer.use();
      assert.equal(controller.takeDailyRequest()?.controlsOnly, true);
      await click;
    }
    controller.stop();
  }
});

test('a badge-only unnumbered handoff requires a fresh Skip and a reset countdown', async () => {
  for (const kind of ['reused badge','new badge','old control','no reset','hidden','no badge','no switch']) {
    const {controller, state, video, player} = await createDailyPlayer();
    const ad = controlledAd(player);
    ad.badge.textContent = 'Ad';
    if (kind === 'old control') ad.buttons = [ad.button];
    await controller.start();
    state.adShowing = false;
    if (kind !== 'no switch') video.currentSrc = 'second';
    if (kind === 'new badge') ad.badges = [{...ad.badge}];
    if (kind === 'no badge') ad.badges = [];
    if (kind !== 'no reset') ad.clock.textContent = '0:45';
    controller.tick();
    assert.equal(state.offer, undefined, kind);
    ad.buttons = [ad.button];
    if (kind === 'hidden') ad.button.hidden = true;
    controller.tick();
    const expect = ['reused badge','new badge'].includes(kind);
    assert.equal(state.offer?.status, expect ? 'ready' : undefined, kind);
    if (expect) {
      controller.tick();
      assert.equal(state.offer?.status, 'ready');
    }
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    controller.stop();
  }
});

test('a different caption or accessible countdown cannot authorize a skip over content', async () => {
  for (const kind of ['caption','aria','time','control','rewind']) {
    const {controller, state, player, video} = await createDailyPlayer();
    const ad = controlledAd(player);
    ad.badge.textContent = 'Ad 1 of 2';
    ad.clock.textContent = '0:02';
    await controller.start();
    const first = state.offer;
    video.currentSrc = 'main';
    if (kind === 'caption') ad.badge.textContent = 'Sponsored 1 of 2';
    if (kind === 'aria') ad.badge.getAttribute = key => key === 'aria-label' ? 'Ad, 1 second remaining' : null;
    if (kind === 'time') ad.badge.textContent += ' (0:01)';
    if (kind === 'control') ad.buttons = [ad.button];
    ad.clock.textContent = kind === 'rewind' ? '0:30' : '0:01';
    controller.tick();
    controller.tick();
    assert.equal(state.offer, undefined, kind);
    await first.use();
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'), kind);
    controller.stop();
  }
});

test('a continuous marker can hand off to a separate position label or a fresh native control', async () => {
  for (const kind of ['ytp-ad-text','ytp-ad-pod-position','ytp-ad-simple-ad-badge','native','stale','hidden','foreign']) {
    const {controller, state, player, video} = await createDailyPlayer();
    const ad = controlledAd(player);
    ad.badge.textContent = 'Ad';
    const number = {...ad.badge, textContent:'Ad 1 of 2'};
    const query = player.querySelectorAll;
    const cls = kind.startsWith('ytp-') ? kind : 'ytp-ad-pod-position';
    player.querySelectorAll = selector => selector.includes('.' + cls)
      ? [...ad.badges, number] : query(selector);
    if (kind === 'stale') ad.buttons = [ad.button];
    await controller.start();
    video.currentSrc = 'second';
    if (kind !== 'native' && kind !== 'stale') number.textContent = 'Ad 2 of 2';
    if (kind === 'hidden') number.hidden = true;
    if (kind === 'foreign') number.closest = () => ({});
    ad.clock.textContent = '0:45';
    controller.tick();
    if (kind === 'native') {
      assert.equal(state.offer, undefined);
      ad.buttons = [ad.button];
      controller.tick();
    }
    const expected = kind === 'native' || kind.startsWith('ytp-');
    assert.equal(state.offer?.status, expected ? 'ready' : undefined, kind);
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    controller.stop();
  }
});

test('a new ad can start playing before its marker and native Skip appear', async () => {
  for (const kind of ['late','reused','class only','slow clock','stale button','hidden','no clock','same source','disabled']) {
    const {controller, state, video, player, context} = await createDailyPlayer();
    let now = 0;
    context.Date = {now: () => now};
    const ad = controlledAd(player);
    if (kind === 'stale button' || kind === 'reused') ad.buttons = [ad.button];
    await controller.start();
    state.adShowing = false;
    ad.buttons = ad.badges = ad.clocks = [];
    if (kind === 'reused') ad.button.isConnected = false;
    controller.tick();
    now += 500;
    if (kind !== 'same source') video.currentSrc = 'next';
    controller.tick();
    now += 500;
    state.adShowing = true;
    ad.badges = kind === 'class only' ? [] : [ad.badge];
    ad.buttons = [ad.button];
    ad.button.isConnected = true;
    ad.button.hidden = kind === 'hidden';
    ad.button.disabled = kind === 'disabled';
    ad.clocks = kind === 'no clock' ? [] : [ad.clock];
    ad.clock.textContent = kind === 'slow clock' ? '0:01' : '0:59';
    controller.tick();
    assert.equal(state.offer?.status, ['late','reused','class only'].includes(kind) ? 'ready' : undefined,kind);
    controller.stop();
  }
});

test('late native Skip buttons need a real control and a new countdown', async () => {
  for (const kind of ['skip-button:', '.ytp-ad-skip-button-slot', 'wrapper', 'link']) {
    const {controller, state, video, player} = await createDailyPlayer();
    const ad = controlledAd(player);
    const query = player.querySelectorAll;
    player.querySelectorAll = selector => selector.includes('ytp-skip-ad-button') &&
      !selector.includes(kind.includes('button') ? kind : 'skip-button:') ? [] : query(selector);
    ad.button.matches = selector => selector.includes('skip-button:') ||
      (selector.includes('[role="button"]') && kind !== 'wrapper');
    ad.button.querySelector = () => kind === 'link' ? {} : null;
    await controller.start();
    state.adShowing = false;
    ad.badges = [];
    video.currentSrc = 'next';
    controller.tick();
    state.adShowing = true;
    ad.buttons = [ad.button];
    ad.clock.textContent = '0:30';
    controller.tick();
    assert.equal(state.offer?.status, kind.includes('button') ? 'ready' : undefined,kind);
    controller.stop();
  }
});

test('a rebuilt watch player and video need fresh evidence for another daily offer', async () => {
  for (const retained of [false, true]) {
    const {controller, state, document, player, video} = await createDailyPlayer();
    controlledAd(player);
    await controller.start();
    const old = state.offer;
    video.currentSrc = 'main';
    controller.tick();
    const rebuilt = {...player};
    const next = {...video, closest:() => rebuilt};
    rebuilt.querySelectorAll = selector => selector === 'video.html5-main-video' ? [next] : [];
    const ad = controlledAd(rebuilt);
    player.isConnected = retained;
    player.hidden = retained;
    document.getElementById = () => rebuilt;
    controller.tick();
    controller.tick();
    assert.equal(state.offer, undefined);
    await old.use();
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    next.currentSrc = 'another-ad';
    ad.badge.textContent = 'Ad 2 of 2';
    ad.clock.textContent = '0:30';
    controller.tick();
    assert.equal(state.offer?.status, 'ready');
    controller.stop();
  }
});

test('a detached watch player cannot reoffer a daily skip over the selected video', async () => {
  for (const delayed of [false, true]) {
    const {controller, state, document, player, video} = await createDailyPlayer();
    await controller.start();
    const old = state.offer;
    video.currentSrc = 'main';
    if (delayed) controller.tick();
    const rebuilt = {...player};
    player.isConnected = false;
    video.closest = () => rebuilt;
    document.getElementById = () => rebuilt;
    controller.tick();
    assert.equal(state.offer, undefined);
    await old.use();
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'));
    controller.stop();
  }
});

test('a short marker gap does not reclassify the stream already playing during the gap', async () => {
  for (const switched of [false, true]) {
    const {controller, state, context, video} = await createDailyPlayer();
    let now = 1000;
    context.Date = {now: () => now};
    await controller.start();
    state.adShowing = false;
    if (switched) video.currentSrc = 'main';
    controller.tick();
    now += 880;
    state.adShowing = true;
    controller.tick();
    assert.equal(state.offer, undefined);
    now += 3000;
    controller.tick();
    assert.equal(state.offer, undefined, 'waiting cannot turn a carried marker into a new ad');
    state.adShowing = false;
    controller.tick();
    video.currentSrc = 'next ad';
    state.adShowing = true;
    controller.tick();
    assert.equal(state.offer?.status, 'ready');
    controller.stop();
  }
});

test('a shorter ad on a new watch page needs its own badge, moving clock and native Skip', async () => {
  for (const kind of ['direct','late','same page','old badge','old button','frozen','unrelated','no button']) {
    const {controller, context, state, video, player} = await createDailyPlayer();
    const ad = controlledAd(player);
    ad.clock.textContent = '1:58';
    ad.buttons = [ad.button];
    Object.assign(video, {duration:120, currentTime:2});
    await controller.start();
    const old = state.offer;
    if (kind !== 'same page') context.location.search = '?v=other';
    Object.assign(video, {currentSrc:'other', duration:kind === 'unrelated' ? 300 : 30, currentTime:0.2});
    if (kind !== 'old badge') ad.badges = [{...ad.badge}];
    if (kind !== 'old button') ad.buttons = [];
    ad.clock.textContent = '0:30';
    controller.tick();
    await settle();
    assert.equal(state.offer, undefined, kind);
    if (!['no button','old button','late'].includes(kind)) ad.buttons = [{...ad.button}];
    video.currentTime = 1.2;
    if (kind !== 'frozen') ad.clock.textContent = '0:29';
    controller.tick();
    if (kind === 'late') {
      assert.equal(state.offer, undefined);
      ad.buttons = [{...ad.button}];
      controller.tick();
    }
    await old.use();
    assert.ok(!state.requests.some(r => r.what === 'useYoutubeDailySkip'), kind);
    const eligible = kind === 'direct' || kind === 'late';
    assert.equal(state.offer?.status, eligible ? 'ready' : undefined, kind);
    if (eligible) {
      let claimed;
      state.policy = () => {
        claimed = controller.takeDailyRequest();
        return {daily:'ready', success:false};
      };
      await state.offer.use();
      assert.equal(claimed?.controlsOnly, true);
      assert.equal(state.requests.filter(r => r.what === 'useYoutubeDailySkip').length, 1);
    }
    controller.stop();
  }
});

test('a daily click cannot target new media covered by an old ad marker', async () => {
  for (const kind of ['between ticks','same watch','new watch','replaced video','refresh']) {
    const {controller, context, state, video, videos} = await createDailyPlayer();
    await controller.start();
    const oldOffer = state.offer;
    if (kind === 'new watch') context.location.search = '?v=another';
    if (kind === 'replaced video') videos[0] = {...video, currentSrc:'content'};
    else video.currentSrc = 'content';
    if (kind === 'refresh') await controller.refresh();
    if (kind !== 'between ticks') { controller.tick(); await settle(); }
    await oldOffer.use();
    controller.tick();
    assert.equal(state.requests.some(r => r.what === 'useYoutubeDailySkip'), false, kind);
    assert.equal(state.offer, undefined, kind);
    state.adShowing = false;
    controller.tick();
    videos[0].currentSrc = 'fresh preroll';
    state.adShowing = true;
    controller.tick();
    assert.equal(state.offer?.status, 'ready', kind);
    controller.stop();
  }
});

test('a reused badge can identify a second daily ad while stale markers stay ineligible', async () => {
  for (const kind of ['detached','hidden','continuous','class','old badge','no clock','no change']) {
    const {controller, state, player, video} = await createDailyPlayer();
    const badge = {isConnected:true, textContent:'Ad 1 of 2', closest:() => player,
      getClientRects:() => [{width:22,height:12}]};
    const clock = {...badge, textContent:'0:30'};
    let badges = [badge], clocks = [];
    const query = player.querySelectorAll;
    player.querySelectorAll = selector => selector.includes('.ytp-ad-badge') ? badges :
      selector.includes('duration-remaining') ? clocks : query(selector);
    await controller.start();
    assert.equal(state.offer.status, 'ready');
    state.adShowing = kind === 'class';
    if (kind === 'detached') badges = [];
    if (kind === 'hidden') badge.hidden = true;
    controller.tick();
    if (!state.adShowing) assert.equal(state.offer, undefined);
    if (kind !== 'no change') video.currentSrc = 'second';
    if (kind !== 'old badge') badge.textContent = 'Ad 2 of 2';
    if (kind !== 'no clock') clocks = [clock];
    badge.hidden = false;
    badges = [badge];
    controller.tick();
    const fresh = ['detached','hidden','continuous','class'].includes(kind);
    assert.equal(state.offer?.status, fresh ? 'ready' : undefined, kind);
    controller.stop();
  }
});

test('a daily offer accepts only a visible badge owned by the playing watch player', async () => {
  const {controller, state, player, video} = await createDailyPlayer();
  state.adShowing = false;
  const query = player.querySelectorAll;
  const badge = {isConnected:true, closest:() => player, getClientRects:() => [{width:22,height:12}]};
  player.querySelectorAll = selector => selector === '.ytp-ad-badge' ? [badge] : query(selector);
  await controller.start();
  assert.equal(state.offer?.status, 'ready');
  state.adShowing = true;
  controller.tick();
  state.adShowing = false;
  controller.tick();
  assert.equal(state.offer, undefined, 'a lingering badge cannot extend the class over content');
  badge.hidden = true;
  controller.tick();
  assert.equal(state.offer, undefined);
  badge.hidden = false;
  badge.closest = () => ({});
  controller.tick();
  assert.equal(state.offer, undefined);
  badge.closest = () => player;
  video.paused = true;
  controller.tick();
  assert.equal(state.offer, undefined);
});

test('the daily offer follows the playing main video and ignores nested or paused duplicates', async () => {
  const {controller, state, videos, video} = await createDailyPlayer();
  videos.unshift({...video, paused: true});
  await controller.start();
  assert.equal(state.offer?.status, 'ready');
  videos.push({...video, closest: () => ({})});
  controller.tick();
  assert.equal(state.offer?.status, 'ready');
  videos.push({...video});
  controller.tick();
  assert.equal(state.offer, undefined, 'two playing videos are ambiguous');
});

test('a hidden ad preview cannot hide the offer on the actual watch player', async () => {
  const {controller, state, document} = await createDailyPlayer();
  document.querySelector = () => ({hidden: true});
  await controller.start();
  assert.equal(state.offer?.status, 'ready');
});

test('dismissal covers a short gap in a pair and resets for a later break', async () => {
  for (const daily of ['ready', 'used']) {
    const {controller, context, state} = await createDailyPlayer({...dailyReady, daily});
    let now = 1000;
    context.Date = {now: () => now};
    await controller.start();
    state.offer.dismiss();
    for (const gap of [1000, 2200]) {
      state.adShowing = false;
      controller.tick();
      now += gap;
      state.adShowing = true;
      controller.tick();
      assert.equal(state.offer?.status, gap === 1000 ? undefined : daily);
    }
  }
});

test('a dismissal follows the same playing ad through a replacement wrapper only', async () => {
  for (const daily of ['ready','used']) {
    const {controller, state, document, player, video} = await createDailyPlayer({...dailyReady, daily});
    await controller.start();
    state.offer.dismiss();
    const replacement = {...player};
    player.isConnected = false;
    document.getElementById = () => replacement;
    video.closest = () => replacement;
    controller.tick();
    assert.equal(state.offer, undefined);
    assert.equal(controller.takeDailyRequest(), undefined);
    const another = {...replacement};
    document.getElementById = () => another;
    video.closest = () => another;
    video.currentSrc = 'different';
    controller.tick();
    assert.equal(state.offer?.status, daily);
    controller.stop();
  }
});

test('dismissal survives a full player rebuild only for the continuing ad', async () => {
  for (const daily of ['ready', 'used']) {
    for (const kind of ['same', 'loading', 'restart', 'different', 'late']) {
      const {controller, context, state, document, player, video} = await createDailyPlayer({...dailyReady, daily});
      let now = 1000;
      context.Date = {now:() => now};
      video.currentTime = 8;
      await controller.start();
      state.offer.dismiss();
      const replacement = {...player};
      const next = {...video, closest:() => replacement, currentTime:kind === 'restart' ? 0 : 8.1};
      replacement.querySelectorAll = selector => selector === 'video.html5-main-video' ? [next] : [];
      player.isConnected = false;
      document.getElementById = () => replacement;
      now += kind === 'late' ? 2500 : 100;
      if (kind === 'loading') {
        next.currentSrc = '';
        controller.tick();
        assert.equal(state.offer, undefined);
        assert.equal(state.waiting, undefined);
        now += 300;
      }
      next.currentSrc = kind === 'different' ? 'new-clip' : 'ad';
      controller.tick();
      const carried = kind === 'same' || kind === 'loading';
      assert.equal(state.feedbackCalls.at(-1).active, !carried, kind);
      if (carried) assert.equal(state.banner, undefined);
      assert.equal(controller.takeDailyRequest(), undefined);
      state.adShowing = false;
      controller.tick();
      now += 2500;
      state.adShowing = true;
      controller.tick();
      assert.equal(state.feedbackCalls.at(-1).active, true);
      controller.stop();
    }
  }
});

test('a dismissal applies only to the current watch video when navigation events are missing', async () => {
  const {controller, state, context} = await createDailyPlayer();
  await controller.start();
  state.offer.dismiss();
  context.location.search = '?v=fixture&t=30';
  controller.tick();
  await settle();
  assert.equal(state.offer, undefined);
  context.location.search = '?v=next';
  context.location.href = 'https:' + '//www.youtube.com/watch?v=next';
  controller.tick();
  await settle();
  assert.equal(state.offer?.status, 'ready');
});

test('expired YouTube feedback requires background authorization and is limited to visible ads', async () => {
  const { controller, state } = await createController();
  await controller.start();
  assert.equal(controller.getState(), 'expired');
  assert.equal(state.requests[0].what, 'getYoutubeFeedbackPolicy');
  assert.equal(state.skipStops, 0, 'presentation must not stop or start protection');
  assert.equal(state.intervals.at(-1).delay, 500);
  assert.deepEqual(state.feedbackCalls.at(-1), { active: true, mode: 'expired' });
  state.adShowing = false;
  assert.equal(controller.tick(), false);
  assert.deepEqual(state.feedbackCalls.at(-1), { active: false, mode: 'expired' });
});

test('expired observer catches watch route changes even if the navigation event was early or missing', async () => {
  const { controller, context, state } = await createController();
  context.location.pathname = '/';
  await controller.start();
  state.listeners.get('yt-navigate-finish')();
  await settle();
  const before = state.requests.length;
  context.location.pathname = '/watch';
  assert.equal(controller.tick(), false);
  assert.equal(state.feedbackCalls.at(-1).active, false);
  await settle();
  assert.equal(state.requests.length, before + 1);
  controller.tick();
  controller.tick();
  assert.equal(state.requests.length, before + 1, 'watch polling must not request policy on every tick');
  context.location.pathname = '/shorts/fixture';
  controller.tick();
  await settle();
  assert.equal(state.requests.length, before + 2);
});

test('observer never displays expired feedback without initialized allowed policy', async () => {
  for (const policy of [undefined, null, {}, { ready: false }, disabledPolicy, entitledPolicy]) {
    const { controller, state } = await createController(null);
    state.policy = policy;
    await controller.start();
    assert.equal(state.feedbackCalls.some(call => call.active), false, JSON.stringify(policy));
    assert.equal(state.intervals.some(timer => !timer.cleared), false);
  }
  const { controller, state } = await createController(() => { throw new Error('worker unavailable'); });
  await controller.start();
  assert.equal(state.feedbackCalls.some(call => call.active), false);
  assert.equal(controller.getState(), 'unknown');
});

test('policy timeouts hide feedback and cold-start retries have a finite budget', async () => {
  const pending = Promise.withResolvers();
  const { controller, state } = await createController(() => pending.promise);
  const starting = controller.start();
  await settle();
  const deadline = state.timeouts.find(timer => !timer.cleared);
  assert.ok(deadline.delay <= 2500, 'a missing worker response must be bounded');
  deadline.cleared = true;
  deadline.handler();
  await starting;
  pending.resolve(expiredPolicy);
  await settle();
  assert.equal(state.feedbackCalls.some(call => call.active), false);

  state.policy = { ready: false };
  for (let i = 0; i < 12; i += 1) {
    const retry = state.timeouts.find(timer => !timer.cleared);
    if (!retry) break;
    retry.cleared = true;
    retry.handler();
    await settle();
  }
  assert.ok(state.requests.length > 1 && state.requests.length <= 10);
  assert.equal(state.timeouts.some(timer => !timer.cleared), false);
  assert.equal(state.feedbackCalls.some(call => call.active), false);
});

test('entitlement changes remove expired feedback before policy refresh and restore no acceleration', async () => {
  const { controller, state } = await createController();
  await controller.start();
  const expiredInterval = state.intervals.at(-1);
  state.policy = entitledPolicy;
  state.storageListener({ talonEntitlement: { newValue: {} } }, 'local');
  await settle();
  assert.equal(controller.getState(), 'entitled');
  assert.equal(expiredInterval.cleared, true);
  assert.equal(state.feedbackCalls.at(-1).active, false);
  assert.equal(state.skipStops, 0);
});

test('background policy notifications refresh an open document without a storage mutation', async () => {
  const { controller, state } = await createController({ ready: false });
  await controller.start();
  state.policy = expiredPolicy;
  let acknowledged;
  state.runtimeListener({ youtubeFeedbackPolicyChanged: true }, {}, result => { acknowledged = result; });
  assert.equal(acknowledged, true);
  await settle();
  assert.equal(controller.getState(), 'expired');
  assert.equal(state.feedbackCalls.at(-1).active, true);
  state.policy = entitledPolicy;
  state.runtimeListener({ youtubeFeedbackPolicyChanged: true });
  await settle();
  assert.equal(controller.getState(), 'entitled');
  assert.equal(state.feedbackCalls.at(-1).active, false);
});

test('only a missing YouTube observer is restored, on the original top document', async () => {
  const source = await readSource('js/background.js');
  const scripts = [];
  const state = { received: true, frame: {
    url: 'https://www.example.org/watch?v=test', documentLifecycle: 'active', documentId: 'original',
  } };
  const context = {
    startupComplete: true,
    normalizeHttpHostname: url => new URL(url).hostname === 'www.example.org' ? 'www.youtube.com' : 'notyoutube.com',
    browser: {
      tabs: { async sendMessage(id, message, options) {
        assert.equal(id, 7);
        assert.equal(options.frameId, 0);
        assert.equal(message.youtubeFeedbackPolicyChanged, true);
        if (!state.received) throw new Error('No receiver');
        return true;
      } },
      webNavigation: { async getFrame({tabId,frameId}) {
        assert.equal(tabId, 7);
        assert.equal(frameId, 0);
        return state.frame;
      } },
    },
    async executeRuntimeScriptWithTimeout({target, func, files}) {
      assert.equal(target.tabId, 7);
      assert.deepEqual(Array.from(target.documentIds), ['original']);
      if (func) return [{result:func()}];
      scripts.push(Array.from(files));
    },
  };
  vm.runInNewContext(source.slice(source.indexOf('async function refreshYoutubeFeedbackTab('),
    source.indexOf('function stopIsolatedRuntimeControllers()')), context);
  const refresh = () => context.refreshYoutubeFeedbackTab({id:7});
  await refresh();
  state.received = false;
  context.startupComplete = false;
  await refresh();
  context.startupComplete = true;
  const original = state.frame.url;
  state.frame.url = 'https://example.com/';
  await refresh();
  state.frame.url = original;
  state.frame.documentLifecycle = 'cached';
  await refresh();
  state.frame.documentLifecycle = 'active';
  context.TalonYoutubeEntitlementObserverController = {};
  await refresh();
  assert.equal(scripts.length, 0);
  assert.equal(context.TalonYoutubeFeedbackHandoff, undefined);
  delete context.TalonYoutubeEntitlementObserverController;
  await refresh();
  assert.equal(context.TalonYoutubeFeedbackHandoff, true);
  const manifest = JSON.parse(await readSource('manifest.json'));
  const expected = manifest.content_scripts.find(item => item.js.includes('js/scripting/youtube-entitlement-observer.js'));
  assert.deepEqual(scripts, [expected.js]);
});

test('known entitlement boundary refreshes presentation without writing entitlement or reloading', async () => {
  const { controller, state } = await createController({ ...entitledPolicy, refreshAfterMs: 5000 });
  await controller.start();
  const boundary = state.timeouts.find(timer => !timer.cleared && timer.delay === 5000);
  assert.ok(boundary);
  state.policy = expiredPolicy;
  boundary.cleared = true;
  boundary.handler();
  await settle();
  assert.equal(controller.getState(), 'expired');
  assert.equal(state.feedbackCalls.at(-1).active, true);
  assert.equal(state.skipStops, 0);
});

test('Allowed Sites and backoff changes revoke a previously authorized expired overlay', async () => {
  for (const key of ['filteringModeDetails', 'autoBackoffSubsystemsV1']) {
    const { controller, state } = await createController();
    await controller.start();
    state.policy = disabledPolicy;
    state.storageListener({ [key]: { newValue: {} } }, 'local');
    await settle();
    assert.equal(state.feedbackCalls.at(-1).active, false, key);
    assert.equal(controller.getState(), 'disabled', key);
    assert.equal(state.intervals.some(timer => !timer.cleared), false, key);
  }
});

test('stale expired policy replies cannot undo a newer Allowed Sites decision', async () => {
  const pending = Promise.withResolvers();
  const { controller, state } = await createController(() => pending.promise);
  const starting = controller.start();
  await settle();
  state.policy = disabledPolicy;
  state.storageListener({ filteringModeDetails: { newValue: { none: ['youtube.com'] } } }, 'local');
  await settle();
  pending.resolve(expiredPolicy);
  await starting;
  await settle();
  assert.equal(controller.getState(), 'disabled');
  assert.equal(state.feedbackCalls.some(call => call.active), false);
});

test('an invalidated observer retires its timer and cannot restart after another update', async () => {
  const harness = createHarness();
  const {context, state} = harness;
  context.chrome.runtime.id = 'test-extension';
  vm.runInNewContext(await readSource('js/scripting/youtube-entitlement-observer.js'), context);
  const controller = context.__talonYoutubeEntitlementObserverCreateController(context);
  await controller.start();
  assert.equal(controller.isActive(), true);
  assert.equal(state.intervals.some(timer => !timer.cleared), true);
  delete context.chrome.runtime.id;
  assert.equal(controller.tick(), false);
  assert.equal(state.intervals.some(timer => !timer.cleared), false);
  assert.equal(state.feedbackCalls.at(-1).active, false);
  await controller.start();
  assert.equal(controller.isActive(), false);
});

test('observer teardown rejects late policy work and can resume with fresh authorization', async () => {
  const pending = Promise.withResolvers();
  const { controller, state } = await createController(() => pending.promise);
  const starting = controller.start();
  await settle();
  const oldStorageListener = state.storageListener;
  controller.stop();
  pending.resolve(expiredPolicy);
  await starting;
  oldStorageListener({ talonEntitlement: { newValue: {} } }, 'local');
  await settle();
  assert.equal(controller.isActive(), false);
  assert.equal(state.feedbackCalls.some(call => call.active), false);
  assert.equal(state.storageListener, null);
  assert.equal(state.runtimeListener, null);
  assert.equal(state.intervals.some(timer => !timer.cleared), false);

  state.policy = expiredPolicy;
  await controller.start();
  assert.equal(controller.getState(), 'expired');
  assert.equal(state.feedbackCalls.at(-1).active, true);
  assert.equal(state.intervals.filter(timer => !timer.cleared).length, 1);
});

test('observer does not request policy or present feedback on unrelated hosts or subframes', async () => {
  for (const mode of ['other-host', 'iframe']) {
    const { controller, context, state } = await createController();
    if (mode === 'other-host') context.location.hostname = 'example.com';
    else context.top = {};
    await controller.start();
    assert.equal(state.requests.length, 0, mode);
    assert.equal(state.feedbackCalls.some(call => call.active), false, mode);
  }
});

test('observer leaves protection and network behavior to their existing controllers', async () => {
  const source = await readSource('js/scripting/youtube-entitlement-observer.js');
  assert.doesNotMatch(source, /TalonYoutubeAdSkipController/);
  assert.doesNotMatch(source, /\.playbackRate\s*=|\.currentTime\s*=|\.muted\s*=/);
  assert.doesNotMatch(source, /\.click\s*\(/);
  assert.doesNotMatch(source, /\bfetch\s*\(|\bXMLHttpRequest\b/);
  assert.doesNotMatch(source, /computeState|trialStartMs|licenseKey|entitledUntilMs/);
});

test('feedback policy authenticates the document and preserves entitlement, Allowed Sites and ancestor backoff gates', async () => {
  const source = await readSource('js/background.js');
  const start = source.indexOf('const readYoutubeFeedbackPolicy =');
  const end = source.indexOf('function notifyYoutubeFeedbackPolicyChanged()', start);
  assert.ok(start >= 0 && end > start);
  const state = { initialized: true, startupComplete: true, ready: true, level: 2, status: 'expired', suppressed: new Set(), reads: 0 };
  const readPolicy = new Function('state', 'isCurrentWatchPage', `
    const runtime = { id: 'talon-test' };
    const MODE_NONE = 0;
    const normalizeHttpHostname = url => {
      try { const parsed = new URL(url); return /^https?:$/.test(parsed.protocol) ? parsed.hostname : ''; }
      catch { return ''; }
    };
    const isStartupCoreReady = () => state.ready;
    const getFilteringMode = async () => { state.reads += 1; return state.level; };
    const readPopupEntitlementSnapshot = async () => { state.reads += 1; return { status: state.status, trialEndMs: state.trialEndMs }; };
    const hasActiveSubsystemBackoff = hostname => state.suppressed.has(hostname);
    let entitlementInitialized, startupComplete, expiredYoutubeFeedbackReady = true;
    ${source.slice(start, end)}
    return sender => {
      entitlementInitialized = state.initialized;
      startupComplete = state.startupComplete;
      expiredYoutubeFeedbackReady = state.cleanupComplete !== false;
      return readYoutubeFeedbackPolicy(sender);
    };
  `)(state, isCurrentWatchPage);
  const sender = {
    id: 'talon-test', frameId: 0, tab: { id: 1 }, documentId: 'document-fixture',
    url: 'https:' + '//www.youtube.com/watch?v=fixture',
  };
  state.cleanupComplete = false;
  assert.equal((await readPolicy(sender)).ready, false, 'wait for automatic protection to stop');
  state.cleanupComplete = true;
  assert.deepEqual(await readPolicy(sender), expiredPolicy);
  state.trialEndMs = Date.now() - 1;
  assert.equal((await readPolicy(sender)).dailyEligible, true);
  const home = new URL(sender.url).origin + '/';
  const fromHome = {...sender,url:home,tab:{id:1,url:sender.url}};
  assert.equal((await readPolicy(fromHome)).dailyEligible, true);
  for (const url of [home, home + 'shorts/fixture', 'invalid', 'https://example.com/watch?v=fixture',
    sender.url.replace('www.', ''), sender.url.replace('https:', 'http:')]) {
    assert.deepEqual(await readPolicy({...sender,tab:{id:1,url}}), expiredPolicy);
  }
  assert.deepEqual(await readPolicy({...fromHome,url:home.replace('www.', 'm.')}), expiredPolicy);
  assert.deepEqual(await readPolicy({...fromHome,tab:{...fromHome.tab,incognito:true}}), expiredPolicy);
  assert.deepEqual(await readPolicy({...sender,tab:{id:1,incognito:true}}), expiredPolicy);
  assert.deepEqual(await readPolicy({...sender,url:'https:'+'//www.youtube.com/shorts/fixture'}), expiredPolicy);
  state.trialEndMs = Date.now() + 10000;
  assert.equal((await readPolicy(sender)).dailyEligible, undefined);
  state.trialEndMs = undefined;
  for (const patch of [
    { id: 'other-extension' }, { frameId: 1 }, { tab: undefined }, { tab: { id: -1 } },
    { documentId: '' }, { url: 'https://example.com/' },
    { url: 'https:' + '//youtube.com.example.com/' }, { url: 'https:' + '//notyoutube.com/' },
  ]) {
    state.reads = 0;
    assert.deepEqual(await readPolicy({ ...sender, ...patch }), { ready: true, enabled: false, expired: false });
    assert.equal(state.reads, 0, 'rejected sender must not trigger policy work');
  }
  state.initialized = false;
  state.reads = 0;
  assert.equal((await readPolicy(sender)).ready, false);
  assert.equal(state.reads, 0);
  state.initialized = true;
  state.startupComplete = false;
  assert.equal((await readPolicy(sender)).ready, false);
  assert.equal(state.reads, 0);
  state.startupComplete = true;
  state.ready = false;
  assert.equal((await readPolicy(sender)).ready, false);
  state.ready = true;
  state.status = 'loading';
  assert.equal((await readPolicy(sender)).ready, false);
  state.status = 'trial';
  assert.deepEqual(await readPolicy(sender), entitledPolicy);
  state.status = 'expired';
  state.level = 0;
  assert.deepEqual(await readPolicy(sender), disabledPolicy);
  state.level = 2;
  state.suppressed.add('youtube.com');
  assert.deepEqual(await readPolicy(sender), disabledPolicy);
  state.suppressed.clear();
  state.suppressed.add('www.youtube.com');
  assert.deepEqual(await readPolicy(sender), disabledPolicy);
});

test('static YouTube registration contains only top-frame presentation controllers', async () => {
  const manifest = JSON.parse(await readSource('manifest.json'));
  assert.deepEqual(manifest.content_scripts, [{
    matches: ['*://*/*'],
    exclude_matches: ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*', '*://*.talondefender.com/*'],
    js: ['js/scripting/ad-reservation-selectors.js', 'js/scripting/banner-preview.js'],
    run_at: 'document_idle',
  }, {
    matches: ['*://*.youtube.com/*', '*://*.youtube-nocookie.com/*'],
    js: ['js/scripting/youtube-ad-feedback.js', 'js/scripting/youtube-review.js', 'js/scripting/youtube-entitlement-observer.js'],
    run_at: 'document_start',
  }]);
});
