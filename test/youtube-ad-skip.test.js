import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { runManualYoutubeSkip } from '../js/youtube-daily-skip.js';

const readSource = async relativePath => {
  const source = await fs.readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8');
  if (relativePath !== 'js/scripting/youtube-ad-skip.js') return source;
  return await readSource('js/scripting/youtube-skip-controls.js') + '\n' + source;
};

function createControl({ tagName = 'BUTTON', className = '', textContent = '', attributes = {}, disabled = false, hidden = false, onClick = () => {}, onEvent = () => {}, onFocus = () => {} } = {}) {
  const children = [];
  const element = {
    tagName,
    className,
    textContent,
    disabled,
    hidden,
    parentElement: null,
    isConnected: true,
    children,
    getAttribute: name => name === 'class' ? element.className : attributes[name] ?? null,
    getClientRects: () => element.hidden ? [] : [{ width: 20, height: 20 }],
    matches(selector) {
      if (selector === ':disabled') return element.disabled || !!element.inheritedDisabled;
      return selector.split(',').some(part => {
        const value = part.trim();
        const attrs = [...value.matchAll(/\[([\w-]+)(\*=|\^=|=)?["']?([^\]"']*)["']?\]/g)];
        const structural = value.replace(/\[[^\]]+\]/g, '');
        if (structural.includes(' ')) { return false; }
        const tag = structural.match(/^[a-z][\w-]*/i)?.[0];
        if (tag && tag.toUpperCase() !== element.tagName) { return false; }
        for (const [, name] of structural.matchAll(/\.([\w-]+)/g)) {
          if (!element.className.split(/\s+/).includes(name)) { return false; }
        }
        for (const [, id] of structural.matchAll(/#([\w-]+)/g)) {
          if (element.getAttribute('id') !== id) { return false; }
        }
        return attrs.every(([, name, operator, expected]) => {
          const actual = element.getAttribute(name);
          if (actual === null) { return false; }
          if (operator === '*=') { return actual.includes(expected); }
          if (operator === '^=') { return actual.startsWith(expected); }
          return !operator || actual === expected;
        });
      });
    },
    closest(selector) {
      for (let current = element; current; current = current.parentElement) {
        if (current.matches(selector)) { return current; }
      }
      return null;
    },
    querySelectorAll(selector) {
      return children.flatMap(child => [
        ...(child.matches(selector) ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    },
    querySelector(selector) { return element.querySelectorAll(selector)[0] || null; },
    contains(target) {
      for (let current = target; current; current = current.parentElement) {
        if (current === element) { return true; }
      }
      return false;
    },
    appendChild(child) { children.push(child); child.parentElement = element; return child; },
    focus: onFocus,
    dispatchEvent(event) { onEvent(event); return true; },
    click() {
      if (element.disabled) { return; }
      onClick();
      element.dispatchEvent({ type: 'click' });
    },
  };
  element.classList = { contains: name => element.className.split(/\s+/).includes(name) };
  return element;
}

function createHarness() {
  const state = {
    adShowing: true,
    playerClassShowing: true,
    skipShowing: true,
    hiddenInterruptions: 0,
    interruptionShowing: false,
    observerCallback: null,
    observerOptions: null,
    playerObserverCallback: null,
    playerObserverOptions: null,
    fallbackSkipShowing: false,
    shortPlayerSkipShowing: false,
    navigationSkipShowing: false,
    skipEvents: [],
    skipFocuses: 0,
    skipClicks: 0,
    skipCandidates: null,
    fallbackCandidates: null,
    styles: [],
    listeners: [],
    timeoutCallbacks: [],
  };
  const video = Object.assign(createControl({ tagName: 'VIDEO', className: 'html5-main-video' }), {
    muted: false,
    playbackRate: 1,
    duration: 30,
    currentTime: 2,
    paused: false,
    playCalls: 0,
    play() {
      this.paused = false;
      this.playCalls += 1;
      return Promise.resolve();
    },
  });
  const controlOptions = {
    onFocus: () => { state.skipFocuses += 1; },
    onEvent: event => { state.skipEvents.push(event.type); },
    onClick: () => { state.skipClicks += 1; },
  };
  const skipButton = createControl({ ...controlOptions, className: 'ytp-ad-skip-button-modern' });
  const fallbackSkipButton = createControl({ ...controlOptions, textContent: 'Skip ads' });
  const shortPlayerSkipButton = createControl({ ...controlOptions, textContent: 'Skip' });
  const navigationSkipButton = createControl({ ...controlOptions, textContent: 'Skip navigation', attributes: { 'aria-label': 'Skip navigation' } });
  const styleParent = {
    append: element => {
      state.styles.push(element);
    },
  };
  const playerElement = createControl({ tagName: 'DIV', attributes: { id: 'movie_player' } });
  Object.defineProperty(playerElement, 'className', {
    get: () => `html5-video-player${state.adShowing && state.playerClassShowing ? ' ad-showing' : ''}`,
  });
  playerElement.nodeType = 1;
  playerElement.appendChild(video);
  playerElement.appendChild(skipButton);
  // Player-scoped searches must see the same available controls as the document.
  Object.defineProperty(fallbackSkipButton, 'hidden', {get: () => !state.fallbackSkipShowing});
  Object.defineProperty(shortPlayerSkipButton, 'hidden', {get: () => !state.shortPlayerSkipShowing});
  playerElement.appendChild(fallbackSkipButton);
  playerElement.appendChild(shortPlayerSkipButton);
  const interruptionToast = {
    nodeType: 1,
    hidden: false,
    textContent: 'Experiencing interruptions? Find out why',
    style: {
      setProperty: () => {
        state.hiddenInterruptions += 1;
      },
    },
    setAttribute(name, value) {
      if (name === 'aria-hidden' && value === 'true') {
        state.hiddenInterruptions += 1;
      }
    },
    matches: selector => selector.includes('tp-yt-paper-toast') || selector.includes('[role="alert"]'),
    querySelectorAll: () => [],
  };
  const document = {
    visibilityState: 'visible',
    head: styleParent,
    documentElement: styleParent,
    addEventListener: (name, handler) => {
      state.listeners.push({ name, handler });
    },
    createElement: tagName => ({
      tagName,
      id: '',
      textContent: '',
      remove() {
        state.styles = state.styles.filter(style => style !== this);
      },
    }),
    getElementById: id => state.styles.find(style => style.id === id) || null,
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    },
    querySelectorAll(selector) {
      if (selector === 'video') {
        return [video];
      }
      if (selector.includes('ytp-ad-skip') || selector.includes('skip-ad')) {
        if (state.skipCandidates !== null) { return state.skipCandidates; }
        return state.skipShowing ? [skipButton] : [];
      }
      if (selector === 'button,[role="button"]') {
        if (state.fallbackCandidates !== null) { return state.fallbackCandidates; }
        return [
          state.fallbackSkipShowing ? fallbackSkipButton : null,
          state.shortPlayerSkipShowing ? shortPlayerSkipButton : null,
          state.navigationSkipShowing ? navigationSkipButton : null,
        ].filter(Boolean);
      }
      if (selector === '.ytp-ad-badge') return playerElement.querySelectorAll(selector);
      if (selector.includes('.ad-showing')) {
        return state.adShowing && state.playerClassShowing ? [playerElement] : [];
      }
      if (selector === '.html5-video-player,#movie_player') {
        return [playerElement];
      }
      if (selector.includes('ytp-ad-player-overlay') || selector.includes('ytd-ad-slot-renderer')) {
        return state.adShowing ? [{ className: 'ytp-ad-player-overlay' }] : [];
      }
      if (selector.includes('tp-yt-paper-toast') || selector.includes('[role="alert"]')) {
        return state.interruptionShowing ? [interruptionToast] : [];
      }
      return [];
    },
  };

  const context = {
    __talonYoutubeAdSkipTest: true,
    document,
    location: { hostname: 'www.youtube.com' },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: handler => {
      state.timeoutCallbacks.push(handler);
      return state.timeoutCallbacks.length;
    },
    clearTimeout: () => {},
    addEventListener: () => {},
    MouseEvent: class {
      constructor(type) {
        this.type = type;
      }
    },
    MutationObserver: class {
      constructor(handler) {
        this.handler = handler;
      }
      observe(target, options) {
        if (options?.attributes) {
          state.playerObserverCallback = this.handler;
          state.playerObserverOptions = options;
          return;
        }
        state.observerCallback = this.handler;
        state.observerOptions = options;
      }
      disconnect() {
        state.observerCallback = null;
        state.playerObserverCallback = null;
      }
    },
  };
  context.globalThis = context;
  return { context, interruptionToast, state, video, playerElement, shortPlayerSkipButton };
}

test('rebuilding the watch player cannot turn its carried ad marker into a new ad', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  for (const [delayed, retained, navigation, replaceVideo] of [
    [false, false], [true, false], [false, true], [true, true],
    [true, false, undefined, true], [true, true, undefined, true],
    [false, false, 'during'], [true, true, 'during'], [false, true, 'after'],
  ]) {
    const {context, state, playerElement:original, video} = createHarness();
    context.URLSearchParams = URLSearchParams;
    Object.assign(context.location, {pathname:'/watch', search:'?v=first'});
    state.skipShowing = false;
    video.currentSrc = 'ad';
    video.readyState = 4;
    const badge = original.appendChild(createControl({tagName:'SPAN',className:'ytp-ad-badge',textContent:'Ad 1 of 2'}));
    let watch = original;
    const doc = context.document;
    const all = doc.querySelectorAll.bind(doc);
    doc.getElementById = id => id === 'movie_player' ? watch : null;
    doc.querySelectorAll = selector => selector.includes('.ad-showing') ? [watch] :
      selector === '.ytp-ad-badge' ? [badge] : all(selector);
    vm.runInNewContext(source, context);
    const controller = context.__talonYoutubeAdSkipCreateController(context);
    controller.tick();
    assert.equal(video.playbackRate, 16);
    video.currentSrc = 'main';
    if (delayed) controller.tick();
    original.isConnected = retained;
    original.hidden = retained;
    if (retained) original.getAttribute = name => name === 'id' ? 'retired' : null;
    watch = createControl({tagName:'DIV',className:'html5-video-player ad-showing',attributes:{id:'movie_player'}});
    const next = replaceVideo ? Object.assign(createControl({tagName:'VIDEO',className:'html5-main-video'}),
      {currentSrc:'main',currentTime:1,readyState:4,playbackRate:1,muted:false,duration:90,
        paused:false,ended:false,play(){}}) : video;
    watch.appendChild(next);
    watch.appendChild(badge);
    if (navigation === 'during') context.location.search = '?v=next';
    controller.tick();
    if (navigation === 'after') context.location.search = '?v=next';
    controller.tick();
    controller.tick();
    assert.equal(next.playbackRate, 1, navigation);
    assert.equal(next.muted, false);
    next.currentSrc = 'next ad';
    badge.textContent = 'Ad 2 of 2';
    controller.tick();
    assert.equal(next.playbackRate, 16);
    controller.stop();
  }
});

test('Ad handling preserves paused previews and releases replaced player media', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, playerElement, video } = createHarness();
  const preview = Object.assign(createControl({ tagName: 'VIDEO' }), {
    paused: true, muted: false, playbackRate: 1.25, playCalls: 0,
    play() { this.paused = false; this.playCalls++; return Promise.resolve(); },
  });
  const replacement = Object.assign(createControl({ tagName: 'VIDEO', className: 'html5-main-video' }), {
    paused: false, muted: false, playbackRate: 1.75,
  });
  const originalQuery = context.document.querySelectorAll.bind(context.document);
  context.document.querySelectorAll = selector => selector === 'video'
    ? [video, replacement, preview] : originalQuery(selector);
  state.skipShowing = false;
  vm.runInNewContext(source, context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  video.paused = true;
  controller.tick();
  assert.equal(video.paused, true);
  assert.equal(video.playCalls, 0);
  video.paused = false;
  controller.tick();
  assert.equal(video.playbackRate, 16);
  video.paused = true;
  controller.tick();
  assert.equal(video.paused, true);
  assert.equal(video.playCalls, 0);
  video.hidden = true;
  playerElement.appendChild(replacement);
  controller.tick();
  assert.equal(video.muted, false);
  assert.equal(video.playbackRate, 1);
  assert.equal(replacement.playbackRate, 1.75, 'replacement alone does not prove a second ad');
  assert.equal(replacement.muted, false);
  replacement.readyState = 4;
  playerElement.appendChild(createControl({tagName:'SPAN',className:'ytp-ad-badge',textContent:'Ad 2 of 2'}));
  controller.tick();
  assert.equal(replacement.playbackRate, 16);
  assert.equal(replacement.muted, true);
  state.adShowing = false;
  controller.tick();
  assert.equal(replacement.playbackRate, 1.75);
  assert.equal(replacement.muted, false);
  assert.equal(preview.playbackRate, 1.25);
  assert.equal(preview.paused, true);
  assert.equal(preview.muted, false);
  assert.equal(preview.playCalls, 0);
});

test('YouTube ad skip speeds ads then restores playback before native Skip without seeking', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video } = createHarness();
  state.skipShowing = false;
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdSkipCreateController(context);
  assert.equal(controller.tick(), true);
  assert.equal(video.muted, true);
  assert.equal(video.playbackRate, 16);
  state.skipShowing = true;
  controller.tick();
  assert.equal(state.skipClicks, 1);
  assert.equal(state.skipEvents.includes('click'), true);
  assert.equal(state.skipFocuses, 0, 'automatic skip leaves the keyboard target alone');
  assert.equal(video.muted, false);
  assert.equal(video.playbackRate, 1);
  assert.equal(video.currentTime, 2);
  assert.equal(state.styles.length, 1);
  assert.equal(state.styles[0].id, 'talon-youtube-ad-skip-style');

  state.adShowing = false;
  state.skipShowing = false;
  assert.equal(controller.tick(), false);
  assert.equal(video.muted, false);
  assert.equal(video.playbackRate, 1);
});

test('Automatic Skip rejects unrelated controls, even inside a skip container', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  for (const adShowing of [false, true]) {
    const {context, state, playerElement} = createHarness();
    state.adShowing = adShowing;
    const hits = [];
    const action = (textContent, extra) => createControl({textContent, ...extra, onClick: () => hits.push(textContent)});
    const outside = ['Skip ads with Premium', 'How to skip ads on YouTube', 'Skip ad'].map(t => action(t));
    const wrapper = playerElement.appendChild(createControl({tagName:'DIV', className:'ytp-ad-skip-button-container'}));
    wrapper.appendChild(action('Learn more'));
    wrapper.appendChild(action('Skip ad', {tagName:'A', attributes:{href:'/unrelated'}}));
    wrapper.appendChild(action('Skip ads with Premium'));
    state.skipCandidates = [wrapper, ...outside];
    state.fallbackCandidates = [...outside, ...wrapper.children];
    if (!adShowing) state.fallbackCandidates.push(playerElement.appendChild(action('Skip ads')));
    vm.runInNewContext(source,context);
    const controller = context.__talonYoutubeAdSkipCreateController(context);
    controller.tick();
    assert.deepEqual(hits, []);
    const real = wrapper.appendChild(action('Skip'));
    state.fallbackCandidates.push(real);
    controller.tick();
    assert.deepEqual(hits, adShowing ? ['Skip'] : []);
  }
});

test('A stale ad class cannot accelerate a new source after Skip, even past the retry delay', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const {context, state, video, playerElement} = createHarness();
  let now = 9000;
  context.Date = {now: () => now};
  Object.assign(video, {currentSrc: 'ad', readyState: 4, playbackRate: 1.5});
  const button = createControl({className:'ytp-ad-skip-button', onClick() {
    video.currentSrc = 'content';
    state.skipClicks++;
  }});
  playerElement.appendChild(button);
  state.skipCandidates = [button];
  vm.runInNewContext(source,context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  controller.tick();
  for (const elapsed of [250, 1100, 1750, 3000]) {
    now = 9000 + elapsed;
    controller.tick();
    assert.equal(video.playbackRate, 1.5);
    assert.equal(video.muted, false);
    assert.equal(state.skipClicks, 1);
  }
  state.skipCandidates = [];
  state.adShowing = false;
  controller.tick();
  now += 270;
  state.adShowing = true;
  controller.tick();
  assert.equal(video.playbackRate, 1.5, 'a returning marker cannot reclassify content');
  assert.equal(video.muted, false);
  state.adShowing = false;
  controller.tick();
  now += 2300;
  state.adShowing = true;
  video.currentSrc = 'later-ad';
  controller.tick();
  assert.equal(video.playbackRate, 16);
});

test('a changed stream can reuse a native Skip only after a real unavailable interval', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  for (const property of ['hidden', 'disabled', 'continuous', 'plain', 'marker gap', 'badge', 'detached', 'slot']) {
    const {context, state, video, playerElement} = createHarness();
    let now = 9000;
    context.Date = {now: () => now};
    Object.assign(video, {currentSrc: 'ad1', readyState: 4, playbackRate: 1.5});
    const button = createControl({className:property === 'plain' ? '' : 'ytp-ad-skip-button', textContent:'Skip', onClick() {
      state.skipClicks++;
      video.currentSrc = 'ad2';
    }});
    const slot = {};
    playerElement.appendChild(createControl({tagName:'DIV', attributes:slot})).appendChild(button);
    state.skipCandidates = [button];
    vm.runInNewContext(source, context);
    const controller = context.__talonYoutubeAdSkipCreateController(context);
    controller.tick();
    const key = ['plain','marker gap','badge'].includes(property) ? 'hidden' : property;
    button[key] = true;
    if (property === 'detached') button.isConnected = false;
    if (property === 'slot') slot['aria-disabled'] = 'true';
    if (property === 'marker gap') state.adShowing = false;
    if (property === 'badge') {
      state.playerClassShowing = false;
      playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-badge', textContent:'Ad'}));
    }
    now += 500;
    controller.tick();
    state.adShowing = true;
    button[key] = false;
    button.isConnected = true;
    delete slot['aria-disabled'];
    now += 1200;
    controller.tick();
    now += 2000;
    controller.tick();
    assert.equal(state.skipClicks, ['continuous', 'plain'].includes(property) ? 1 : 2, property);
    assert.equal(video.playbackRate, 1.5);
    assert.equal(video.muted, false);
  }
});

test('daily credit requires an early handoff or faster media progress before completion', async () => {
  for (const scenario of ['ignored', 'blink', 'early-end', 'natural-without-event', 'continuous', 'skipped',
    'stalled-rate', 'faster', 'early click', 'never confirmed']) {
    const {context, state, video, playerElement: player} = createHarness();
    const button = player.querySelector('.ytp-ad-skip-button-modern');
    const matches = button.matches.bind(button);
    button.matches = selector => selector === ':disabled' ? button.disabled : matches(selector);
    const accelerate = ['stalled-rate', 'faster'].includes(scenario);
    const pending = ['early click', 'never confirmed'].includes(scenario);
    button.disabled = accelerate || pending;
    Object.assign(video, {currentSrc:'ad', readyState:4, duration:6, currentTime:5.3});
    if (scenario === 'continuous') {
      video.duration = 95;
      player.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-duration-remaining', textContent:'0:01'}));
    }
    let now = 1000, tick;
    const listeners = new Map();
    player.addEventListener = (name, handler) => listeners.set(name, handler);
    player.removeEventListener = name => listeners.delete(name);
    context.document.getElementById = id => id === 'movie_player' ? player : null;
    context.document.removeEventListener = () => {};
    Object.assign(context, {
      window:context, removeEventListener() {}, getComputedStyle: () => ({}), Date:{now:() => now},
      setInterval(callback) { tick = callback; return 1; },
      TalonYoutubeEntitlementObserverController: {takeDailyRequest: () =>
        ({player, video, src:video.currentSrc, valid:() => true, controlsOnly:pending,
          confirmOpening:() => scenario === 'early click' && now > 1000})},
    });
    vm.runInNewContext(await readSource('js/scripting/youtube-skip-controls.js'), context);
    const done = vm.runInNewContext('(' + runManualYoutubeSkip.toString() + ')()', context);
    assert.equal(state.skipClicks, accelerate || pending ? 0 : 1, scenario);
    assert.equal(video.playbackRate, accelerate ? 16 : 1, scenario);
    if (pending) {
      assert.equal(video.muted, false);
      now += 10;
      tick();
      assert.equal(video.playbackRate, scenario === 'early click' ? 16 : 1);
      assert.equal(video.muted, scenario === 'early click');
    }
    if (scenario === 'blink') {
      now += 45;
      state.adShowing = false;
      tick();
      now += 190;
      state.adShowing = true;
      tick();
      assert.equal(state.skipClicks, 1, 'a marker flicker must retain the click cooldown');
    }
    const savedTime = ['skipped', 'faster', 'early-end', 'early click'].includes(scenario);
    now = 1000 + (savedTime ? 50 : 700);
    if (scenario !== 'skipped') video.currentTime = 6;
    if (!['skipped', 'natural-without-event', 'continuous'].includes(scenario)) {
      video.ended = true;
      listeners.get('ended')({type:'ended', target:video});
    }
    state.adShowing = false;
    if (scenario !== 'continuous') {
      video.currentSrc = 'content';
      video.ended = false;
      video.currentTime = 0;
    }
    tick();
    now += 2300;
    tick();
    assert.equal(await done, savedTime, scenario);
    assert.equal(video.playbackRate, 1);
    assert.equal(video.muted, false);
  }
});

test('navigation preserves only confirmed daily transitions and a returning marker cannot reboost the clip', async () => {
  for (const scenario of ['ignored','seek pending','skipped','accelerated','stationary']) {
    const {context, video, playerElement:player, state} = createHarness();
    Object.assign(video, {currentSrc:'same', readyState:4});
    const button = player.querySelector('.ytp-ad-skip-button-modern');
    const matches = button.matches.bind(button);
    button.matches = selector => selector === ':disabled' ? button.disabled : matches(selector);
    const boost = ['accelerated','stationary'].includes(scenario);
    button.disabled = boost;
    const listeners = new Map();
    Object.assign(player, {addEventListener(){}, removeEventListener(){}});
    Object.assign(context.document, {
      getElementById:id => id === 'movie_player' ? player : null,
      addEventListener:(name, fn) => listeners.set(name, fn),
      removeEventListener:name => listeners.delete(name),
    });
    let now = 1000, tick, valid = true;
    Object.assign(context, {
      window:context, removeEventListener(){}, getComputedStyle:() => ({}), Date:{now:() => now},
      setInterval(fn) { tick = fn; return 1; },
      TalonYoutubeEntitlementObserverController:{takeDailyRequest:() =>
        ({player,video,src:video.currentSrc,valid:() => valid})},
    });
    vm.runInNewContext(await readSource('js/scripting/youtube-skip-controls.js'),context);
    const done = vm.runInNewContext('(' + runManualYoutubeSkip.toString() + ')()',context);
    assert.equal(video.playbackRate,boost ? 16 : 1);
    state.adShowing = false;
    now += 100;
    if (scenario !== 'ignored' && scenario !== 'stationary') video.currentTime += 8;
    video.seeking = scenario === 'seek pending';
    tick();
    now += 250;
    if (!video.seeking && scenario !== 'stationary') video.currentTime += 0.25;
    tick();
    if (boost) {
      state.adShowing = true;
      tick();
      assert.equal(video.playbackRate,1);
      assert.equal(video.muted,false);
      now += 2300;
      tick();
      assert.equal(video.playbackRate,scenario === 'stationary' ? 16 : 1);
    }
    listeners.get('yt-navigate-start')();
    valid = false;
    listeners.get('yt-navigate-finish')();
    assert.equal(await done,['skipped','accelerated'].includes(scenario),scenario);
    assert.equal(video.playbackRate,1);
    assert.equal(video.muted,false);
  }
});

test('daily credit follows a short confirmed inline jump even when the button stays connected', async () => {
  for (const kind of ['hidden','delayed','ordinary','pending','stalled','late','unrelated','flicker']) {
    const {context, video, playerElement:player, state} = createHarness();
    Object.assign(video,{currentSrc:'inline',readyState:4,currentTime:4.1,duration:95});
    const button = player.querySelector('.ytp-ad-skip-button-modern');
    const matches = button.matches.bind(button);
    button.matches = selector => selector === ':disabled' ? button.disabled : matches(selector);
    player.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-duration-remaining', textContent:'0:01'}));
    Object.assign(player, {addEventListener(){},removeEventListener(){}});
    let now = 10000, tick;
    Object.assign(context.document, {getElementById:() => player,removeEventListener(){}});
    Object.assign(context, {window:context, removeEventListener(){}, getComputedStyle:() => ({}), Date:{now:()=>now},
      setInterval(fn){tick=fn;return 1;},
      TalonYoutubeEntitlementObserverController:{takeDailyRequest:() =>
        ({player,video,src:video.currentSrc,valid:()=>true})}});
    vm.runInNewContext(await readSource('js/scripting/youtube-skip-controls.js'), context);
    const done = vm.runInNewContext('(' + runManualYoutubeSkip.toString() + ')()', context);
    assert.equal(state.skipClicks,1);
    now += kind === 'late' ? 1100 : 90;
    state.adShowing = false;
    if (kind === 'hidden') button.hidden = true;
    else button.isConnected = false;
    video.currentTime += kind === 'ordinary' ? 0.09 : kind === 'late' ? 1.8 : kind === 'unrelated' ? 8 : 0.7;
    video.seeking = kind === 'pending';
    tick();
    now += 200;
    if (kind === 'flicker') state.adShowing = true;
    if (kind !== 'stalled') video.currentTime += 0.2;
    tick();
    state.adShowing = false;
    if (kind === 'flicker') { now += 600; tick(); }
    now += 2300;
    tick();
    assert.equal(await done, ['hidden','delayed'].includes(kind), kind);
  }
});

test('navigation suspends the daily request until the same ad and watch video are confirmed', async () => {
  for (const scenario of ['timestamp', 'different video', 'changed stream', 'no finish']) {
    const {context, video, playerElement:player} = createHarness();
    const listeners = new Map();
    const button = player.querySelector('.ytp-ad-skip-button-modern');
    button.disabled = true;
    Object.assign(video, {currentSrc:'first', readyState:4});
    Object.assign(player, {addEventListener(){}, removeEventListener(){}});
    let now = 9000, tick, valid = true;
    Object.assign(context.document, {
      getElementById:id => id === 'movie_player' ? player : null,
      addEventListener:(name, fn) => listeners.set(name, fn),
      removeEventListener:name => listeners.delete(name),
    });
    Object.assign(context, {
      window:context, removeEventListener(){}, getComputedStyle:() => ({}), Date:{now:() => now},
      setInterval(fn) { tick = fn; return 1; },
      TalonYoutubeEntitlementObserverController:{takeDailyRequest:() =>
        ({player,video,src:video.currentSrc,valid:() => valid})},
    });
    vm.runInNewContext(await readSource('js/scripting/youtube-skip-controls.js'), context);
    const done = vm.runInNewContext('(' + runManualYoutubeSkip.toString() + ')()',context);
    assert.equal(video.playbackRate,16);
    listeners.get('yt-navigate-start')();
    now += 100;
    tick();
    assert.equal(video.playbackRate,1);
    assert.equal(video.muted,false);
    if (scenario === 'different video') valid = false;
    if (scenario === 'changed stream') video.currentSrc = 'second';
    if (scenario === 'no finish') {
      now += 2400;
      tick();
    } else {
      listeners.get('yt-navigate-finish')();
    }
    assert.equal(video.playbackRate,scenario === 'timestamp' ? 16 : 1);
    valid = false;
    tick();
    assert.equal(await done,false);
    assert.equal(listeners.size,0);
  }
});

test('sponsored label flicker and card replacement preserve the daily allowance and attempt limit', async () => {
  for (const scenario of ['worked', 'flicker', 'countdown', 'last-second', 'replace']) {
    const worked = scenario === 'worked';
    const {context, state, video, playerElement: player} = createHarness();
    state.adShowing = false;
    let panel = player.appendChild(createControl({tagName:'DIV', attributes:{id:'video-interstitial-test'}}));
    panel.id = 'video-interstitial-test';
    const badge = panel.appendChild(createControl({tagName:'SPAN', attributes:{id:'ad-badge:test'}}));
    const clock = panel.appendChild(createControl({tagName:'SPAN', attributes:{id:'timed-pie-countdown:test'},
      textContent:scenario === 'last-second' ? '1' : scenario === 'countdown' ? '5' : ''}));
    const button = panel.appendChild(createControl({attributes:{id:'skip-button:test'}, textContent:'Skip',
      onClick() { state.skipClicks++; }}));
    const matches = button.matches.bind(button);
    button.matches = selector => selector !== ':disabled' && matches(selector);
    let now = 10000, tick;
    Object.assign(player, {addEventListener() {}, removeEventListener() {}});
    context.document.getElementById = id => id === 'movie_player' ? player : null;
    context.document.removeEventListener = () => {};
    Object.assign(context, {
      window:context, removeEventListener() {}, getComputedStyle: () => ({}), Date:{now:() => now},
      setInterval(callback) { tick = callback; return 1; },
      TalonYoutubeEntitlementObserverController: {takeDailyRequest: () => ({
        player, video, panel, interstitial:() => badge.hidden ? null : panel, valid:() => true,
      })},
    });
    vm.runInNewContext(await readSource('js/scripting/youtube-skip-controls.js'), context);
    const done = vm.runInNewContext('(' + runManualYoutubeSkip.toString() + ')()', context);
    assert.equal(state.skipClicks, 1);
    if (scenario === 'replace') {
      now += 170;
      panel.isConnected = false;
      panel = player.appendChild(createControl({tagName:'DIV', attributes:{id:panel.id}}));
      panel.id = 'video-interstitial-test';
      panel.appendChild(badge);
      panel.appendChild(button);
      tick();
      assert.equal(state.skipClicks, 1);
      for (const time of [11500, 13000, 14500, 16100]) { now = time; tick(); }
      assert.equal(state.skipClicks, 3);
    } else if (scenario === 'countdown') {
      now += 1500;
      clock.textContent = '4';
      tick();
      now += 1500;
      clock.textContent = '2';
      tick();
      assert.equal(state.skipClicks, 3);
      now += 1800;
    } else {
      now += scenario === 'last-second' ? 280 : 60;
    }
    badge.hidden = true;
    tick();
    if (scenario === 'flicker') {
      now += 230;
      badge.hidden = false;
      tick();
      assert.equal(state.skipClicks, 1);
      for (const time of [11500, 13000, 14500, 16100]) { now = time; tick(); }
      assert.equal(state.skipClicks, 3);
      badge.hidden = true;
      tick();
    }
    now += 2300;
    tick();
    assert.equal(await done, worked);
  }
});

test('a single daily request can reuse the same native button after a new countdown', async () => {
  for (const reset of [true, false]) {
    const {context, state, video, playerElement: player} = createHarness();
    const button = player.querySelector('.ytp-ad-skip-button-modern');
    const matches = button.matches.bind(button);
    button.matches = selector => selector === ':disabled' ? button.disabled : matches(selector);
    Object.assign(video, {currentSrc:'ad-one', readyState:4, playbackRate:1.25});
    let now = 1000, tick;
    Object.assign(player, {addEventListener() {}, removeEventListener() {}});
    context.document.getElementById = id => id === 'movie_player' ? player : null;
    context.document.removeEventListener = () => {};
    Object.assign(context, {
      window:context, removeEventListener() {}, getComputedStyle: () => ({}), Date:{now:() => now},
      setInterval(callback) { tick = callback; return 1; },
      TalonYoutubeEntitlementObserverController: {takeDailyRequest: () =>
        ({player, video, src:video.currentSrc, valid:() => true})},
    });
    button.click = () => {
      if (++state.skipClicks === 1) {
        video.currentSrc = 'ad-two';
        button.disabled = reset;
      } else {
        state.adShowing = false;
      }
    };
    vm.runInNewContext(await readSource('js/scripting/youtube-skip-controls.js'), context);
    const done = vm.runInNewContext('(' + runManualYoutubeSkip.toString() + ')()', context);
    assert.equal(state.skipClicks, 1);
    now += 300;
    tick();
    button.disabled = false;
    now += 1700;
    tick();
    assert.equal(state.skipClicks, reset ? 2 : 1);
    assert.equal(video.playbackRate, 1.25);
    assert.equal(video.muted, false);
    state.adShowing = false;
    tick();
    now += 2500;
    tick();
    assert.equal(await done, true);
  }
});

test('YouTube ad skip recognizes visible ad indicators when ad-showing class is absent', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video, playerElement } = createHarness();
  playerElement.appendChild(createControl({tagName:'SPAN',className:'ytp-ad-badge'}));
  state.playerClassShowing = false;
  state.skipShowing = false;
  state.fallbackSkipShowing = true;
  video.paused = true;
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdSkipCreateController(context);
  assert.equal(controller.tick(), true);
  assert.equal(state.skipClicks, 1);
  assert.equal(video.muted, false);
  assert.equal(video.playbackRate, 1);
  assert.equal(video.paused, true);
  assert.equal(video.playCalls, 0);
});

test('Skip that immediately resumes content does not accelerate content or show stale feedback', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  for (const wasAccelerating of [false, true]) {
    const { context, state, video, playerElement } = createHarness();
    const feedback = [];
    context.TalonYoutubeAdFeedbackController = {
      setActive(value, options) { feedback.push({ active: value === true, mode: options?.mode }); },
      stop(options) { feedback.push({ active: false, mode: options?.mode }); },
    };
    video.playbackRate = 1.5;
    state.skipShowing = false;
    vm.runInNewContext(source, context);
    const controller = context.__talonYoutubeAdSkipCreateController(context);
    if (wasAccelerating) {
      controller.tick();
      assert.equal(video.playbackRate, 16);
      feedback.length = 0;
    }
    const skip = createControl({
      className: 'ytp-ad-skip-button',
      onClick() {
        state.adShowing = false;
        state.skipShowing = false;
        state.skipCandidates = [];
        skip.hidden = true;
      },
    });
    state.skipCandidates = [playerElement.appendChild(skip)];
    controller.tick();
    assert.equal(video.playbackRate, 1.5, `previous acceleration: ${wasAccelerating}`);
    assert.equal(video.muted, false);
    assert.equal(video.currentTime, 2);
    assert.equal(feedback.some(call => call.active), false);
  }
});

test('Talon Defender daily actions never count as YouTube ad controls', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video, playerElement } = createHarness();
  state.adShowing = false;
  state.skipShowing = false;
  const overlay = createControl({ tagName: 'DIV', attributes: { id: 'talon-youtube-ad-feedback' } });
  let clicks = 0;
  const offer = createControl({ textContent: 'Skip Ad for Free', onClick: () => { clicks++; } });
  overlay.appendChild(offer);
  state.fallbackCandidates = [offer];
  vm.runInNewContext(source, context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  assert.equal(controller.tick(), false);
  assert.equal(clicks, 0);
  assert.equal(video.playbackRate, 1);
  const nativeSkip = createControl({ textContent: 'Skip ad', onClick: () => { clicks += 10; } });
  playerElement.appendChild(nativeSkip);
  state.adShowing = true;
  state.fallbackCandidates.push(nativeSkip);
  assert.equal(controller.tick(), true);
  assert.equal(clicks, 10);
});

test('YouTube ad skip accepts labeled fallback skip controls', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video } = createHarness();
  state.adShowing = true;
  state.skipShowing = false;
  state.fallbackSkipShowing = true;
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdSkipCreateController(context);
  assert.equal(controller.tick(), true);
  assert.equal(state.skipClicks, 1);
  assert.equal(state.skipEvents.includes('click'), true);
  assert.equal(video.muted, false);
  assert.equal(video.playbackRate, 1);
});

test('Skip hands normal media state to the native handler and tolerates delayed ad UI teardown', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video, playerElement } = createHarness();
  let now = 10000;
  context.Date = { now: () => now };
  state.skipShowing = false;
  video.playbackRate = 1.5;
  vm.runInNewContext(source, context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  controller.tick();
  assert.equal(video.playbackRate, 16);
  let clicks = 0;
  const skip = createControl({ className: 'ytp-ad-skip-button', onClick() {
    clicks++;
    assert.equal(video.playbackRate, 1.5, 'native Skip must see the user rate');
    assert.equal(video.muted, false, 'native Skip must see the user mute state');
    skip.hidden = true;
    video.paused = true; // Native player is switching from ad to content.
  } });
  state.skipCandidates = [playerElement.appendChild(skip)];
  controller.tick();
  now += 500;
  controller.tick();
  assert.equal(clicks, 1);
  assert.equal(video.playbackRate, 1.5);
  assert.equal(video.muted, false);
  assert.equal(video.playCalls, 0, 'do not issue play while the native transition is pending');
  state.adShowing = false;
  state.skipCandidates = [];
  now += 300;
  controller.tick();
  assert.equal(video.playbackRate, 1.5);
  assert.equal(video.currentTime, 2);
  // A marker alone cannot authorize a new stream during the handoff.
  state.adShowing = true;
  video.paused = false;
  video.readyState = 4;
  video.currentSrc = 'next-ad';
  controller.tick();
  assert.equal(video.playbackRate, 1.5);
  playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-badge', textContent:'2 of 2'}));
  controller.tick();
  assert.equal(video.playbackRate, 16);
  controller.stop();
  assert.equal(video.playbackRate, 1.5);
});

test('a returning marker after acceleration alone leaves continuing content at normal speed', async () => {
  const {context, state, video, controller} = await reviewPlayback();
  let now = 10000;
  context.Date = {now:() => now};
  video.currentSrc = 'continuous';
  controller.tick();
  assert.equal(video.playbackRate,16);
  video.currentTime += 5;
  state.adShowing = false;
  controller.tick();
  state.adShowing = true;
  for (const elapsed of [270, 3100]) {
    now += elapsed;
    video.currentTime += elapsed / 1000;
    controller.tick();
    assert.equal(video.playbackRate,1);
    assert.equal(video.muted,false);
  }
  controller.stop();
});

test('a returning marker cannot accelerate advancing content, but a new watch ID resets the handoff', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  for (const nextVideo of [true, false]) {
    const {context, state, video, playerElement} = createHarness();
    Object.assign(context.location, { pathname:'/watch', search:'?v=first' });
    context.URLSearchParams = URLSearchParams;
    let now = 10000;
    context.Date = {now:() => now};
    Object.assign(video, {currentSrc:'shared', readyState:4});
    const skip = createControl({className:'ytp-ad-skip-button', onClick() {
      skip.hidden = true;
      state.adShowing = false;
      state.skipCandidates = [];
      video.currentTime = 6;
    }});
    state.skipCandidates = [playerElement.appendChild(skip)];
    vm.runInNewContext(source,context);
    const controller = context.__talonYoutubeAdSkipCreateController(context);
    controller.tick();
    now += 300;
    context.location.search = nextVideo ? '?v=second' : '?v=first&t=6';
    if (nextVideo) video.currentSrc = 'next-preroll';
    state.adShowing = true;
    controller.tick();
    now += 3200;
    video.currentTime += 3.2;
    controller.tick();
    assert.equal(video.playbackRate,nextVideo ? 16 : 1);
    assert.equal(video.muted,nextVideo);
    controller.stop();
  }
});

test('a removed Skip cannot suppress a later ad on the same stream after the handoff', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video, playerElement } = createHarness();
  let now = 10000;
  context.Date = { now: () => now };
  Object.assign(video, {currentSrc:'shared', readyState:4});
  const skip = createControl({className:'ytp-ad-skip-button', onClick() {
    skip.hidden = true;
    state.adShowing = false;
    state.skipCandidates = [];
  }});
  state.skipCandidates = [playerElement.appendChild(skip)];
  vm.runInNewContext(source, context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  controller.tick();
  now += 1100;
  state.adShowing = true;
  controller.tick();
  assert.equal(video.playbackRate, 1);
  assert.equal(video.muted, false);
  now += 1200;
  controller.tick();
  assert.equal(video.playbackRate, 16);
  controller.stop();
  assert.equal(video.playbackRate, 1);
});

test('An ineffective Skip gets bounded retries and cannot permanently suspend ad handling', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video } = createHarness();
  let now = 10000;
  context.Date = { now: () => now };
  vm.runInNewContext(source, context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  controller.tick();
  now += 999;
  controller.tick();
  assert.equal(state.skipClicks, 1);
  now += 1;
  controller.tick();
  assert.equal(state.skipClicks, 1);
  assert.equal(video.playbackRate, 16, 'a visible no-op button must not starve acceleration');
  now += 500;
  controller.tick();
  assert.equal(state.skipClicks, 2);
  state.skipShowing = false;
  now += 1000;
  controller.tick();
  assert.equal(video.playbackRate, 16);
  assert.equal(video.muted, true);
  controller.stop();
  assert.equal(video.playbackRate, 1);
});

test('Native Skip releases its settling interval early only for a confirmed new pod stream', async () => {
  for (const [sourceChanged, ordinalChanged, expectedRate] of [
    [true, true, 16], [true, false, 1.5], [false, true, 1.5],
  ]) {
    const source = await readSource('js/scripting/youtube-ad-skip.js');
    const {context, state, video, playerElement} = createHarness();
    let now = 12000;
    context.Date = {now: () => now};
    state.skipShowing = false;
    Object.assign(video, {playbackRate: 1.5, currentSrc: 'https://example.com/one', readyState: 4});
    const badge = createControl({tagName: 'SPAN', className: 'ytp-ad-badge', textContent: 'Ad 1 of 2'});
    playerElement.appendChild(badge);
    vm.runInNewContext(source, context);
    const controller = context.__talonYoutubeAdSkipCreateController(context);
    controller.tick();
    assert.equal(video.playbackRate, 16);
    const button = createControl({className: 'ytp-skip-ad-button', onClick() {
      assert.equal(video.playbackRate, 1.5);
      assert.equal(video.muted, false);
      if (sourceChanged) video.currentSrc = 'https://example.com/two';
      if (ordinalChanged) badge.textContent = 'Ad 2 of 2';
      button.hidden = true;
    }});
    playerElement.appendChild(button);
    state.skipCandidates = [button];
    controller.tick();
    now += 250;
    controller.tick();
    assert.equal(video.playbackRate, expectedRate);
    controller.stop();
    assert.equal(video.playbackRate, 1.5);
    assert.equal(video.muted, false);
  }
});

test('A removed Skip control protects resumed content even when the media URL is reused', async () => {
  const {context, state, video, playerElement} = createHarness();
  let now = 20000;
  context.Date = {now: () => now};
  video.currentSrc = 'shared';
  const button = playerElement.appendChild(createControl({className:'ytp-ad-skip-button', onClick() {
    button.hidden = true;
  }}));
  state.skipCandidates = [button];
  vm.runInNewContext(await readSource('js/scripting/youtube-ad-skip.js'),context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  controller.tick();
  now += 1600;
  controller.tick();
  assert.equal(video.playbackRate, 1);
  assert.equal(video.muted, false);
});

test('A new Skip after a disappearing button keeps feedback without accelerating the waiting video', async () => {
  const {context, state, video, playerElement} = createHarness();
  let now = 10000;
  context.Date = {now: () => now};
  const feedback = [];
  context.TalonYoutubeAdFeedbackController = {setActive: value => feedback.push(value)};
  vm.runInNewContext(await readSource('js/scripting/youtube-ad-skip.js'),context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  for (let i = 1; i <= 2; i++) {
    const button = playerElement.appendChild(createControl({className:'ytp-skip-ad-button', onClick() {
      button.hidden = true;
      state.skipClicks++;
    }}));
    state.skipCandidates = [button];
    controller.tick();
    assert.equal(state.skipClicks, i);
    assert.equal(video.playbackRate, 1);
    assert.equal(video.muted, false);
    now += 1000;
  }
  assert.deepEqual(feedback, [true, true]);
});

test('Feedback stays active through acceleration, Skip handoffs and the next ad until content returns', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video, playerElement } = createHarness();
  let now = 10000;
  const feedback = [];
  context.Date = { now: () => now };
  context.TalonYoutubeAdFeedbackController = {
    setActive(value) { feedback.push(value); },
    stop() { feedback.push(false); },
  };
  state.skipShowing = false;
  const badge = playerElement.appendChild(createControl({tagName:'SPAN',className:'ytp-ad-badge',textContent:'Ad 1 of 3'}));
  Object.assign(video, {currentSrc:'ad-1', readyState:4});
  vm.runInNewContext(source, context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  controller.tick();
  assert.equal(video.playbackRate, 16);
  for (let ad = 0; ad < 2; ad++) {
    let clicks = 0;
    const button = createControl({ className: 'ytp-ad-skip-button', onClick() {
      clicks++;
      button.hidden = true;
    } });
    state.skipCandidates = [playerElement.appendChild(button)];
    controller.tick();
    assert.equal(clicks, 1);
    assert.equal(video.playbackRate, 1, 'native Skip still receives restored media');
    now += 500;
    controller.tick();
    assert.equal(video.playbackRate, 1, 'native handoff remains protected');
    badge.textContent = 'Ad ' + (ad + 2) + ' of 3';
    video.currentSrc = 'ad-' + (ad + 2);
    now += 500;
    controller.tick();
    assert.equal(video.playbackRate, 16, 'a confirmed next ad resumes acceleration');
  }
  assert.ok(feedback.length > 4);
  assert.equal(feedback.every(Boolean), true, 'no false/true cycles while ads remain');
  state.adShowing = false;
  state.skipCandidates = [];
  controller.tick();
  assert.equal(feedback.at(-1), false, 'remove feedback when content returns');
  assert.equal(video.playbackRate, 1);
  controller.stop();
  assert.equal(feedback.at(-1), false);
});

test('Skip requests the native page callback once and does not also send a rejected DOM click', async () => {
  const source=await readSource('js/scripting/youtube-ad-skip.js');
  const {context,state,video,playerElement}=createHarness();
  state.skipShowing=false;
  context.CustomEvent=class { constructor(type) { this.type=type; } };
  vm.runInNewContext(source,context);
  const controller=context.__talonYoutubeAdSkipCreateController(context);
  controller.tick();
  assert.equal(video.playbackRate,16);
  let requests=0;
  const button=createControl({className:'ytp-skip-ad-button'});
  button.dispatchEvent=event=> {
    assert.equal(event.type,'talon-youtube-native-skip');
    assert.equal(video.playbackRate,1);
    requests++;
    state.adShowing=false;
    state.skipCandidates=[];
    return false;
  };
  state.skipCandidates=[playerElement.appendChild(button)];
  controller.tick();
  assert.equal(requests,1);
  assert.equal(state.skipClicks,0);
  assert.equal(state.skipEvents.length,0);
  assert.equal(video.playbackRate,1);
});

test('YouTube ad skip ignores plain Skip controls without an ad-specific label or class', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video } = createHarness();
  state.adShowing = false;
  state.skipShowing = false;
  state.shortPlayerSkipShowing = true;
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdSkipCreateController(context);
  assert.equal(controller.tick(), false);
  assert.equal(state.skipClicks, 0);
  assert.equal(state.skipEvents.length, 0);
  assert.equal(video.muted, false);
  assert.equal(video.playbackRate, 1);
});

test('generic Skip labels in unrelated player dialogs, menus and forms are left alone', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  for (const [tagName,role] of [['DIALOG'],['SECTION','dialog'],['DIV','alertdialog'],['MENU'],
    ['DIV','menu'],['FORM'],['DIV','form']]) {
    const {context, state, playerElement} = createHarness();
    vm.runInNewContext(source, context);
    const controller = context.__talonYoutubeAdSkipCreateController(context);
    const box = playerElement.appendChild(createControl({tagName, attributes:{role}}));
    const other = box.appendChild(createControl({textContent:'Skip', onClick:() => state.skipClicks++}));
    state.skipCandidates = [];
    state.fallbackCandidates = [other];
    controller.tick();
    assert.equal(state.skipClicks, 0, role || tagName);
    controller.stop();
  }
});

test('automatic Skip checks inherited disabled state before selection and again at activation', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  for (const phase of ['selection','press']) {
    const {context, state, playerElement} = createHarness();
    vm.runInNewContext(source, context);
    const controller = context.__talonYoutubeAdSkipCreateController(context);
    const b = playerElement.appendChild(createControl({className:'ytp-skip-ad-button',
      onEvent:event => { if (event.type === 'mousedown') b.inheritedDisabled = true; },
      onClick:() => state.skipClicks++}));
    b.inheritedDisabled = phase === 'selection';
    state.skipCandidates = [b];
    controller.tick();
    assert.equal(state.skipClicks, 0, phase);
    controller.stop();
  }
});

test('YouTube ad skip accepts exact Skip only inside the player showing an ad', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state } = createHarness();
  state.skipShowing = false;
  state.shortPlayerSkipShowing = true;
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdSkipCreateController(context);
  controller.tick();
  assert.equal(state.skipClicks, 1);
  assert.equal(state.skipEvents.filter(type => type === 'click').length, 1);
});

test('YouTube ad skip ignores exact Skip outside the ad player or inside a different player', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  for (const outsidePlayer of [true, false]) {
    const { context, state, shortPlayerSkipButton } = createHarness();
    state.skipShowing = false;
    state.shortPlayerSkipShowing = true;
    shortPlayerSkipButton.parentElement = outsidePlayer
      ? null
      : createControl({ tagName: 'DIV', className: 'html5-video-player' });
    vm.runInNewContext(source, context);
    context.__talonYoutubeAdSkipCreateController(context).tick();
    assert.equal(state.skipClicks, 0, outsidePlayer ? 'outside player' : 'different player');
    assert.equal(state.skipEvents.length, 0);
  }
});

test('YouTube ad skip ignores Skip navigation and countdown text inside an ad player', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  for (const textContent of ['Skip navigation', 'Skip in 5', 'Skip intro']) {
    const { context, state, shortPlayerSkipButton } = createHarness();
    state.skipShowing = false;
    state.shortPlayerSkipShowing = true;
    shortPlayerSkipButton.textContent = textContent;
    vm.runInNewContext(source, context);
    context.__talonYoutubeAdSkipCreateController(context).tick();
    assert.equal(state.skipClicks, 0, textContent);
    assert.equal(state.skipEvents.length, 0);
  }
});

test('YouTube ad skip does not let matching noninteractive slots starve the real button', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  for (const textContent of ['', 'Skip in 5']) {
    const { context, state, playerElement } = createHarness();
    let realClicks = 0;
    let slotEvents = 0;
    const slot = createControl({ tagName: 'DIV', className: 'ytp-ad-skip-button-slot', textContent, onEvent: () => { slotEvents += 1; } });
    const button = createControl({ className: 'ytp-ad-skip-button-modern', textContent: 'Skip', onEvent: event => { if (event.type === 'click') realClicks += 1; } });
    state.skipCandidates = [playerElement.appendChild(slot), playerElement.appendChild(button)];
    vm.runInNewContext(source, context);
    context.__talonYoutubeAdSkipCreateController(context).tick();
    assert.equal(realClicks, 1, textContent || 'empty slot');
    assert.equal(slotEvents, 0);
  }
});

test('YouTube ad skip chooses the actionable child when a wrapper starts with hidden or disabled controls', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  for (const unavailable of ['hidden', 'disabled']) {
    const { context, state, playerElement } = createHarness();
    let unavailableEvents = 0;
    let visibleClicks = 0;
    let wrapperEvents = 0;
    const wrapper = createControl({ tagName: 'DIV', className: 'ytp-ad-skip-button-container', onEvent: () => { wrapperEvents += 1; } });
    wrapper.appendChild(createControl({ [unavailable]: true, textContent: 'Skip in 5', onEvent: () => { unavailableEvents += 1; } }));
    wrapper.appendChild(createControl({ textContent: 'Skip', onEvent: event => { if (event.type === 'click') visibleClicks += 1; } }));
    state.skipCandidates = [playerElement.appendChild(wrapper)];
    state.fallbackCandidates = wrapper.children;
    vm.runInNewContext(source, context);
    context.__talonYoutubeAdSkipCreateController(context).tick();
    assert.equal(visibleClicks, 1, unavailable);
    assert.equal(unavailableEvents, 0, unavailable);
    assert.equal(wrapperEvents, 0);
  }
});

test('YouTube ad skip dispatches one click for a wrapper and child matched together', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, playerElement } = createHarness();
  let clicks = 0;
  const wrapper = createControl({ tagName: 'DIV', className: 'ytp-ad-skip-button-container' });
  const button = wrapper.appendChild(createControl({ className: 'ytp-ad-skip-button-modern', textContent: 'Skip', onEvent: event => { if (event.type === 'click') clicks += 1; } }));
  state.skipCandidates = [playerElement.appendChild(wrapper), button];
  vm.runInNewContext(source, context);
  context.__talonYoutubeAdSkipCreateController(context).tick();
  assert.equal(clicks, 1);
});

test('YouTube ad skip preserves legacy roleless native skip controls', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, playerElement } = createHarness();
  let clicks = 0;
  state.skipCandidates = [createControl({ tagName: 'DIV', className: 'ytp-ad-skip-button', textContent: 'Skip', onEvent: event => { if (event.type === 'click') clicks += 1; } })];
  playerElement.appendChild(state.skipCandidates[0]);
  vm.runInNewContext(source, context);
  context.__talonYoutubeAdSkipCreateController(context).tick();
  assert.equal(clicks, 1);
});

test('YouTube ad skip ignores non-ad skip navigation controls', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video } = createHarness();
  state.adShowing = false;
  state.skipShowing = false;
  state.navigationSkipShowing = true;
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdSkipCreateController(context);
  assert.equal(controller.tick(), false);
  assert.equal(state.skipClicks, 0);
  assert.equal(state.skipEvents.length, 0);
  assert.equal(video.muted, false);
  assert.equal(video.playbackRate, 1);
});

test('YouTube ad skip does not seek the player and trigger short-video restart loops', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video } = createHarness();
  video.duration = 45;
  video.currentTime = 0;
  state.skipShowing = false;
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdSkipCreateController(context);
  assert.equal(controller.tick(), true);
  assert.equal(video.currentTime, 0);

  video.currentTime = 0;
  assert.equal(controller.tick(), true);
  assert.equal(video.currentTime, 0);
  assert.equal(state.skipClicks, 0);
  assert.equal(video.playbackRate, 16);
});

test('YouTube ad skip avoids broad document mutation work and coalesces player churn', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state } = createHarness();
  state.skipShowing = false;
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdSkipCreateController(context);
  await controller.start();
  assert.equal(state.observerOptions, null);
  assert.equal(state.observerCallback, null);
  assert.equal(state.playerObserverOptions.attributes, true);
  assert.equal(Array.from(state.playerObserverOptions.attributeFilter).join(','), 'class');

  state.skipClicks = 0;
  state.playerObserverCallback();
  state.playerObserverCallback();

  assert.equal(state.timeoutCallbacks.length, 1);
  assert.equal(state.skipClicks, 0);

  state.timeoutCallbacks.shift()();
  assert.equal(state.skipClicks, 0);
});

test('YouTube ad skip hides interruption notices added by YouTube before the next full scan', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, interruptionToast, state } = createHarness();
  state.adShowing = false;
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdSkipCreateController(context);
  await controller.start();
  state.hiddenInterruptions = 0;
  state.skipShowing = false;

  assert.equal(controller.suppressInterruptionNoticeNodes([{
    addedNodes: [interruptionToast],
  }]), true);
  assert.equal(interruptionToast.hidden, true);
  assert.equal(state.hiddenInterruptions > 0, true);
});

test('notice suppression leaves a shared popup visible and releases a reused toast', async () => {
  const {context, state, interruptionToast} = createHarness();
  const wrapper = { ...interruptionToast, tagName: 'YTD-POPUP-CONTAINER',
    querySelector: () => interruptionToast, querySelectorAll: () => [interruptionToast] };
  const query = context.document.querySelectorAll.bind(context.document);
  context.document.querySelectorAll = selector => selector.includes('tp-yt-paper-toast')
    ? [wrapper, interruptionToast] : query(selector);
  vm.runInNewContext(await readSource('js/scripting/youtube-ad-skip.js'), context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  state.adShowing = false;
  controller.tick();
  assert.equal(wrapper.hidden, false);
  assert.equal(interruptionToast.hidden, true);
  interruptionToast.textContent = 'Saved to Watch later';
  controller.tick();
  assert.equal(interruptionToast.hidden, false);
});

test('YouTube ad skip suppresses only the matching interruptions notice', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video } = createHarness();
  state.adShowing = false;
  state.skipShowing = false;
  state.interruptionShowing = true;
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdSkipCreateController(context);
  assert.equal(controller.tick(), true);
  assert.equal(state.hiddenInterruptions > 0, true);
  assert.equal(video.muted, false);
  assert.equal(video.playbackRate, 1);
});

test('YouTube ad skip is Talon-owned runtime without remote code or page-script injection', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');

  assert.match(source, /talonYoutubeAdSkip/);
  assert.match(source, /youtubeAdSkip/);
  assert.match(source, /TalonBreakageGuard/);
  assert.match(source, /nocookie/);
  assert.doesNotMatch(source, /chrome\.runtime|browser\.runtime/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /\bXMLHttpRequest\b/);
  assert.doesNotMatch(source, /createElement\(['"]script['"]\)/);
  assert.doesNotMatch(source, /runtime\.getURL/);
  assert.doesNotMatch(source, /currentTime\s*=/);
  assert.match(source, /dispatchSkipActivationEvents/);
  assert.match(source, /MouseEvent/);
  assert.match(source, /\.click\(\)/);
  assert.match(source, /ytd-ad-slot-renderer/);
  assert.doesNotMatch(source, /analytics|posthog/i);
});

test('uBO parity registration excludes YouTube scriptlets and keeps Talon lane separate', async () => {
  const managerSource = await readSource('js/scripting-manager.js');
  const ownershipSource = await readSource('scripts/ubol-source-ownership.json');

  assert.match(managerSource, /const TALON_YOUTUBE_AD_SKIP_ID = 'talon-youtube-ad-skip';/);
  assert.match(managerSource, /const TALON_YOUTUBE_AD_SKIP_PATH = '\/js\/scripting\/youtube-ad-skip\.js';/);
  assert.match(managerSource, /const TALON_YOUTUBE_PLAYER_GUARD_ID = 'talon-youtube-player-guard';/);
  assert.match(managerSource, /const TALON_YOUTUBE_PLAYER_GUARD_PATH = '\/js\/scripting\/youtube-player-guard\.js';/);
  assert.match(managerSource, /function registerYouTubePlayerGuard\(context\)/);
  assert.match(managerSource, /registerYouTubePlayerGuard\(context\)/);
  assert.match(managerSource, /world: 'MAIN'/);
  assert.match(managerSource, /getYouTubeRegistrationScopes/);
  assert.match(managerSource, /const getScriptletExcludedHostnames = \( \) => YOUTUBE_AD_SKIP_HOSTNAMES;/);
  assert.match(managerSource, /function registerYouTubeAdSkip\(context\)/);
  assert.match(managerSource, /registerYouTubeAdSkip\(context\)/);
  assert.match(managerSource, /excludeMatches\.push\(\.\.\.ut\.matchesFromHostnames\(scriptletExcludedHostnames\)\)/);
  assert.match(managerSource, /targetHostnames = ut\.subtractHostnameIters\(\s*targetHostnames,\s*scriptletExcludedHostnames\s*\);/);
  assert.match(ownershipSource, /"js\/scripting\/youtube-ad-skip\.js"/);
  assert.match(ownershipSource, /"js\/scripting\/youtube-player-guard\.js"/);
});


async function reviewPlayback() {
  const h = createHarness();
  const { context, state, video, playerElement } = h;
  const requests = [];
  const event = { addListener() {}, removeListener() {} };
  context.chrome = { storage: { onChanged: event }, runtime: {
    onMessage: event, sendMessage: async msg => { requests.push(msg.action); return {}; },
  } };
  context.top = context;
  context.innerWidth = 1200;
  context.innerHeight = 800;
  context.URLSearchParams = URLSearchParams;
  context.location = new URL('https:' + '//www.youtube.com/watch?v=fixture');
  const find = context.document.getElementById;
  context.document.getElementById = id => id === 'movie_player' ? playerElement : find(id);
  Object.assign(playerElement, { clientWidth: 640, clientHeight: 360,
    getBoundingClientRect: () => ({ top: 10, right: 650 }) });
  video.readyState = 4;
  state.skipShowing = false;
  vm.runInNewContext(await readSource('js/scripting/youtube-review.js'), context);
  vm.runInNewContext(await readSource('js/scripting/youtube-ad-skip.js'), context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  return { ...h, requests, controller };
}

test('an early ad class cannot boost the ongoing watch video before the media switch', async () => {
  const {controller, state, video, requests} = await reviewPlayback();
  state.adShowing = false;
  Object.assign(video, {currentTime: 90, currentSrc: 'movie', playbackRate: 1.25});
  controller.tick();
  video.currentTime += 0.6;
  controller.tick();
  state.adShowing = true;
  for (let i = 0; i < 4; i++) {
    video.currentTime += 0.6;
    controller.tick();
    assert.equal(video.playbackRate, 1.25);
    assert.equal(video.muted, false);
  }
  assert.deepEqual(requests, []);
  Object.assign(video, {currentTime: 0, currentSrc: 'ad'});
  controller.tick();
  assert.equal(video.playbackRate, 16);
  assert.equal(video.muted, true);
  state.adShowing = false;
  controller.tick();
  assert.equal(video.playbackRate, 1.25);
  assert.equal(video.muted, false);
  controller.stop();
});

test('an opening ad clock on a longer movie cannot accelerate the first unsampled second', async () => {
  for (const sampled of [false, true]) {
    const {controller, state, video, playerElement, requests} = await reviewPlayback();
    Object.assign(video, {currentTime:0.2, currentSrc:'movie', duration:300});
    state.adShowing = false;
    if (sampled) controller.tick();
    state.adShowing = true;
    playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-badge', textContent:'Ad 1 of 1'}));
    playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-duration-remaining', textContent:'0:08'}));
    for (const time of [0.23, 0.75, 1.4]) {
      video.currentTime = time;
      controller.tick();
      assert.equal(video.playbackRate, 1);
      assert.equal(video.muted, false);
    }
    assert.deepEqual(requests, []);
    Object.assign(video, {currentSrc:'real-ad', currentTime:0.1, duration:8});
    controller.tick();
    assert.equal(video.playbackRate, 16);
    controller.stop();
    assert.equal(video.playbackRate, 1);
  }
});

test('a clockless paired pre-roll can recover from a late label without boosting an established movie', async () => {
  for (const kind of ['pair','preview','single','long','rewound','established','frozen','conflicting','class only','blink']) {
    const {controller, state, video, playerElement} = await reviewPlayback();
    state.adShowing = false;
    Object.assign(video, {currentSrc:'opening', currentTime:kind === 'rewound' ? 32 : 0.1,
      duration:kind === 'long' ? 300 : 45});
    controller.tick();
    if (kind === 'established') {
      video.currentTime = 0.4;
      controller.tick();
    }
    state.adShowing = true;
    video.currentTime = 0.55;
    const label = kind === 'single' ? 'Ad 1 of 1' : kind === 'preview' ? 'Sponsored' : 'Ad 1 of 2';
    const badge = playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-badge', textContent:label}));
    if (kind === 'class only') badge.hidden = true;
    if (kind === 'preview') playerElement.appendChild(createControl({tagName:'SPAN',className:'ytp-ad-preview-container'}));
    if (kind === 'conflicting') playerElement.appendChild(createControl({tagName:'SPAN',className:'ytp-ad-duration-remaining',textContent:'0:50'}));
    controller.tick();
    assert.equal(video.playbackRate, 1, kind);
    if (kind === 'blink') {
      state.adShowing = false;
      badge.hidden = true;
      video.currentTime = 0.65;
      controller.tick();
      state.adShowing = true;
      badge.hidden = false;
    }
    if (kind !== 'frozen') video.currentTime = 0.9;
    controller.tick();
    const confirmed = kind === 'pair' || kind === 'preview';
    assert.equal(video.playbackRate, confirmed ? 16 : 1, kind);
    assert.equal(video.muted, confirmed, kind);
    controller.stop();
    assert.equal(video.playbackRate, 1);
    assert.equal(video.muted, false);
  }
});

test('an opening countdown matching the movie must advance or switch media before acceleration', async () => {
  for (const [duration, start, handoff] of [[30, 0.1, true], [32, 1.6, true], [30, 0.1, false]]) {
    const {controller, state, video, playerElement} = await reviewPlayback();
    state.adShowing = false;
    Object.assign(video, {currentTime:start, currentSrc:'opening', duration});
    controller.tick();
    state.adShowing = true;
    playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-badge', textContent:'Ad 1 of 1'}));
    const timer = playerElement.appendChild(createControl({tagName:'SPAN',
      className:'ytp-ad-duration-remaining', textContent:'0:30'}));
    for (const elapsed of [0.05, 0.5, 0.9]) {
      video.currentTime = start + elapsed;
      controller.tick();
      assert.equal(video.playbackRate, 1);
      assert.equal(video.muted, false);
    }
    if (handoff) Object.assign(video, {currentSrc:'actual-ad', currentTime:0.1, duration:30});
    else {
      video.currentTime = start + 1.1;
      timer.textContent = '0:29';
    }
    controller.tick();
    assert.equal(video.playbackRate, 16);
    controller.stop();
    assert.equal(video.playbackRate, 1);
    assert.equal(video.muted, false);
  }
});

test('a long first ad with a late label needs a moving clock matching the media', async () => {
  for (const [duration, first, next, confirmed] of [
    [121, '2:01', '2:00', true], [180, '3:00', '2:59', true],
    [180, '3:00', '3:00', false], [300, '0:08', '0:07', false],
    [180, '2:59', '2:57', false],
  ]) {
    const {controller, state, video, playerElement} = await reviewPlayback();
    state.adShowing = false;
    Object.assign(video, {currentTime:0.1, currentSrc:'opening', duration});
    controller.tick();
    state.adShowing = true;
    playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-badge', textContent:'Ad 1 of 1'}));
    const timer = playerElement.appendChild(createControl({tagName:'SPAN',
      className:'ytp-ad-duration-remaining', textContent:first}));
    video.currentTime = 0.3;
    controller.tick();
    assert.equal(video.playbackRate, 1);
    assert.equal(video.muted, false);
    video.currentTime = 1.35;
    timer.textContent = next;
    controller.tick();
    assert.equal(video.playbackRate, confirmed ? 16 : 1, first + ' to ' + next);
    assert.equal(video.muted, confirmed);
    controller.stop();
    assert.equal(video.playbackRate, 1);
    assert.equal(video.muted, false);
  }
});

test('a countdown longer than the opening movie waits for the actual pre-roll', async () => {
  for (const sampled of [false, true]) {
    const {controller, state, video, playerElement} = await reviewPlayback();
    Object.assign(video, {currentTime:0.1, currentSrc:'movie', duration:20});
    state.adShowing = false;
    if (sampled) controller.tick();
    state.adShowing = true;
    playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-badge', textContent:'Ad 1 of 1'}));
    playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-duration-remaining', textContent:'0:30'}));
    for (const time of [0.16, 0.8, 1.2]) {
      video.currentTime = time;
      controller.tick();
      assert.equal(video.playbackRate, 1);
      assert.equal(video.muted, false);
    }
    Object.assign(video, {currentSrc:'pre-roll', currentTime:0.1, duration:30});
    controller.tick();
    assert.equal(video.playbackRate, 16);
    controller.stop();
    assert.equal(video.playbackRate, 1);
  }
});

test('an early ad signal with a missing or delayed clock leaves the program untouched', async () => {
  for (const kind of ['class', 'badge', 'late clock', 'sampled short']) {
    const {controller, state, video, playerElement, requests} = await reviewPlayback();
    Object.assign(video, {currentTime:0.2, currentSrc:'movie', duration:kind === 'sampled short' ? 45 : 300});
    state.adShowing = false;
    if (kind === 'sampled short') controller.tick();
    state.adShowing = true;
    if (kind !== 'class') playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-badge', textContent:'Ad 1 of 1'}));
    for (const time of [0.23, 0.75, 1.4]) {
      if (kind === 'late clock' && time === 0.75) {
        playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-duration-remaining', textContent:'0:08'}));
      }
      video.currentTime = time;
      controller.tick();
      assert.equal(video.playbackRate, 1, kind);
      assert.equal(video.muted, false);
    }
    assert.deepEqual(requests, []);
    Object.assign(video, {currentSrc:'real-ad', currentTime:0.1, duration:8});
    controller.tick();
    assert.equal(video.playbackRate, 16);
    controller.stop();
    assert.equal(video.playbackRate, 1);
  }
});

test('a frozen startup countdown cannot accelerate a short movie before the ad loads', async () => {
  for (const clock of ['0:08', '0:45']) {
    const {controller, state, video, playerElement} = await reviewPlayback();
    state.adShowing = false;
    Object.assign(video, {currentTime:1.6, currentSrc:'movie', duration:90});
    controller.tick();
    state.adShowing = true;
    playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-badge', textContent:'Ad 1 of 1'}));
    const timer = playerElement.appendChild(createControl({tagName:'SPAN',
      className:'ytp-ad-duration-remaining', textContent:clock}));
    for (const time of [1.6, 2.1, 3.2]) {
      video.currentTime = time;
      controller.tick();
      assert.equal(video.playbackRate, 1, clock);
      assert.equal(video.muted, false, clock);
    }
    Object.assign(video, {currentTime:0.1, currentSrc:'actual-ad', duration:8});
    timer.textContent = '0:08';
    controller.tick();
    assert.equal(video.playbackRate, 16);
    controller.stop();
    assert.equal(video.playbackRate, 1);
    assert.equal(video.muted, false);
  }
});

test('late first ad evidence can identify a new clip without speeding up the movie', async () => {
  for (const kind of ['midroll','startup','long movie','rewind','class only','wrong clock','old source']) {
    const {controller, state, video, playerElement} = await reviewPlayback();
    state.adShowing = false;
    if (kind !== 'startup') {
      Object.assign(video, {currentTime:90, duration:300, currentSrc:'movie'});
      controller.tick();
    }
    if (kind !== 'long movie') {
      Object.assign(video, {currentTime:1.6, currentSrc:kind === 'rewind' ? 'movie' : 'clip',
        duration:kind === 'startup' ? 90 : 8});
      controller.tick();
    }
    if (kind === 'old source') {
      Object.assign(video, {currentTime:1.7, currentSrc:'movie', duration:8});
      controller.tick();
    }
    state.adShowing = true;
    let clock;
    if (kind !== 'class only') {
      playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-badge', textContent:'Ad 1 of 1'}));
      clock = playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-duration-remaining',
        textContent:kind === 'startup' ? '0:45' : kind === 'wrong clock' ? '0:25' : '0:07'}));
    }
    controller.tick();
    video.currentTime += 0.5;
    if (kind === 'startup') clock.textContent = '0:44';
    controller.tick();
    const ad = kind === 'midroll' || kind === 'startup';
    assert.equal(video.playbackRate, ad ? 16 : 1, kind);
    assert.equal(video.muted, ad, kind);
    controller.stop();
    assert.equal(video.playbackRate, 1);
    assert.equal(video.muted, false);
  }
});

test('localized ad positions advance only with an independent media change', async () => {
  const {context} = createHarness();
  vm.runInNewContext(await readSource('js/scripting/youtube-skip-controls.js'), context);
  const {ordinal, nextPodSignal} = context.TalonYoutubePlayback;
  const video = {currentSrc:'ad-one', currentTime:1, readyState:4};
  const previous = {video, src:'ad-one', lastPosition:1, index:1, total:2};
  for (const separator of ['di', 'van', 'av', 'af', 'of', 'von', 'sur', 'de', '/']) {
    const position = {...ordinal('2 ' + separator + ' 2'), knownBadge:true};
    video.currentSrc = 'ad-one';
    assert.equal(nextPodSignal(previous, position, video), false);
    video.currentSrc = 'ad-two';
    assert.equal(nextPodSignal(previous, position, video), true, separator);
  }
  for (const label of ['2개 중 1', '2 本中 1 本目']) {
    assert.deepEqual({...ordinal(label)}, {index:1, total:2});
  }
  for (const label of ['3 di 2', '0 af 2', '2 advertising 2', '12:34', '2개 중 3']) {
    assert.equal(ordinal(label), null);
  }
});

test('automatic review requires measured time saved even when the rate write succeeds', async () => {
  for (const readyState of [0, 4]) {
    const {context, state, controller, video, requests} = await reviewPlayback();
    let now = 10000;
    context.Date = {now:() => now};
    video.readyState = readyState;
    controller.tick();
    assert.equal(video.playbackRate, 16);
    now += 800;
    state.adShowing = false;
    controller.tick();
    video.readyState = 4;
    video.currentTime++;
    for (const callback of state.timeoutCallbacks) await callback();
    assert.deepEqual(requests, []);
  }
});

test('an unnumbered first ad cannot spend a review between ads', async () => {
  const {context, state, playerElement, controller, video, requests} = await reviewPlayback();
  let now = 10000;
  context.Date = {now:() => now};
  const timers = new Map();
  context.setTimeout = (callback, ms) => { timers.set(ms, callback); return ms; };
  context.clearTimeout = ms => timers.delete(ms);
  for (const position of [1, 2]) {
    state.adShowing = true;
    video.currentSrc = 'ad-' + position;
    state.skipCandidates = [playerElement.appendChild(createControl({className:'ytp-skip-ad-button',
      onClick() { state.adShowing = false; state.skipCandidates = []; video.currentSrc = 'content'; }}))];
    controller.tick();
    assert.deepEqual([...timers.keys()], [2200]);
    assert.deepEqual(requests, []);
    now += 1800;
    video.currentTime += 1.8;
  }
  await timers.get(2200)();
  assert.deepEqual(requests, ['skip']);
});

test('known pairs delay review until the next ad has a chance to arrive', async () => {
  const {context, state, playerElement, controller, video, requests} = await reviewPlayback();
  const badge = playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-pod-position',
    textContent:'1 of 2'}));
  let now = 10000;
  context.Date = {now:() => now};
  const timers = new Map();
  context.setTimeout = (callback, ms) => { timers.set(ms, callback); return ms; };
  context.clearTimeout = ms => timers.delete(ms);
  for (const position of [1, 2]) {
    state.adShowing = true;
    badge.textContent = position + ' of 2';
    video.currentSrc = 'ad-' + position;
    state.skipCandidates = [playerElement.appendChild(createControl({className:'ytp-skip-ad-button',
      onClick() { state.adShowing = false; state.skipCandidates = []; video.currentSrc = 'content'; }}))];
    controller.tick();
    assert.deepEqual([...timers.keys()], [position === 1 ? 2200 : 1000]);
    now += 1650;
    video.currentTime += 1.65;
  }
  await timers.get(1000)();
  assert.deepEqual(requests, ['skip']);
});

test('a secondary native listener can fall back to the DOM only on an eligible retry', async () => {
  const {context, state, playerElement} = createHarness();
  let now = 10000, native = 0, ordinary = 0;
  context.Date = {now:() => now};
  context.CustomEvent = class { constructor(type) { this.type = type; } };
  const button = playerElement.appendChild(createControl({className:'ytp-skip-ad-button',
    onClick() { ordinary++; state.adShowing = false; state.skipCandidates = []; }}));
  button.dispatchEvent = event => {
    if (event.type !== 'talon-youtube-native-skip') return true;
    native++;
    return false;
  };
  state.skipCandidates = [button];
  vm.runInNewContext(await readSource('js/scripting/youtube-ad-skip.js'),context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  controller.tick();
  assert.deepEqual([native, ordinary], [1, 0]);
  now += 1000;
  controller.tick();
  now += 500;
  controller.tick();
  now += 1500;
  controller.tick();
  assert.deepEqual([native, ordinary], [1, 1]);
});

test('an ignored automatic click near the natural end cannot trigger a review', async () => {
  const {context, state, video, controller, requests} = await reviewPlayback();
  let now = 2000;
  context.Date = {now:() => now};
  state.skipShowing = true;
  video.currentTime = video.duration - 0.6;
  controller.tick();
  assert.equal(state.skipClicks, 1);
  now += 600;
  state.adShowing = state.skipShowing = false;
  video.currentTime = 0;
  controller.tick();
  video.currentTime++;
  for (const callback of state.timeoutCallbacks) await callback();
  assert.deepEqual(requests, []);
});

test('replacement media regains normal playback before the next polling tick', async () => {
  for (const type of ['emptied', 'loadstart']) {
    const {video, controller} = await reviewPlayback();
    const handlers = new Map();
    video.addEventListener = (type, fn) => handlers.set(type, fn);
    video.removeEventListener = (type, fn) => {
      if (handlers.get(type) === fn) handlers.delete(type);
    };
    Object.assign(video, {currentSrc:'ad', playbackRate:1.25});
    controller.tick();
    controller.tick();
    assert.equal(video.playbackRate, 16);
    video.currentSrc = 'content';
    handlers.get(type)?.({type, currentTarget:video});
    assert.equal(video.playbackRate, 1.25);
    assert.equal(video.muted, false);
    assert.equal(handlers.size, 0);
    controller.tick();
    assert.equal(video.playbackRate, 1.25);
    controller.stop();
  }
});

test('an inline countdown cannot gain more time on a retry', async () => {
  const {context} = createHarness();
  vm.runInNewContext(await readSource('js/scripting/youtube-skip-controls.js'), context);
  const {clickDeadline} = context.TalonYoutubePlayback;
  const video = {duration:95, currentTime:4, playbackRate:1};
  const stream = {};
  assert.equal(clickDeadline(video, 1000, stream, {seconds:3}), 3000);
  assert.equal(clickDeadline(video, 2300, stream, {seconds:3}), 3000);
  assert.equal(clickDeadline(video, 2400, stream, {seconds:null}), 3000);
  assert.equal(clickDeadline(video, 2400, {}, {seconds:7}), 4600);
});

test('a stale class or badge on a reused watch player cannot accelerate the next video', async () => {
  for (const marker of ['class','badge','both','fresh']) {
    const {context, state, video, playerElement, controller} = await reviewPlayback();
    video.currentSrc = 'ad';
    if (marker === 'badge' || marker === 'both') {
      playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-badge', textContent:'Ad 1 of 1'}));
    }
    controller.tick();
    assert.equal(video.playbackRate, 16);
    if (marker === 'badge' || marker === 'fresh') {
      state.adShowing = false;
      controller.tick();
    }
    context.location.search = '?v=next';
    state.adShowing = marker !== 'badge';
    video.currentSrc = 'next';
    video.currentTime = 0;
    controller.tick();
    video.currentTime = 1;
    controller.tick();
    assert.equal(video.playbackRate, marker === 'fresh' ? 16 : 1, marker);
    assert.equal(video.muted, marker === 'fresh', marker);
    controller.stop();
  }
});

test('a new button on an unnumbered second stream gets one retry only while the ad advances', async () => {
  for (const scenario of ['ready','stalled','replaced','expired','hidden','gap','navigation','paused']) {
    const {context, state, playerElement: player, video, controller} = await reviewPlayback();
    let now = 10000, clicks = 0;
    context.Date = {now: () => now};
    video.currentSrc = 'first';
    const first = player.appendChild(createControl({className:'ytp-skip-ad-button',onClick() {
      first.isConnected = false;
      video.currentSrc = 'second';
      video.currentTime = 0;
      state.skipCandidates = [];
    }}));
    state.skipCandidates = [first];
    controller.tick();
    now += 1300;
    video.currentTime = 1.3;
    const second = player.appendChild(createControl({className:'ytp-skip-ad-button',onClick:() => clicks++}));
    state.skipCandidates = [second];
    controller.tick();
    assert.equal(clicks, 1, scenario);
    now += 400;
    if (scenario === 'hidden') second.hidden = true;
    if (scenario === 'gap') state.adShowing = false;
    if (scenario === 'navigation') context.location.search = '?v=different';
    if (scenario === 'replaced') video.currentSrc = 'content';
    if (scenario === 'paused') video.paused = true;
    controller.tick();
    if (scenario === 'gap') state.adShowing = true;
    now += scenario === 'expired' ? 4500 : 750;
    if (scenario !== 'stalled') video.currentTime += 1.15;
    controller.tick();
    now += 1200;
    if (scenario !== 'stalled') video.currentTime += 1.2;
    controller.tick();
    assert.equal(clicks, scenario === 'ready' ? 2 : 1, scenario);
    assert.equal(video.playbackRate, 1);
    assert.equal(video.muted, false);
    controller.stop();
  }
});

test('a carried marker needs a clean gap and fresh ad evidence before a new pre-roll', async () => {
  for (const kind of ['ad','same content','no badge','no clock','old badge','no gap']) {
    const {context, state, playerElement: player, video, controller} = await reviewPlayback();
    let now = 10000;
    context.Date = {now: () => now};
    video.currentSrc = 'first';
    const old = player.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-badge', textContent:'Ad 1 of 1'}));
    controller.tick();
    context.location.search = '?v=another';
    video.currentSrc = 'watch';
    controller.tick();
    assert.equal(video.playbackRate, 1);
    if (kind !== 'no gap') {
      old.hidden = true;
      state.adShowing = false;
      controller.tick();
      now += 640;
    }
    state.adShowing = true;
    if (kind !== 'same content') video.currentSrc = 'second';
    if (kind === 'old badge') old.hidden = false;
    else if (kind !== 'no badge') player.appendChild(createControl({
      tagName:'SPAN', className:'ytp-ad-badge', textContent:'Ad 1 of 1'}));
    if (kind !== 'no clock') player.appendChild(createControl({
      tagName:'SPAN', className:'ytp-ad-duration-remaining', textContent:'0:30'}));
    controller.tick();
    assert.equal(video.playbackRate, kind === 'ad' ? 16 : 1, kind);
    assert.equal(video.muted, kind === 'ad', kind);
    controller.stop();
  }
});

test('a preview cannot claim the watch player’s first click or impose its own cooldown', async () => {
  for (const delayed of [false, true]) {
    const {context, state, playerElement, controller, video} = await reviewPlayback();
    let now = 4000;
    context.Date = {now: () => now};
    const preview = createControl({tagName:'DIV', className:'html5-video-player ad-showing'});
    let secondary = 0;
    const other = preview.appendChild(createControl({className:'ytp-skip-ad-button', onClick: () => secondary++}));
    const main = playerElement.querySelector('.ytp-ad-skip-button-modern');
    const query = context.document.querySelectorAll.bind(context.document);
    context.document.querySelectorAll = selector => selector.includes('.ad-showing')
      ? [preview, ...query(selector)] : query(selector);
    if (delayed) {
      state.skipCandidates = [other];
      controller.tick();
      assert.equal(secondary, 1);
      now += 100;
    }
    state.skipCandidates = [other, main];
    controller.tick();
    assert.equal(state.skipClicks, 1);
    assert.equal(secondary, delayed ? 1 : 0);
    assert.equal(video.playbackRate, 1);
    now += 300;
    controller.tick();
    assert.equal(state.skipClicks, 1);
    assert.equal(video.playbackRate, 1);
    controller.stop();
  }
});

test('a last-second automatic skip needs measured progress on the original media', async () => {
  for (const kind of ['hidden','delayed','natural','changed source','large seek','late seek','stalled']) {
    const {context, state, playerElement, video, controller, requests} = await reviewPlayback();
    let now = 2000;
    context.Date = {now: () => now};
    video.currentSrc = 'inline';
    playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-duration-remaining', textContent:'0:01'}));
    const button = playerElement.appendChild(createControl({className:'ytp-skip-ad-button'}));
    state.skipCandidates = [button];
    controller.tick();
    now += kind === 'late seek' ? 1100 : 90;
    state.adShowing = false;
    state.skipCandidates = [];
    if (kind === 'hidden') button.hidden = true;
    else button.isConnected = false;
    if (kind === 'changed source') video.currentSrc = 'content';
    video.currentTime += kind === 'natural' ? 0.09 : kind === 'large seek' ? 8 : kind === 'late seek' ? 1.8 : 0.7;
    controller.tick();
    if (kind !== 'stalled') video.currentTime++;
    for (const callback of state.timeoutCallbacks) await callback();
    assert.deepEqual(requests, ['hidden','delayed'].includes(kind) ? ['skip'] : [], kind);
    controller.stop();
  }
});

test('continuous video countdown bounds reviews and preserves a synchronous last-second skip', async () => {
  for (const works of [false, true]) {
    const {context, state, video, controller, playerElement, requests} = await reviewPlayback();
    let now = 2000;
    context.Date = {now:() => now};
    playerElement.appendChild(createControl({tagName:'SPAN', className:'ytp-ad-duration-remaining', textContent:'0:01'}));
    const end = () => {
      state.adShowing = false;
      state.skipCandidates = [];
      button.isConnected = false;
      video.currentTime = 2.7;
    };
    const button = playerElement.appendChild(createControl({className:'ytp-skip-ad-button',
      onClick: () => { if (works) end(); }}));
    state.skipCandidates = [button];
    controller.tick();
    if (!works) { now += 700; end(); controller.tick(); }
    video.currentTime++;
    for (const callback of state.timeoutCallbacks) await callback();
    assert.deepEqual(requests, works ? ['skip'] : []);
    controller.stop();
  }
});

test('automatic sponsored card review uses its own countdown even with a long video underneath', async () => {
  for (const outcome of ['early', 'natural', 'last second']) {
    const {context, state, video, controller, playerElement, requests} = await reviewPlayback();
    let now = 2000;
    context.Date = {now:() => now};
    state.adShowing = false;
    const panel = playerElement.appendChild(createControl({tagName:'DIV', attributes:{id:'video-interstitial-test'}}));
    panel.appendChild(createControl({tagName:'SPAN', attributes:{id:'timed-pie-countdown:test'},
      textContent:outcome === 'early' ? '5' : '1'}));
    const button = panel.appendChild(createControl({attributes:{id:'skip-button:test'}, textContent:'Skip',
      onClick() {
        if (outcome === 'last second') {
          panel.isConnected = false;
          state.skipCandidates = [];
        }
      }}));
    state.skipCandidates = [button];
    controller.tick();
    now += 250;
    state.skipCandidates = [];
    panel.isConnected = false;
    controller.tick();
    video.currentTime++;
    for (const callback of state.timeoutCallbacks) await callback();
    assert.deepEqual(requests, outcome === 'natural' ? [] : ['skip'], outcome);
  }
});

test('review eligibility follows the watch video across timestamps and fragments', async () => {
  for (const suffix of ['#comments', '&t=42', '&list=mix', '&v=other']) {
    const {context, state, video, controller, requests} = await reviewPlayback();
    controller.tick();
    video.currentTime += 2;
    state.adShowing = false;
    controller.tick();
    context.location.href += suffix;
    video.currentTime++;
    for (const callback of state.timeoutCallbacks) await callback();
    assert.deepEqual(requests, suffix === '&v=other' ? [] : ['skip'], suffix);
  }
});

test('YouTube review counts an immediate Skip or accelerated break once after real progress', async () => {
  for (const immediate of [false, true]) {
    const { state, video, controller, requests, playerElement } = await reviewPlayback();
    if (immediate) {
      const button = createControl({ className: 'ytp-ad-skip-button', onClick() {
        state.adShowing = false;
        state.skipCandidates = [];
      } });
      playerElement.appendChild(button);
      state.skipCandidates = [button];
    }
    controller.tick();
    if (!immediate) {
      assert.equal(video.playbackRate, 16);
      video.currentTime += 2;
      state.adShowing = false;
      controller.tick();
      state.adShowing = true;
      controller.tick();
      video.currentTime += 2;
      state.adShowing = false;
      controller.tick();
    }
    controller.tick();
    assert.equal(video.playbackRate, 1);
    assert.deepEqual(requests, []);
    video.currentTime += 1;
    for (const callback of state.timeoutCallbacks) await callback();
    controller.tick();
    assert.deepEqual(requests, ['skip']);
  }
});

test('an unrelated preview cannot delay the main player review or its playback restoration', async () => {
  for (const hidden of [true, false]) {
    const {context, state, controller, requests, video} = await reviewPlayback();
    const preview = createControl({tagName:'DIV', className:'html5-video-player ad-showing', hidden});
    const query = context.document.querySelectorAll.bind(context.document);
    context.document.querySelectorAll = selector => selector.includes('.ad-showing')
      ? [...query(selector), preview] : query(selector);
    controller.tick();
    video.currentTime += 2;
    state.adShowing = false;
    controller.tick();
    assert.equal(video.playbackRate, 1);
    video.currentTime++;
    for (const callback of state.timeoutCallbacks) await callback();
    assert.deepEqual(requests, ['skip']);
  }
});

test('YouTube review cancels pending work on interruption, live playback, hidden or changed videos', async () => {
  for (const change of [
    h => { h.context.document.fullscreenElement = h.playerElement; },
    h => { h.context.document.pictureInPictureElement = h.video; },
    h => { h.context.document.visibilityState = 'hidden'; },
    h => { h.context.location.pathname = '/shorts/fixture'; },
    h => { h.context.location.href += 'changed'; },
    h => { h.video.duration = Infinity; },
    h => { h.video.paused = true; },
    h => { h.video.seeking = true; },
    h => { h.video.currentTime -= 1; },
    h => { h.video.currentSrc = 'replacement'; },
    h => { h.state.adShowing = true; },
    h => { h.playerElement.clientHeight = 120; },
    h => { h.playerElement.getBoundingClientRect = () => ({ top: -500, right: 650 }); },
    h => h.controller.stop(),
  ]) {
    const h = await reviewPlayback();
    h.controller.tick();
    h.video.currentTime += 2;
    h.state.adShowing = false;
    h.controller.tick();
    assert.equal(h.state.timeoutCallbacks.length, 1);
    h.video.currentTime += 1;
    change(h);
    await h.state.timeoutCallbacks[0]();
    assert.deepEqual(h.requests, [], String(change));
  }
});

test('YouTube ad skip remains stopped after queued callbacks, navigation, and visibility changes', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, state, video } = createHarness();
  vm.runInNewContext(source, context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  await controller.start();
  controller.scheduleTick();
  const queued = state.timeoutCallbacks.slice();
  const listeners = state.listeners.slice();
  controller.stop();
  const clicks = state.skipClicks;
  for (const run of queued) run();
  for (const entry of listeners) (entry.handler || entry.callback)?.();
  assert.equal(controller.tick(), false);
  assert.equal(controller.isActive(), false);
  assert.equal(state.skipClicks, clicks);
  assert.equal(video.currentTime, 2);
  assert.equal(video.muted, false);
  assert.equal(video.playbackRate, 1);
  await controller.start();
  assert.equal(controller.isActive(), true);
});

test('YouTube ad skip stop invalidates a pending start and preserves newer user media choices', async () => {
  const source = await readSource('js/scripting/youtube-ad-skip.js');
  const { context, video } = createHarness();
  let ready;
  context.TalonBreakageGuard = { whenReady: () => new Promise(resolve => { ready = resolve; }), shouldRunSubsystem: () => true };
  vm.runInNewContext(source, context);
  const controller = context.__talonYoutubeAdSkipCreateController(context);
  const pending = controller.start();
  controller.stop(); ready();
  assert.equal((await pending).started, false);
  delete context.TalonBreakageGuard;
  await controller.start();
  video.muted = false; video.playbackRate = 1.5;
  controller.stop();
  assert.equal(video.muted, false);
  assert.equal(video.playbackRate, 1.5);
});

const matchesYouTubeScope = (scopes, host) => scopes.some(scope => {
  const accepts = pattern => {
    const root = pattern.slice(4, -2);
    return root.startsWith('*.')
      ? host === root.slice(2) || host.endsWith(root.slice(1))
      : host === root;
  };
  return scope.matches.some(accepts) && !scope.excludeMatches.some(accepts);
});

test('YouTube registration keeps parent opt-outs authoritative over enabled descendants', async () => {
  const { getYouTubeRegistrationScopes } = await import('../js/youtube-registration.js');
  const modes = { optimal: new Set(['all-urls']), none: new Set(['www.youtube.com']) };
  let scopes = getYouTubeRegistrationScopes(modes);
  assert.equal(matchesYouTubeScope(scopes, 'www.youtube.com'), false);
  assert.equal(matchesYouTubeScope(scopes, 'm.youtube.com'), true);
  assert.equal(matchesYouTubeScope(scopes, 'youtube-nocookie.com'), true);
  modes.optimal.add('embedded.www.youtube.com');
  scopes = getYouTubeRegistrationScopes(modes);
  assert.equal(matchesYouTubeScope(scopes, 'embedded.www.youtube.com'), false);
  assert.equal(matchesYouTubeScope(scopes, 'deep.embedded.www.youtube.com'), false);
  assert.equal(matchesYouTubeScope(scopes, 'other.www.youtube.com'), false);
  scopes = getYouTubeRegistrationScopes({ none: new Set(['all-urls']), basic: new Set(['m.youtube.com']) });
  assert.equal(matchesYouTubeScope(scopes, 'm.youtube.com'), true);
  assert.equal(matchesYouTubeScope(scopes, 'child.m.youtube.com'), true);
  assert.equal(matchesYouTubeScope(scopes, 'www.youtube.com'), false);
  assert.equal(matchesYouTubeScope(getYouTubeRegistrationScopes(modes, ['youtube.com']), 'embedded.www.youtube.com'), false);
});

test('YouTube registration follows BASIC fallback and only the authoritative all-urls sentinel', async () => {
  const { getYouTubeRegistrationScopes } = await import('../js/youtube-registration.js');
  for (const modes of [{}, { basic: ['all-urls'] }, { complete: ['all-urls'] }]) {
    const scopes = getYouTubeRegistrationScopes(modes);
    for (const host of ['youtube.com', 'www.youtube.com', 'deep.m.youtube.com', 'youtube-nocookie.com', 'www.youtube-nocookie.com']) {
      assert.equal(matchesYouTubeScope(scopes, host), true, host);
    }
    for (const host of ['example.com', 'notyoutube.com', 'youtube.com.example.com', 'notyoutube-nocookie.com']) {
      assert.equal(matchesYouTubeScope(scopes, host), false, host);
    }
  }
  assert.deepEqual(getYouTubeRegistrationScopes({ none: ['all-urls'], optimal: ['all-urls'] }), []);
  assert.deepEqual(getYouTubeRegistrationScopes({ none: ['*'] }), []);
  assert.equal(matchesYouTubeScope(getYouTubeRegistrationScopes({ none: ['all-urls', '*'], basic: ['m.youtube.com'] }), 'm.youtube.com'), true);
  assert.deepEqual(getYouTubeRegistrationScopes({ none: ['com'], complete: ['youtube.com'] }), []);
});

test('YouTube registration preserves exact entries when global sentinels skip ancestor walks', async () => {
  const { getYouTubeRegistrationScopes } = await import('../js/youtube-registration.js');
  const modes = {
    none: ['all-urls', 'www.youtube.com'],
    basic: ['youtube.com'],
  };
  let scopes = getYouTubeRegistrationScopes(modes);
  assert.equal(matchesYouTubeScope(scopes, 'youtube.com'), true);
  assert.equal(matchesYouTubeScope(scopes, 'www.youtube.com'), false);
  assert.equal(matchesYouTubeScope(scopes, 'child.www.youtube.com'), true);
  assert.equal(matchesYouTubeScope(scopes, 'youtube-nocookie.com'), false);
  scopes = getYouTubeRegistrationScopes({ none: ['all-urls'], basic: ['all-urls', 'm.youtube.com'] });
  assert.equal(matchesYouTubeScope(scopes, 'm.youtube.com'), true);
  assert.equal(matchesYouTubeScope(scopes, 'child.m.youtube.com'), false);
  assert.equal(matchesYouTubeScope(scopes, 'www.youtube.com'), false);
});

test('YouTube subsystem suppression dominates exact and descendant enabled scopes', async () => {
  const { getYouTubeRegistrationScopes } = await import('../js/youtube-registration.js');
  const modes = { none: ['all-urls', 'www.youtube.com'], basic: ['youtube.com', 'youtube-nocookie.com'] };
  const scopes = getYouTubeRegistrationScopes(modes, ['www.youtube.com', 'embedded.youtube-nocookie.com']);
  for (const host of ['www.youtube.com', 'child.www.youtube.com', 'embedded.youtube-nocookie.com', 'deep.embedded.youtube-nocookie.com']) {
    assert.equal(matchesYouTubeScope(scopes, host), false, host);
  }
  for (const host of ['m.youtube.com', 'youtube-nocookie.com', 'other.youtube-nocookie.com']) {
    assert.equal(matchesYouTubeScope(scopes, host), true, host);
  }
});


test('YouTube ad skip does not restart a legacy controller during update', async () => {
  const source = await fs.readFile(new URL('../js/scripting/youtube-ad-skip.js', import.meta.url), 'utf8');
  let refreshed = false;
  const context = vm.createContext({ TalonYoutubeAdSkipController: { refresh() { refreshed = true; } } });
  vm.runInContext(source, context);
  assert.equal(refreshed, false);
  assert.equal(context.TalonYoutubeAdSkipController.revision, undefined);
});
