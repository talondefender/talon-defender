import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { createYoutubeReviewHandler } from '../js/youtube-review-policy.js';
import { createDailySkip, localDay } from '../js/youtube-daily-skip.js';
import { CHROME_REVIEW_URL } from '../shared/links.js';

const readSource = relativePath =>
  fs.readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8');

const ENGLISH_FEEDBACK_MESSAGES = {
  youtubeAdFeedbackActiveTitle: 'Talon Defender is shortening this ad',
  youtubeAdFeedbackActiveDetail: 'Getting you back to your video faster.',
  youtubeAdFeedbackActiveAria: 'Talon Defender is shortening this YouTube ad and getting you back to your video faster.',
  youtubeAdFeedbackExpiredTitle: 'Talon Defender could skip ads like this',
  youtubeAdFeedbackExpiredDetail: 'Your protection is paused. Reactivate to skip annoying YouTube ads',
  youtubeAdFeedbackExpiredAria: 'Talon Defender could skip ads like this. Your protection is paused. Reactivate to skip annoying YouTube ads.',
  youtubeAdFeedbackRestoreButton: 'Restore Talon Defender',
  youtubeAdFeedbackRestoreAria: 'Restore Talon Defender (view plans)',
};

function readFeedbackCopy({ document, state }, mode) {
  const field = suffix => state.elements.find(element =>
    element.parentElement !== null && element.className === `talon-youtube-ad-feedback-${suffix}`
  );
  const prefix = mode === 'expired' ? 'Expired' : 'Active';
  return {
    [`youtubeAdFeedback${prefix}Title`]: field('title').textContent,
    [`youtubeAdFeedback${prefix}Detail`]: field('detail').textContent,
    [`youtubeAdFeedback${prefix}Aria`]: document.getElementById('talon-youtube-ad-feedback').getAttribute('aria-label'),
    youtubeAdFeedbackRestoreButton: field('cta').textContent,
    youtubeAdFeedbackRestoreAria: field('cta').getAttribute('aria-label'),
  };
}

function createHarness() {
  const state = {
    elements: [],
    listeners: [],
    playerShowing: true,
    timeoutEntries: [],
  };

  const createElement = tagName => {
    const attributes = new Map();
    const element = {
      tagName: String(tagName || '').toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      src: '',
      alt: '',
      children: [],
      parentElement: null,
      handlers: new Map(),
      addEventListener(name, handler) { this.handlers.set(name, handler); },
      appendChild(child) {
        child.remove?.();
        this.children.push(child);
        child.parentElement = this;
        return child;
      },
      append(child) {
        return this.appendChild(child);
      },
      setAttribute(name, value) {
        attributes.set(name, String(value));
      },
      getAttribute(name) {
        return attributes.get(name) ?? null;
      },
      remove() {
        const parent = this.parentElement;
        if ( parent ) {
          parent.children = parent.children.filter(child => child !== this);
        }
        this.parentElement = null;
      },
    };
    state.elements.push(element);
    return element;
  };

  const head = createElement('head');
  const documentElement = createElement('html');
  const player = createElement('div');
  player.className = 'html5-video-player';

  const document = {
    head,
    documentElement,
    createElement,
    getElementById(id) {
      return state.elements.find(element =>
        element.id === id && element.parentElement !== null
      ) || null;
    },
    querySelector(selector) {
      if ( selector === '.html5-video-player,#movie_player' ) {
        return state.playerShowing ? player : null;
      }
      return null;
    },
  };

  const context = {
    __talonYoutubeAdFeedbackTest: true,
    document,
    URL,
    chrome: {
      i18n: {
        getUILanguage: () => 'en-US',
      },
      runtime: {
        getURL: path => `chrome-extension://talon-test/${path}`,
        getManifest: () => ({ homepage_url: 'https://talondefender.com' }),
      },
    },
    addEventListener(name, handler, options) {
      state.listeners.push({ name, handler, options });
    },
    removeEventListener(name, handler) {
      state.listeners = state.listeners.filter(entry => entry.name !== name || entry.handler !== handler);
    },
    setTimeout(handler, delay) {
      const entry = {
        id: state.timeoutEntries.length + 1,
        handler,
        delay,
        cleared: false,
      };
      state.timeoutEntries.push(entry);
      return entry.id;
    },
    clearTimeout(id) {
      const entry = state.timeoutEntries.find(item => item.id === id);
      if ( entry ) { entry.cleared = true; }
    },
  };
  context.globalThis = context;
  return { context, document, player, state };
}

test('an upgraded document isolates its free action from the previous expired banner', async () => {
  const {context, document, player} = createHarness();
  context.TalonYoutubeFeedbackHandoff = true;
  const legacy = document.createElement('div');
  legacy.id = 'talon-youtube-ad-feedback';
  legacy.setAttribute('data-mode', 'expired');
  player.appendChild(legacy);
  vm.runInNewContext(await readSource('js/scripting/youtube-ad-feedback.js'), context);
  const controller = context.__talonYoutubeAdFeedbackCreateController(context);
  const show = () => controller.setActive(true, {mode:'expired', daily:{player, status:'ready'}});
  show();
  const card = document.getElementById('talon-youtube-ad-feedback-live');
  assert.equal(card.getAttribute('data-daily'), 'ready');
  assert.match(document.getElementById('talon-youtube-ad-feedback-live-style').textContent, /#talon-youtube-ad-feedback-live/);
  const guard = document.head.children.find(node => node.textContent?.includes('display: none !important'));
  assert.match(guard.textContent, /#talon-youtube-ad-feedback\[data-mode="expired"\]/);
  controller.stop();
  assert.equal(document.getElementById(card.id), null);
  assert.equal(guard.parentElement, document.head);
  show();
  assert.notEqual(document.getElementById(card.id), legacy);
  assert.equal(document.getElementById(legacy.id), legacy);
});

test('YouTube feedback shows a branded non-interactive message only while acceleration is active', async () => {
  const source = await readSource('js/scripting/youtube-ad-feedback.js');
  const { context, document, player, state } = createHarness();
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdFeedbackCreateController(context);
  assert.equal(controller.setActive(true), true);

  const overlay = document.getElementById('talon-youtube-ad-feedback');
  const style = document.getElementById('talon-youtube-ad-feedback-style');
  assert.ok(overlay);
  assert.ok(style);
  assert.equal(overlay.parentElement, player);
  assert.equal(overlay.getAttribute('data-state'), 'expanded');
  assert.equal(overlay.getAttribute('role'), 'status');
  assert.match(overlay.getAttribute('aria-label'), /Talon Defender is shortening/);
  assert.match(style.textContent, /pointer-events:\s*none/);
  assert.match(style.textContent, /top:\s*50%/);
  assert.match(style.textContent, /left:\s*50%/);
  assert.match(style.textContent, /translate\(-50%,\s*-50%\)/);
  assert.match(style.textContent, /max-width:\s*min\(520px/);
  assert.match(style.textContent, /width:\s*76px/);
  assert.match(style.textContent, /font-size:\s*22px/);
  assert.match(style.textContent, /prefers-reduced-motion/);

  const logo = state.elements.find(element =>
    element.className === 'talon-youtube-ad-feedback-logo'
  );
  const title = state.elements.find(element =>
    element.className === 'talon-youtube-ad-feedback-title'
  );
  assert.equal(
    logo.src,
    'chrome-extension://talon-test/icons/icon128.png'
  );
  assert.equal(title.textContent, 'Talon Defender is shortening this ad');
  assert.equal(state.elements.some(element => element.tagName === 'BUTTON'), false,
    'the transient ad status must not ask for a rating');
  assert.equal(state.timeoutEntries.length, 0);

  assert.equal(controller.setActive(false), true);
  assert.equal(document.getElementById('talon-youtube-ad-feedback'), null);
  assert.ok(document.getElementById('talon-youtube-ad-feedback-style'));
});

test('feedback follows the selected player and only the interactive card captures clicks', async () => {
  const {context, document, player} = createHarness();
  vm.runInNewContext(await readSource('js/scripting/youtube-ad-feedback.js'), context);
  const controller = context.__talonYoutubeAdFeedbackCreateController(context);
  const active = document.createElement('div');
  controller.setActive(true, {mode:'protected', player:active});
  controller.refresh();
  const card = document.getElementById('talon-youtube-ad-feedback');
  assert.equal(card.parentElement, active);
  let stopped = 0;
  const event = {stopPropagation() { stopped++; }};
  card.handlers.get('click')(event);
  assert.equal(stopped, 0);
  controller.setActive(true, {mode:'expired'});
  assert.equal(card.parentElement, player);
  const style = document.getElementById('talon-youtube-ad-feedback-style');
  assert.match(style.textContent, /\[data-mode="expired"\]\s*\{\s*pointer-events: auto/);
  for (const type of ['click', 'pointerdown', 'mouseup', 'touchend']) card.handlers.get(type)(event);
  assert.equal(stopped, 4);
});

test('YouTube feedback renders an expired CTA with campaign tracking and mode-safe cleanup', async () => {
  const source = await readSource('js/scripting/youtube-ad-feedback.js');
  const { context, document, state } = createHarness();
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdFeedbackCreateController(context);
  assert.equal(controller.setActive(true, { mode: 'expired' }), true);
  assert.equal(controller.getMode(), 'expired');

  const overlay = document.getElementById('talon-youtube-ad-feedback');
  assert.equal(overlay.getAttribute('data-mode'), 'expired');
  assert.equal(overlay.getAttribute('role'), 'region');
  assert.match(overlay.getAttribute('aria-label'), /protection is paused/i);

  const title = state.elements.find(element =>
    element.className === 'talon-youtube-ad-feedback-title'
  );
  const detail = state.elements.find(element =>
    element.className === 'talon-youtube-ad-feedback-detail'
  );
  const cta = state.elements.find(element =>
    element.className === 'talon-youtube-ad-feedback-cta'
  );
  assert.equal(title.textContent, 'Talon Defender could skip ads like this');
  assert.match(detail.textContent, /protection is paused/i);
  assert.equal(cta.textContent, 'Restore Talon Defender');
  assert.equal(cta.target, '_blank');
  assert.equal(cta.rel, 'noopener noreferrer');
  assert.equal(
    cta.href,
    'https://talondefender.com/en/trial-expired/?source=youtube_expired_overlay'
  );
  assert.match(
    document.getElementById('talon-youtube-ad-feedback-style').textContent,
    /talon-youtube-ad-feedback-cta[\s\S]*pointer-events:\s*auto/
  );
  assert.equal(overlay.getAttribute('data-state'), 'expanded');
  assert.equal(state.timeoutEntries.length, 0);

  controller.setActive(true, { mode: 'expired' });
  assert.equal(overlay.getAttribute('data-state'), 'expanded');
  assert.equal(state.timeoutEntries.length, 0);

  assert.equal(controller.setActive(false, { mode: 'protected' }), false);
  assert.ok(document.getElementById('talon-youtube-ad-feedback'));
  controller.stop({ mode: 'protected' });
  assert.ok(document.getElementById('talon-youtube-ad-feedback'));
  assert.ok(document.getElementById('talon-youtube-ad-feedback-style'));
  assert.equal(controller.setActive(false, { mode: 'expired' }), true);
  assert.equal(document.getElementById('talon-youtube-ad-feedback'), null);
});

test('YouTube feedback keeps one expanded overlay without resize timers', async () => {
  const source = await readSource('js/scripting/youtube-ad-feedback.js');
  const { context, document, player, state } = createHarness();
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdFeedbackCreateController(context);
  controller.setActive(true);
  controller.setActive(true);
  controller.setActive(true);
  assert.equal(
    player.children.filter(child => child.id === 'talon-youtube-ad-feedback').length,
    1
  );
  assert.equal(state.timeoutEntries.length, 0);
  assert.equal(
    document.getElementById('talon-youtube-ad-feedback').getAttribute('data-state'),
    'expanded'
  );
  controller.setActive(true);
  assert.equal(state.timeoutEntries.length, 0);
});

test('YouTube feedback waits for a player and cleans every owned node on stop', async () => {
  const source = await readSource('js/scripting/youtube-ad-feedback.js');
  const { context, document, state } = createHarness();
  state.playerShowing = false;
  vm.runInNewContext(source, context);

  const controller = context.__talonYoutubeAdFeedbackCreateController(context);
  assert.equal(controller.setActive(true), false);
  assert.equal(document.getElementById('talon-youtube-ad-feedback'), null);

  state.playerShowing = true;
  assert.equal(controller.setActive(true), true);
  assert.ok(document.getElementById('talon-youtube-ad-feedback'));
  assert.ok(document.getElementById('talon-youtube-ad-feedback-style'));

  controller.stop();
  assert.equal(controller.isActive(), false);
  assert.equal(document.getElementById('talon-youtube-ad-feedback'), null);
  assert.equal(document.getElementById('talon-youtube-ad-feedback-style'), null);
  assert.equal(state.listeners.some(entry => entry.name === 'pagehide'), false);
});

test('YouTube feedback keeps its expanded state after stop, restart and mode changes', async () => {
  const source = await readSource('js/scripting/youtube-ad-feedback.js');
  const { context, document, state } = createHarness();
  vm.runInNewContext(source, context);
  const controller = context.__talonYoutubeAdFeedbackCreateController(context);

  controller.setActive(true);
  controller.stop();
  controller.setActive(true);
  assert.equal(document.getElementById('talon-youtube-ad-feedback').getAttribute('data-state'), 'expanded');

  controller.setActive(false);
  controller.setActive(true);
  controller.setActive(true, { mode: 'expired' });
  const expired = document.getElementById('talon-youtube-ad-feedback');
  assert.equal(expired.getAttribute('data-state'), 'expanded');
  assert.equal(expired.getAttribute('data-mode'), 'expired');
  assert.equal(state.timeoutEntries.length, 0);
});

test('YouTube feedback can resume after teardown without duplicate listeners or stale modes', async () => {
  const source = await readSource('js/scripting/youtube-ad-feedback.js');
  const { context, document, state } = createHarness();
  vm.runInNewContext(source, context);
  const controller = context.__talonYoutubeAdFeedbackCreateController(context);
  controller.setActive(true, { mode: 'expired' });
  controller.stop();
  controller.setActive(true, { mode: 'protected' });
  controller.refresh();

  const overlay = document.getElementById('talon-youtube-ad-feedback');
  assert.equal(overlay.getAttribute('data-mode'), 'protected');
  assert.equal(overlay.getAttribute('role'), 'status');
  assert.equal(state.listeners.filter(entry => entry.name === 'pagehide').length, 1);
  assert.equal(state.timeoutEntries.filter(entry => !entry.cleared).length, 0);
  controller.stop({ mode: 'expired' });
  assert.equal(document.getElementById('talon-youtube-ad-feedback'), overlay);
  assert.ok(document.getElementById('talon-youtube-ad-feedback-style'));
  const hide = state.listeners.find(entry => entry.name === 'pagehide');
  hide.handler();
  assert.equal(document.getElementById('talon-youtube-ad-feedback'), null);
  assert.equal(document.getElementById('talon-youtube-ad-feedback-style'), null);
});

test('YouTube feedback remains local presentation without network or analytics behavior', async () => {
  const source = await readSource('js/scripting/youtube-ad-feedback.js');

  assert.match(source, /TalonYoutubeAdFeedbackController/);
  assert.match(source, /icons\/icon128\.png/);
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /\bXMLHttpRequest\b/);
  assert.doesNotMatch(source, /analytics|posthog|telemetry/i);
  assert.doesNotMatch(source, /\.playbackRate\s*=|\.currentTime\s*=|\.muted\s*=/);
});

test('YouTube feedback localizes visible copy and accessibility labels synchronously in both modes', async () => {
  const source = await readSource('js/scripting/youtube-ad-feedback.js');
  const harness = createHarness();
  const translations = Object.fromEntries(Object.keys(ENGLISH_FEEDBACK_MESSAGES).map((key, index) =>
    [key, `Texte traduit numéro ${index + 1}`]
  ));
  const messageReads = [];
  harness.context.chrome.i18n.getMessage = key => {
    messageReads.push(key);
    return translations[key];
  };
  vm.runInNewContext(source, harness.context);
  const controller = harness.context.__talonYoutubeAdFeedbackCreateController(harness.context);
  assert.equal(messageReads.length, 0, 'inactive feedback must not do localization work');

  assert.equal(controller.setActive(true), true);
  const activeCopy = readFeedbackCopy(harness, 'protected');
  assert.equal(controller.setActive(true, { mode: 'expired' }), true);
  const expiredCopy = readFeedbackCopy(harness, 'expired');
  assert.deepEqual({ ...activeCopy, ...expiredCopy }, translations);
  assert.equal(controller.setActive(true, { mode: 'protected' }), true);
  assert.deepEqual(readFeedbackCopy(harness, 'protected'), activeCopy);
});

test('YouTube feedback honors the supplied i18n API and preserves its receiver', async () => {
  const source = await readSource('js/scripting/youtube-ad-feedback.js');
  const harness = createHarness();
  harness.context.chrome.i18n.getMessage = () => 'Wrong window API';
  vm.runInNewContext(source, harness.context);
  const i18n = {
    getMessage(key) {
      assert.equal(this, i18n, 'Chrome methods must keep the owning API as receiver');
      return `Übersetzt: ${ENGLISH_FEEDBACK_MESSAGES[key]}`;
    },
    getUILanguage: () => 'de-DE',
  };
  const controller = harness.context.__talonYoutubeAdFeedbackCreateController({
    ...harness.context,
    window: harness.context,
    chrome: { ...harness.context.chrome, i18n },
  });
  controller.setActive(true);
  const activeCopy = readFeedbackCopy(harness, 'protected');
  controller.setActive(true, { mode: 'expired' });
  const copy = { ...activeCopy, ...readFeedbackCopy(harness, 'expired') };
  for (const [key, english] of Object.entries(ENGLISH_FEEDBACK_MESSAGES)) {
    assert.equal(copy[key], `Übersetzt: ${english}`, key);
  }
});

test('YouTube feedback uses readable English when localization is missing or unusable', async () => {
  const source = await readSource('js/scripting/youtube-ad-feedback.js');
  const missingMessages = [
    undefined,
    () => undefined,
    () => null,
    () => '',
    () => '  \t\n ',
    () => 42,
    key => key,
    () => { throw new Error('localization unavailable'); },
  ];
  for (const getMessage of missingMessages) {
    const harness = createHarness();
    harness.context.chrome.i18n.getMessage = getMessage;
    vm.runInNewContext(source, harness.context);
    const controller = harness.context.__talonYoutubeAdFeedbackCreateController(harness.context);
    controller.setActive(true);
    const activeCopy = readFeedbackCopy(harness, 'protected');
    controller.setActive(true, { mode: 'expired' });
    assert.deepEqual({ ...activeCopy, ...readFeedbackCopy(harness, 'expired') }, ENGLISH_FEEDBACK_MESSAGES);
  }
});

test('all daily states share centered responsive placement and recover after a resize', async () => {
  const {context, document, player} = createHarness();
  vm.runInNewContext(await readSource('js/scripting/youtube-ad-feedback.js'), context);
  const controller = context.__talonYoutubeAdFeedbackCreateController(context);
  player.clientWidth = 640;
  player.clientHeight = 165;
  for (const status of ['ready', 'used', 'restore', 'handling']) {
    player.clientHeight = 165;
    controller.setActive(true, {mode: 'expired', daily: {player, status}});
    const overlay = document.getElementById('talon-youtube-ad-feedback');
    assert.equal(overlay.getAttribute('data-size'), 'narrow');
    player.clientHeight = 260;
    controller.refresh();
    assert.equal(overlay.getAttribute('data-size'), 'medium');
    assert.equal(overlay.getAttribute('data-banner'), '');
    assert.equal(overlay.getAttribute('data-corner'), null);
    player.clientHeight = 360;
    controller.refresh();
    assert.equal(overlay.getAttribute('data-size'), 'regular');
  }
});

test('every daily banner follows native Skip when it appears, moves up and disappears', async () => {
  const {context, document, player} = createHarness();
  let resize;
  context.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(target) {
      assert.equal(target, player);
      assert.equal(resize, undefined);
      resize = this.callback;
    }
    disconnect() { resize = undefined; }
  };
  vm.runInNewContext(await readSource('js/scripting/youtube-ad-feedback.js'), context);
  const controller = context.__talonYoutubeAdFeedbackCreateController(context);
  const create = document.createElement;
  document.createElement = tag => {
    const node = create(tag);
    node.style = {};
    node.hasAttribute = name => node.getAttribute(name) !== null;
    node.offsetHeight = 120;
    return node;
  };
  player.clientWidth = 400;
  player.clientHeight = 225;
  player.getBoundingClientRect = () => ({left:0, top:0, right:400, bottom:225, height:225});
  for (const status of ['ready', 'used', 'restore', 'handling']) {
    let buttons = [];
    player.querySelectorAll = () => buttons;
    controller.setActive(true, {mode:'expired',daily:{player,status}});
    const root = document.getElementById('talon-youtube-ad-feedback');
    assert.equal(root.style.top, '');
    player.clientWidth = 320;
    resize();
    assert.equal(root.getAttribute('data-size'), 'narrow');
    player.clientWidth = 400;
    resize();
    assert.equal(root.getAttribute('data-size'), 'medium');
    let bottom = 10;
    buttons = [{closest:()=>player, getBoundingClientRect:()=>({
      left:292,right:378,top:225-bottom-36,bottom:225-bottom,width:86,height:36,
    })}];
    controller.refresh();
    assert.equal(root.style.top, '');
    bottom = 60;
    controller.refresh();
    assert.ok(parseFloat(root.style.top)+60 < 225-bottom-36);
    bottom = 87;
    controller.refresh();
    assert.equal(root.getAttribute('data-size'), 'strip');
    buttons = [];
    controller.refresh();
    assert.equal(root.getAttribute('data-size'), 'medium');
    assert.equal(root.style.top, '');
  }
  controller.stop();
  assert.equal(resize, undefined);
});

test('the temporary Restore reminder makes room for a raised native Skip button', async () => {
  const {context, document, player} = createHarness();
  vm.runInNewContext(await readSource('js/scripting/youtube-ad-feedback.js'), context);
  const controller = context.__talonYoutubeAdFeedbackCreateController(context);
  const create = document.createElement;
  document.createElement = tag => {
    const node = create(tag);
    node.style = {};
    node.hasAttribute = name => node.getAttribute(name) !== null;
    Object.defineProperty(node, 'offsetHeight', {get:()=>node.getAttribute('data-size') === 'strip' ? 38 : 85});
    return node;
  };
  player.clientWidth = 300;
  player.clientHeight = 165;
  player.getBoundingClientRect = () => ({left:0,top:0,right:300,bottom:165,height:165});
  let buttons = [];
  player.querySelectorAll = () => buttons;
  controller.setActive(true, {mode:'expired', reminder:{player,status:'restore'}});
  const root = document.getElementById('talon-youtube-ad-feedback');
  assert.equal(root.getAttribute('data-size'), 'narrow');
  buttons = [{closest:()=>player,getBoundingClientRect:()=>({
    left:192,right:278,top:59,bottom:95,width:86,height:36,
  })}];
  controller.refresh();
  assert.equal(root.getAttribute('data-size'), 'strip');
  const center = parseFloat(root.style.top);
  assert.ok(center + root.offsetHeight / 2 < 59 || center - root.offsetHeight / 2 > 95);
  buttons = [];
  controller.refresh();
  assert.equal(root.getAttribute('data-size'), 'narrow');
  assert.equal(root.style.top, '');
});

test('daily ad headlines, actions and accessible names use each locale and the English fallback', async () => {
  const source = await readSource('js/scripting/youtube-ad-feedback.js');
  const en = JSON.parse(await readSource('_locales/en/messages.json'));
  assert.equal(en.youtubeDailyReady.message, 'Want to skip this YouTube ad?');
  assert.equal(en.youtubeDailySkip.message, 'Skip Ad for Free');
  assert.equal(en.youtubeDailyUsed.message, "You've used today's free ad skip. Reactivate your protection to skip YouTube ads automatically.");
  assert.equal(en.youtubeDailyUpgrade.message, 'Skip Unlimited Ads');
  for (const locale of [null, ...await fs.readdir(new URL('../_locales/', import.meta.url))]) {
    const {context, player, document} = createHarness();
    const messages = locale ? JSON.parse(await readSource(`_locales/${locale}/messages.json`)) : en;
    if (locale) context.chrome.i18n.getMessage = key => messages[key]?.message;
    context.chrome.i18n.getUILanguage = () => locale || 'unsupported';
    const language = locale === 'nb' ? 'no' : locale || 'en';
    const destination = `https://talondefender.com/${language}/trial-expired/?source=youtube_expired_overlay`;
    vm.runInNewContext(source, context);
    const controller = context.__talonYoutubeAdFeedbackCreateController(context);
    for (const status of ['ready', 'used']) {
      controller.setActive(true, {mode:'expired', daily:{status, player}});
      const root = document.getElementById('talon-youtube-ad-feedback');
      const find = name => root.children.flatMap(node => node.children).find(node => node.className === name);
      const ready = status === 'ready';
      const title = messages[ready ? 'youtubeDailyReady' : 'youtubeAdFeedbackExpiredTitle'].message;
      const link = find('talon-youtube-ad-feedback-cta');
      const detail = find('talon-youtube-ad-feedback-detail');
      assert.equal(find('talon-youtube-ad-feedback-title').textContent, title);
      assert.equal(root.getAttribute('aria-label'), ready ? 'Talon Defender. ' + title : title);
      assert.equal(link.textContent, ready ? messages.youtubeDailyUpgrade.message : messages.youtubeAdFeedbackRestoreButton.message);
      assert.equal(link.href, destination);
      assert.equal(link.getAttribute('aria-label'), ready ? link.textContent : messages.youtubeAdFeedbackRestoreAria.message);
      assert.equal(find('talon-daily-close').getAttribute('aria-label'), messages.youtubeDailyClose.message);
      if (!ready) {
        assert.equal(detail.textContent, messages.youtubeDailyUsed.message);
        assert.ok(detail.id);
        assert.equal(root.getAttribute('aria-describedby'), detail.id);
        assert.equal(new URL(link.href).searchParams.get('source'), 'youtube_expired_overlay');
      }
      assert.equal(find('talon-daily-skip')?.textContent,
        status === 'ready' ? messages.youtubeDailySkip.message : undefined);
    }
    controller.setActive(true, {mode:'expired', reminder:{status:'restore', player}});
    const reminder = document.getElementById('talon-youtube-ad-feedback');
    const parts = reminder.children.flatMap(node => node.children);
    assert.equal(parts.find(node => node.className === 'talon-youtube-ad-feedback-cta').href, destination);
    const restore = parts.find(node => node.className === 'talon-youtube-ad-feedback-cta');
    assert.equal(reminder.getAttribute('aria-label'), messages.youtubeAdFeedbackExpiredTitle.message);
    assert.equal(restore.textContent, messages.youtubeAdFeedbackRestoreButton.message);
    assert.equal(restore.getAttribute('aria-label'), messages.youtubeAdFeedbackRestoreAria.message);
    assert.ok(parts.some(node => node.className === 'talon-daily-close'));
    assert.ok(!parts.some(node => node.className === 'talon-daily-skip'));
    assert.match(messages.youtubeDailyReady.message, /YouTube.*[?？]$/u);
    if (locale && locale !== 'en') {
      for (const key of ['youtubeDailyReady','youtubeDailyUsed','youtubeDailySkip','youtubeDailyUpgrade']) {
        assert.notEqual(messages[key].message, en[key].message, `${locale}: untranslated ${key}`);
      }
    }
  }
});

test('one free button stays mounted and calls the latest action through ad confirmation and a pair', async () => {
  const {context, document, player} = createHarness();
  vm.runInNewContext(await readSource('js/scripting/youtube-ad-feedback.js'), context);
  const controller = context.__talonYoutubeAdFeedbackCreateController(context);
  const clicks = [];
  const show = (name, waiting) => controller.setActive(true, {mode:'expired', daily:{
    status:'ready', waiting, player, use:() => clicks.push(name),
  }});
  const card = () => document.getElementById('talon-youtube-ad-feedback');
  const button = () => card().children.flatMap(node => node.children).find(node => node.className === 'talon-daily-skip');
  show('first loading', true);
  const initial = card(), skip = button();
  skip.isConnected = true;
  for (const step of ['first', 'second loading', 'second']) {
    show(step, step.endsWith('loading'));
    assert.equal(card(), initial);
    assert.equal(button(), skip);
    assert.equal(skip.textContent, 'Skip Ad for Free');
    skip.handlers.get('click')({stopPropagation(){}, isTrusted:true});
  }
  assert.deepEqual(clicks, ['first', 'second loading', 'second']);
});

test('used skip banner preserves dismissal and switches back to a fresh free offer on renewal', async () => {
  const {context, document, player} = createHarness();
  vm.runInNewContext(await readSource('js/scripting/youtube-ad-feedback.js'), context);
  const controller = context.__talonYoutubeAdFeedbackCreateController(context);
  let closed = 0;
  const show = status => controller.setActive(true, {mode:'expired', daily:{
    status, player, dismiss: () => { closed++; },
  }});
  const card = () => document.getElementById('talon-youtube-ad-feedback');
  const field = name => card().children.flatMap(node => node.children).find(node => node.className === name);
  show('used');
  const used = card();
  controller.refresh();
  assert.equal(card(), used);
  const close = field('talon-daily-close');
  close.isConnected = true;
  close.handlers.get('click')({stopPropagation(){}, isTrusted:true});
  assert.equal(closed, 1);
  show('ready');
  assert.equal(used.parentElement, null);
  assert.equal(card().getAttribute('aria-describedby'), null);
  assert.equal(field('talon-youtube-ad-feedback-detail').textContent, '');
  assert.equal(field('talon-daily-skip').textContent, 'Skip Ad for Free');
  assert.equal(field('talon-youtube-ad-feedback-cta').textContent, 'Skip Unlimited Ads');
});

test('every packaged locale supplies complete YouTube feedback copy and Norwegian aliases agree', async () => {
  const localeEntries = await fs.readdir(new URL('../_locales/', import.meta.url), { withFileTypes: true });
  const localeNames = localeEntries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  assert.deepEqual(localeNames, ['da', 'de', 'en', 'es', 'fi', 'fr', 'it', 'ja', 'ko', 'nb', 'nl', 'no', 'sv']);
  const catalogs = new Map();
  for (const locale of localeNames) {
    const messages = JSON.parse(await readSource(`_locales/${locale}/messages.json`));
    const feedback = {};
    for (const key of Object.keys(ENGLISH_FEEDBACK_MESSAGES)) {
      const message = messages[key]?.message;
      assert.equal(typeof message, 'string', `${locale}: missing ${key}`);
      assert.ok(message.trim().length > 0, `${locale}: blank ${key}`);
      assert.notEqual(message, key, `${locale}: untranslated message key`);
      assert.doesNotMatch(message, /\uFFFD|__MSG_/, `${locale}: malformed ${key}`);
      feedback[key] = message;
    }
    for (const key of ['ReviewPrompt', 'ReviewStarAria', 'ReviewThanks']) {
      const message = messages[`popup${key}`]?.message;
      assert.ok(typeof message === 'string' && message.trim(), `${locale}: missing review ${key}`);
      if (key === 'ReviewStarAria') {
        assert.equal(message.split('{rating}').length, 2, `${locale}: rating placeholder`);
      }
    }
    for (const key of ['ReviewSkipped', 'ReviewShortened', 'ReviewQuestion', 'ReviewDismiss', 'ReviewLater',
      'ReviewBack', 'DailyReady', 'DailySkip', 'DailyUsed', 'DailyUpgrade', 'DailyClose']) {
      const value = messages[`youtube${key}`]?.message;
      assert.ok(value?.trim(), `${locale}: missing YouTube review ${key}`);
      if (key === 'ReviewQuestion') assert.match(value, /Talon Defender/);
      assert.doesNotMatch(value, /\p{Number}/u, 'keep daily counts out of the prompt');
      if (locale === 'no') {
        const alias = JSON.parse(await readSource('_locales/nb/messages.json'));
        assert.equal(value, alias[`youtube${key}`].message);
      }
    }
    catalogs.set(locale, feedback);
  }
  assert.deepEqual(catalogs.get('en'), ENGLISH_FEEDBACK_MESSAGES);
  assert.deepEqual(catalogs.get('nb'), catalogs.get('no'));
});

function reviewFixture() {
  const local = {}, session = {}, opened = [];
  const area = obj => ({
    get: async () => ({ ...obj }),
    set: async data => Object.assign(obj, data),
    remove: async key => { delete obj[key]; },
  });
  const sender = { frameId: 0, documentId: 'fixture', tab: { id: 1, active: true },
    url: 'https:' + '//www.youtube.com/watch?v=fixture' };
  const fixture = {
    time: new Date(2026, 0, 10, 10).getTime(), local, session, opened,
    policy: { ready: true, enabled: true, expired: false },
    storage: { local: area(local), session: area(session) },
    start() {
      const handler = createYoutubeReviewHandler({
        now: () => fixture.time, storage: fixture.storage,
        policy: async () => fixture.policy, openTab: async url => opened.push(url),
      });
      fixture.message = (action, patch, token, surface) => handler(action, { ...sender, ...patch }, token, surface);
      fixture.act = async (action = 'skip', patch) => {
        const grant = await fixture.message(action, patch, fixture.token);
        if (!grant.attempt || !grant.token) return grant;
        fixture.token = grant.token;
        const result = await fixture.message('shown', patch, grant.token);
        if (!result.shown) await fixture.message('release', patch, grant.token);
        return result.shown ? {attempt:grant.attempt} : {};
      };
    },
    qualify() { local.youtubeReviewV1 = { count: 4, firstDay: 0 }; },
  };
  fixture.start();
  return fixture;
}

const dailySender = {frameId: 0, documentId: 'fixture', tab: {id: 7, active:true}};
function dailyFixture() {
  const f = reviewFixture();
  f.policy = {ready:true, expired:true, enabled:true, dailyEligible:true};
  f.calls = [];
  f.prepared = [];
  f.execute = async () => [{result:true}];
  f.restartDaily = () => {
    f.daily = createDailySkip({
      storage:f.storage, policy:async () => f.policy, now:() => f.time,
      prepare:async target => { f.prepared.push(target); },
      execute:details => { f.calls.push(details.target); return f.execute(); },
    });
  };
  f.restartDaily();
  return f;
}

test('browser shutdown during a daily reservation preserves the last completed day and restores availability', async () => {
  const f = dailyFixture();
  const first = {day:localDay(f.time - 86400000),count:1};
  f.local.youtubeDailySkipV1 = first;
  let release, enter;
  const started = new Promise(resolve => {enter = resolve;});
  f.execute = () => new Promise(resolve => {release = resolve; enter();});
  const interrupted = f.daily.use(dailySender);
  await started;
  f.restartDaily();
  assert.notEqual((await f.daily.describe(dailySender)).daily, 'ready');
  await f.daily.use({...dailySender, documentId:'competing'});
  assert.equal(f.calls.length, 1);
  for (const key of Object.keys(f.session)) delete f.session[key];
  f.restartDaily();
  assert.equal((await f.daily.describe(dailySender)).daily, 'ready');
  f.execute = async () => [{result:true}];
  assert.equal((await f.daily.use(dailySender)).success, true);
  release([{result:false}]);
  await interrupted;
  assert.deepEqual(f.local.youtubeDailySkipV1, {day:localDay(f.time),count:2});
});

test('abandoned daily reservations expire in a running browser without consuming the next day', async () => {
  const f = dailyFixture();
  let release, enter;
  const started = new Promise(resolve => {enter = resolve;});
  f.execute = () => new Promise(resolve => {release = resolve; enter();});
  const task = f.daily.use(dailySender);
  await started;
  f.restartDaily();
  const policy = await f.daily.describe(dailySender);
  assert.ok(policy.refreshAfterMs > 0 && policy.refreshAfterMs < 60000);
  f.time += 60000;
  assert.equal((await f.daily.describe(dailySender)).daily, 'ready');
  release([]);
  await task;
});

test('unseen review reservations cannot hide the popup or consume either invitation', async () => {
  for (const attempt of [1,2]) {
    const f = reviewFixture();
    const initial = attempt === 1 ? {count:4, firstDay:0} : {attempt:1, count:19, after:f.time-100};
    f.local.youtubeReviewV1 = initial;
    const first = await f.message('skip');
    assert.equal(first.attempt, attempt);
    assert.ok(first.token);
    assert.deepEqual(f.local.youtubeReviewV1, initial);
    f.start();
    assert.deepEqual(await f.message('skip',{documentId:'other'}), {});
    await f.message('shown',{documentId:'other'},first.token);
    assert.deepEqual(f.local.youtubeReviewV1, initial);
    await f.message('release',{},first.token);
    const second = await f.message('skip');
    assert.notEqual(second.token,first.token);
    await f.message('shown',{},first.token);
    assert.deepEqual(f.local.youtubeReviewV1, initial);
    f.time += 60000;
    await f.message('shown',{},second.token);
    assert.deepEqual(f.local.youtubeReviewV1, initial);
    assert.deepEqual(await f.act('skip'), {attempt});
    assert.deepEqual(f.local.youtubeReviewV1, {attempt, after:f.time + 30 * 86400000});
  }
});

test('closing a card after a popup response clears the session grant without losing history', async () => {
  const f = reviewFixture();
  f.qualify();
  assert.deepEqual(await f.act(), {attempt:1});
  f.local.popupReviewResponded = true;
  await f.act('close');
  assert.deepEqual(f.session, {});
  assert.deepEqual(f.local, {youtubeReviewV1:{attempt:1, after:f.time + 30 * 86400000}, popupReviewResponded:true});
});

test('only the eligible, active document prepares native controls before a manual request', async () => {
  const f = dailyFixture();
  await f.daily.describe({...dailySender, tab:{id:8,active:false}});
  f.policy.dailyEligible = false;
  await f.daily.describe(dailySender);
  assert.deepEqual(f.prepared, []);
  f.policy.dailyEligible = true;
  await f.daily.describe(dailySender);
  assert.deepEqual(f.prepared, [{tabId:7,documentIds:['fixture']}]);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.local, {});
  await f.daily.use(dailySender);
  await f.daily.describe(dailySender);
  assert.equal(f.prepared.length, 1);
});

test('manual skip is limited across tabs and worker restarts until local midnight', async () => {
  const f = dailyFixture();
  f.time = new Date(2026, 2, 8, 23, 59, 59, 900).getTime();
  const info = await f.daily.describe(dailySender);
  assert.equal(info.daily, 'ready');
  assert.equal(info.refreshAfterMs, 150);
  assert.equal(info.dailyReset, true);
  f.policy.refreshAfterMs = 90;
  const accessChange = await f.daily.describe(dailySender);
  assert.equal(accessChange.refreshAfterMs, 90);
  assert.notEqual(accessChange.dailyReset, true);
  delete f.policy.refreshAfterMs;
  assert.equal(f.calls.length, 0);
  const results = await Promise.all([f.daily.use(dailySender),f.daily.use({...dailySender,documentId:'another'})]);
  assert.equal(results.filter(r => r.success).length, 1);
  assert.deepEqual(f.calls, [{tabId:7, documentIds:['fixture']}]);
  assert.deepEqual(f.local, {youtubeDailySkipV1:{day:localDay(f.time),count:1}});
  f.restartDaily();
  assert.equal((await f.daily.use(dailySender)).daily, 'used');
  assert.equal((await f.daily.describe(dailySender)).daily, 'used');
  assert.equal(f.calls.length, 1);
  f.time += 100;
  assert.equal((await f.daily.describe(dailySender)).daily, 'ready');
  assert.equal((await f.daily.use(dailySender)).success, true);
  assert.equal(f.local.youtubeDailySkipV1.count, 2);
});

test('manual skip rejects invalid contexts, stale policy, missing storage and refunds failed attempts', async () => {
  const f = dailyFixture();
  for (const patch of [{frameId:1}, {tab:{active:true, incognito:true}}, {documentId:''}, {tab:{active:false}}]) {
    assert.deepEqual(await f.daily.use({...dailySender,...patch}), {});
  }
  const original = f.policy;
  for (const key of Object.keys(original)) {
    f.policy = {...original, [key]:false};
    assert.deepEqual(await f.daily.use(dailySender), {});
  }
  f.policy = original;
  const write = f.storage.local.set;
  f.storage.local.set = async () => {throw new Error('failed');};
  assert.deepEqual(await f.daily.use(dailySender), {});
  assert.deepEqual(f.calls, []);
  f.storage.local.set = write;
  for (const execute of [async () => [],async () => [{result:false}],async () => {throw new Error('closed');}]) {
    f.execute = execute;
    assert.equal((await f.daily.use(dailySender)).daily, 'ready');
    assert.deepEqual(f.local,{});
    assert.deepEqual(f.session,{});
  }
});

test('a completed skip is independent of review storage', async () => {
  const f = dailyFixture();
  f.storage.session.set = async () => { throw new Error('unavailable'); };
  assert.equal((await f.daily.use(dailySender)).success, true);
  assert.equal((await f.daily.use(dailySender)).daily, 'used');
  assert.deepEqual(await f.act('daily'), {});
});

test('the first free skip permits one review only in its originating document', async () => {
  const f = dailyFixture();
  assert.deepEqual(await f.act('daily'), {}, 'no review before a successful skip');
  assert.equal((await f.daily.use(dailySender)).success, true);
  assert.deepEqual(await f.act('daily',{documentId:'another'}), {});
  assert.deepEqual(await f.act('skip'), {});
  assert.deepEqual(await Promise.all([f.act('daily'), f.act('daily')]), [{attempt:1}, {}]);
  assert.equal((await f.daily.use(dailySender)).daily, 'used');
  await f.act('rate');
  assert.equal(f.local.popupReviewResponded, true);
  f.time += 86400000;
  assert.equal((await f.daily.use(dailySender)).success, true);
  assert.deepEqual(await f.act('daily'), {});
});

test('a failed or stale free skip cannot prompt, and dismissal survives later days', async () => {
  const f = dailyFixture();
  f.execute = async () => [{result:false}];
  assert.equal((await f.daily.use(dailySender)).daily, 'ready');
  assert.deepEqual(await f.act('daily'), {});
  f.execute = async () => [{result:true}];
  assert.equal((await f.daily.use(dailySender)).success, true);
  f.time += 61000;
  assert.deepEqual(await f.act('daily'), {});
  f.time += 86400000;
  assert.equal((await f.daily.use(dailySender)).success, true);
  assert.deepEqual(await f.act('daily'), {attempt:1});
  await f.act('close');
  f.start();
  f.time += 86400000;
  assert.equal((await f.daily.use(dailySender)).success, true);
  assert.deepEqual(await f.act('daily'), {});
});

test('Maybe later on a successful daily skip requires 14 days without an extra skip count', async () => {
  const f = dailyFixture();
  f.local.youtubeReviewV1 = {count:2, firstDay:localDay(f.time)};
  assert.equal((await f.daily.use(dailySender)).success, true);
  assert.deepEqual(await f.act('daily'), {attempt:1});
  await f.act('later');
  for (let day = 1; day <= 21; day++) {
    f.time += 86400000;
    assert.equal((await f.daily.use(dailySender)).success, true);
    assert.deepEqual(await f.act('daily'), day === 14 ? {attempt:2} : {});
  }
});

test('review eligibility follows the current YouTube page within the original tab origin', async () => {
  const home = 'https:' + '//www.youtube.com/';
  const watch = home + 'watch?v=fixture';
  for (const action of ['daily','skip']) {
    const f = action === 'daily' ? dailyFixture() : reviewFixture();
    if (action === 'daily') {
      assert.equal((await f.daily.use(dailySender)).success, true);
    } else f.qualify();
    const tab = {id:7,active:true,url:watch};
    assert.deepEqual(await f.act(action,{url:watch,tab:{...tab,url:home}}), {});
    assert.deepEqual(await f.act(action,{url:'https://example.com/',tab}), {});
    assert.deepEqual(await f.act(action,{url:home,tab}), {attempt:1});
  }
});

test('review history carries through expiry without changing the daily skip', async () => {
  for (const previous of [{ popupReviewResponded:true }, { youtubeReviewV1:{attempt:1} },
    { youtubeReviewV1:{attempt:2} }, { youtubeReviewV1:{attempt:1,after:Date.now()+1e12,count:0} }]) {
    const f = dailyFixture();
    Object.assign(f.local, previous);
    assert.equal((await f.daily.use(dailySender)).success, true);
    assert.deepEqual(await f.act('daily'), {});
    assert.equal((await f.daily.use(dailySender)).daily,'used');
  }
});

test('YouTube reviews need five breaks on two days and a single durable claim across tabs', async () => {
  const f = reviewFixture();
  for (let i = 0; i < 8; i++) assert.deepEqual(await f.act(), {});
  assert.deepEqual(f.local.youtubeReviewV1, { count: 5, firstDay: 20260110 });
  f.time += 86400000;
  const responses = await Promise.all([f.act(), f.act('skip', { documentId: 'other' })]);
  assert.deepEqual(responses, [{ attempt: 1 }, {}]);
  assert.deepEqual(f.local, { youtubeReviewV1: { attempt: 1, after:f.time + 30 * 86400000 } });
  f.start();
  await f.act('later', { documentId: 'other' });
  await f.act('close');
  f.time += 365 * 86400000;
  assert.deepEqual(await f.act(), {}, 'a deliberate dismissal must stay final');
  await f.act('later');
  assert.deepEqual(f.session, {});
  assert.deepEqual(f.local.youtubeReviewV1, { attempt: 1 });
});

test('ignored reviews recur every thirty days and later always waits fourteen days', async () => {
  const f = reviewFixture();
  f.qualify();
  let attempt = 1;
  assert.deepEqual(await f.act(), { attempt });
  for (const [action, days] of [['ignored',30], ['ignored',30], ['later',14], ['later',14], ['ignored',30]]) {
    f.time += 8000;
    await f.act(action);
    const after = f.time + days * 86400000;
    assert.deepEqual(f.local.youtubeReviewV1, { attempt, after });
    f.start();
    f.time = after - 1;
    assert.deepEqual(await f.act(), {});
    f.time++;
    assert.deepEqual(await f.act(), { attempt: ++attempt });
  }
  await f.act('rate');
  f.time += 365 * 86400000;
  assert.deepEqual(await f.act(), {});
});

const website = {documentId:'publisher', url:'https://example.org/article'};
const popup = {documentId:'popup', tab:undefined};
const bannerHide = f => f.message('hide', website, undefined, 'banner');
const popupOpen = f => f.message('open', popup, undefined, 'popup');

test('manual hides keep each third activation and wait for five hides on distinct local dates', async () => {
  for (const firstDayHides of [1, 4, 5, 6]) {
    const f = reviewFixture();
    for (let i = 1; i <= 9; i++) {
      if (i === firstDayHides + 1) { f.time += 86400000; f.start(); }
      const result = await bannerHide(f);
      const first = firstDayHides < 5 ? 5 : 7;
      assert.equal(!!result.offer, i % 3 === 0);
      assert.equal(!!result.token, i === first);
      if (result.token) {
        assert.deepEqual(await f.message('shown', website, result.token, 'banner'), {shown:true});
        await f.message('ignored', website, result.token, 'banner');
      }
    }
    assert.deepEqual(f.local.bannerManualHideOfferV1, {hides:0,count:5,firstDay:0});
    assert.equal('youtubeDailySkipV1' in f.local, false);
  }
});

test('a banner, player and popup share one claim, one cooldown and one permanent opt-out', async () => {
  const f = reviewFixture();
  f.qualify();
  f.local.bannerManualHideOfferV1 = {hides:1,count:4,firstDay:0};
  const [banner, video, toolbar] = await Promise.all([bannerHide(f), f.message('skip'), popupOpen(f)]);
  assert.ok(banner.token);
  assert.deepEqual([video, toolbar], [{},{}]);
  assert.deepEqual(await f.message('shown', popup, banner.token, 'popup'), {});
  await f.message('shown', website, banner.token, 'banner');
  await f.message('later', website, banner.token, 'banner');
  f.start();
  f.time += 14 * 86400000 - 1;
  assert.deepEqual(await popupOpen(f), {});
  assert.deepEqual(await f.act(), {});
  assert.deepEqual(await bannerHide(f), {offer:true});
  f.time++;
  assert.deepEqual(await f.act(), {attempt:2});
  await f.act('ignored');
  f.start();
  f.time += 30 * 86400000 - 1;
  assert.equal((await bannerHide(f)).token, undefined);
  assert.deepEqual(await popupOpen(f), {});
  f.time++;
  const next = await popupOpen(f);
  assert.equal(next.attempt, 3);
  await f.message('shown', popup, next.token, 'popup');
  await f.message('close', popup, next.token, 'popup');
  f.start();
  f.time += 365 * 86400000;
  assert.deepEqual(await popupOpen(f), {});
  assert.deepEqual(await f.act(), {});
  assert.equal((await bannerHide(f)).token, undefined);
  assert.deepEqual(await bannerHide(f), {offer:true});
  assert.deepEqual(f.opened, []);
});

test('a lost or interrupted banner does not spend a review or leak a rating between tabs', async () => {
  const f = reviewFixture();
  f.local.bannerManualHideOfferV1 = {hides:0,count:5,firstDay:0};
  const first = await bannerHide(f);
  await f.message('release', website, first.token, 'banner');
  assert.equal(f.local.youtubeReviewV1, undefined);
  const second = await bannerHide(f);
  await f.message('shown', website, second.token, 'banner');
  await f.message('store', { ...website, documentId:'other' }, second.token, 'banner');
  await f.message('interrupted', website, second.token, 'banner');
  assert.equal(f.local.youtubeReviewV1, undefined);
  assert.deepEqual(await bannerHide(f), {offer:true});
  const third = await bannerHide(f);
  await f.message('shown', website, third.token, 'banner');
  await f.message('store', website, first.token, 'banner');
  assert.deepEqual(f.opened, []);
  await f.message('rate', website, third.token, 'banner');
  assert.equal(f.local.popupReviewResponded, true);
  assert.deepEqual(await popupOpen(f), {});
  assert.deepEqual(f.session, {});
});

test('a previous activation counter survives an upgrade and closed legacy cards stay closed', async () => {
  const f = reviewFixture();
  f.local.bannerManualHideOfferV1 = {hides:2};
  f.local.youtubeReviewV1 = {attempt:1};
  assert.deepEqual(await bannerHide(f), {offer:true});
  f.time += 60 * 86400000;
  for (let i = 0; i < 10; i++) assert.equal((await bannerHide(f)).token, undefined);
  assert.deepEqual(await popupOpen(f), {});
  assert.deepEqual(await f.act(), {});
  f.local.youtubeReviewV1 = {attempt:1, after:f.time, count:0};
  assert.deepEqual(await f.act(), {attempt:2});
});

test('YouTube and popup share one response without storing a star value or repeating a store action', async () => {
  for (const action of ['rate', 'store']) {
    const f = reviewFixture();
    f.qualify();
    await f.act('store');
    assert.equal(f.opened.length, 0);
    assert.deepEqual(await f.act(), { attempt: 1 });
    await f.act('store', { documentId: 'other' });
    assert.equal(f.opened.length, 0);
    await Promise.all([f.act(action), f.act('store')]);
    assert.deepEqual(f.opened, action === 'rate' ? [] : [CHROME_REVIEW_URL]);
    assert.deepEqual(f.local, { youtubeReviewV1: { attempt: 1 }, popupReviewResponded: true });
    assert.deepEqual(f.session, {});
  }
  const f = reviewFixture();
  f.local.popupReviewResponded = true;
  assert.deepEqual(await f.act(), {});
  assert.deepEqual(f.local, { popupReviewResponded: true });
});

test('YouTube reviews fail closed for ineligible contexts, unavailable policy and failed persistence', async () => {
  const f = reviewFixture();
  for (const patch of [{ tab: { active: true, incognito: true } }, { tab: { active: false } },
    { frameId: 1 }, { documentId: '' }, { url: 'https://example.com/watch?v=1' },
    { url: 'https:' + '//www.youtube.com/shorts/fixture' }]) assert.deepEqual(await f.act('skip', patch), {});
  for (const patch of [{ ready: false }, { enabled: false }, { expired: true }]) {
    const saved = f.policy;
    f.policy = { ...saved, ...patch };
    assert.deepEqual(await f.act(), {});
    f.policy = saved;
  }
  assert.deepEqual(f.local, {});
  f.qualify();
  const write = f.storage.local.set;
  f.storage.local.set = async () => { throw new Error('unavailable'); };
  assert.deepEqual(await f.act(), {});
  assert.deepEqual(f.session, {});
  f.storage.local.set = write;
  assert.deepEqual(await f.act(), { attempt: 1 });
});
