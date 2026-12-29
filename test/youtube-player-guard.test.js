import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

const readSource = relativePath =>
  fs.readFile(new URL(`../${relativePath}`, import.meta.url), 'utf8');
const youtubeOrigin = `https:${'//'}www.${'youtube.com'}`;

function createHarness(overrides = {}) {
  class HarnessPromise extends Promise {}
  class HarnessNode {
    appendChild(child) {
      this.lastAppended = child;
      return child;
    }
  }
  class HarnessIFrameElement extends HarnessNode {
    constructor(src = 'about:blank') {
      super();
      this.src = src;
      this.originalFetch = async () => new Response('{}');
      this.originalRequest = class FrameRequest {};
      this.contentWindow = {
        fetch: this.originalFetch,
        Request: this.originalRequest,
      };
    }
  }
  class HarnessStorage {
    constructor() {
      this.map = new Map();
    }
    get length() {
      return this.map.size;
    }
    getItem(key) {
      key = String(key);
      return this.map.has(key) ? this.map.get(key) : null;
    }
    setItem(key, value) {
      this.map.set(String(key), String(value));
    }
    key(index) {
      return Array.from(this.map.keys())[Number(index)] || null;
    }
    removeItem(key) {
      this.map.delete(String(key));
    }
    clear() {
      this.map.clear();
    }
  }
  const video = {
    currentTime: 0,
    duration: 30,
    loop: true,
  };
  const listeners = [];
  const document = {
    addEventListener: (name, handler) => {
      listeners.push({ name, handler });
    },
    querySelector: selector => (selector === 'video' ? video : null),
  };
  const context = {
    __talonYoutubePlayerGuardTest: true,
    Array: class HarnessArray extends Array {},
    clearInterval: () => {},
    document,
    fetch: async () => new Response('{}', {
      headers: { 'content-type': 'application/json' },
      status: 200,
      statusText: 'OK',
    }),
    location: {
      hostname: 'www.youtube.com',
      href: `${youtubeOrigin}/watch?v=test`,
      pathname: '/watch',
    },
    setInterval: () => 1,
    setTimeout: () => 1,
    addEventListener: () => {},
    Date,
    JSON: {
      parse: JSON.parse,
      stringify: JSON.stringify,
    },
    Promise: HarnessPromise,
    Proxy,
    Reflect,
    Node: HarnessNode,
    HTMLIFrameElement: HarnessIFrameElement,
    Storage: HarnessStorage,
    localStorage: new HarnessStorage(),
    sessionStorage: new HarnessStorage(),
    Request,
    Response,
    URL,
    WeakMap,
    WeakSet,
    XMLHttpRequest: undefined,
    ...overrides,
  };
  context.window = context;
  context.globalThis = context;
  return { context, document, listeners, video };
}

async function createController(overrides = {}) {
  const source = await readSource('js/scripting/youtube-player-guard.js');
  const harness = createHarness(overrides);
  vm.runInNewContext(await readSource('js/scripting/youtube-native-skip.js'), harness.context);
  vm.runInNewContext(source, harness.context);
  const controller = harness.context.__talonYoutubePlayerGuardCreateController(harness.context);
  return { ...harness, controller, source };
}

test('YouTube player guard leaves initial player ad metadata intact during install', async () => {
  const { context, controller } = await createController();

  assert.equal(controller.install(), true);
  context.ytInitialPlayerResponse = {
    adPlacements: [{ id: 'pre' }],
    adSlots: [{ id: 'slot' }],
    playerAds: [{ id: 'player' }],
    streamingData: { adaptiveFormats: [{ itag: 137 }] },
    nested: {
      playerResponse: {
        adPlacements: [{ id: 'nested' }],
        keep: true,
      },
    },
  };

  assert.deepEqual(context.ytInitialPlayerResponse.adPlacements, [{ id: 'pre' }]);
  assert.deepEqual(context.ytInitialPlayerResponse.adSlots, [{ id: 'slot' }]);
  assert.deepEqual(context.ytInitialPlayerResponse.playerAds, [{ id: 'player' }]);
  assert.deepEqual(context.ytInitialPlayerResponse.streamingData, {
    adaptiveFormats: [{ itag: 137 }],
  });
  assert.deepEqual(context.ytInitialPlayerResponse.nested.playerResponse.adPlacements, [{ id: 'nested' }]);
  assert.equal(context.ytInitialPlayerResponse.nested.playerResponse.keep, true);
});

test('YouTube player guard does not patch JSON.parse for player ad metadata', async () => {
  const { context, controller } = await createController();

  assert.equal(controller.install(), true);
  const watchParsed = context.JSON.parse(JSON.stringify({
    playerResponse: {
      adPlacements: [{ id: 'ad' }],
      playerAds: [{ id: 'player-ad' }],
      keep: 'video',
    },
  }));

  assert.deepEqual(watchParsed.playerResponse.adPlacements, [{ id: 'ad' }]);
  assert.deepEqual(watchParsed.playerResponse.playerAds, [{ id: 'player-ad' }]);
  assert.equal(watchParsed.playerResponse.keep, 'video');

  context.location.pathname = '/shorts/test';
  context.location.href = `${youtubeOrigin}/shorts/test`;
  const shortsParsed = context.JSON.parse(JSON.stringify({
    contents: [
      {
        reelItemRenderer: {
          navigationEndpoint: {
            reelWatchEndpoint: {
              adClientParams: { isAd: true },
            },
          },
        },
      },
      {
        reelItemRenderer: {
          navigationEndpoint: {
            reelWatchEndpoint: {
              videoId: 'real-short',
            },
          },
        },
      },
    ],
    playerResponse: {
      adPlacements: [{ id: 'ad' }],
      playerAds: [{ id: 'player-ad' }],
      keep: 'video',
    },
  }));

  assert.deepEqual(shortsParsed.playerResponse.adPlacements, [{ id: 'ad' }]);
  assert.deepEqual(shortsParsed.playerResponse.playerAds, [{ id: 'player-ad' }]);
  assert.equal(shortsParsed.playerResponse.keep, 'video');
  assert.equal(shortsParsed.contents.length, 2);
  assert.equal(
    shortsParsed.contents[1].reelItemRenderer.navigationEndpoint.reelWatchEndpoint.videoId,
    'real-short'
  );
});

test('YouTube player guard leaves player fetch responses intact', async () => {
  const { context, controller } = await createController({
    fetch: async url => new Response(JSON.stringify({
      adPlacements: [{ id: 'top' }],
      playerResponse: {
        adSlots: [{ id: 'slot' }],
        streamingData: { formats: [{ itag: 18 }] },
      },
      url,
    }), {
      headers: { 'content-type': 'application/json' },
      status: 200,
      statusText: 'OK',
    }),
  });

  assert.equal(controller.install(), true);
  const response = await context.fetch(`${youtubeOrigin}/youtubei/v1/player?key=x`);
  const body = await response.json();

  assert.deepEqual(body.adPlacements, [{ id: 'top' }]);
  assert.deepEqual(body.playerResponse.adSlots, [{ id: 'slot' }]);
  assert.deepEqual(body.playerResponse.streamingData, {
    formats: [{ itag: 18 }],
  });
  assert.equal(
    controller.isPlayerResponseUrl(`${youtubeOrigin}/youtubei/v1/player/ad_break`),
    true
  );
  assert.equal(
    controller.isPlayerResponseUrl(`${youtubeOrigin}/youtubei/v1/player/get_drm_license`),
    false
  );
});

test('YouTube player guard returns player fetch responses without wrapping or pre-reading the body', async () => {
  let jsonReads = 0;
  let textReads = 0;
  let cloneReads = 0;
  class CountingResponse extends Response {
    json() {
      jsonReads += 1;
      return super.json();
    }
    text() {
      textReads += 1;
      return super.text();
    }
    clone() {
      cloneReads += 1;
      return super.clone();
    }
  }
  const { context, controller } = await createController({
    Response: CountingResponse,
    fetch: async url => new CountingResponse(JSON.stringify({
      adPlacements: [{ id: 'pre' }],
      streamingData: { formats: [{ itag: 18 }] },
      url,
    }), {
      headers: { 'content-type': 'application/json' },
      status: 200,
      statusText: 'OK',
    }),
  });

  assert.equal(controller.install(), true);
  const response = await context.fetch(`${youtubeOrigin}/youtubei/v1/player?key=x`);

  assert.equal(jsonReads, 0);
  assert.equal(textReads, 0);
  assert.equal(cloneReads, 0);
  assert.equal(response.status, 200);

  const body = await response.json();
  assert.equal(jsonReads, 1);
  assert.equal(textReads, 0);
  assert.equal(cloneReads, 0);
  assert.deepEqual(body.adPlacements, [{ id: 'pre' }]);
  assert.deepEqual(body.streamingData, { formats: [{ itag: 18 }] });
});

test('YouTube player guard skips heavy player-response parsing when no ad metadata keys are present', async () => {
  let parseCount = 0;
  const { context, controller } = await createController({
    JSON: {
      parse(text) {
        parseCount += 1;
        return JSON.parse(text);
      },
      stringify: JSON.stringify,
    },
    fetch: async url => new Response(JSON.stringify({
      streamingData: { formats: [{ itag: 18 }] },
      videoDetails: { videoId: 'clean' },
      url,
    }), {
      headers: { 'content-type': 'application/json' },
      status: 200,
      statusText: 'OK',
    }),
  });

  assert.equal(controller.install(), true);
  const response = await context.fetch(`${youtubeOrigin}/youtubei/v1/player?key=x`);
  const body = await response.json();

  assert.equal(parseCount, 0);
  assert.deepEqual(body.streamingData, { formats: [{ itag: 18 }] });
  assert.equal(controller.textMayContainAdMetadata(JSON.stringify(body)), false);
});

test('YouTube player guard corrects only the armed SSAP restart loop shape', async () => {
  const withoutExperiment = await createController();

  assert.equal(withoutExperiment.controller.recordSsapRange({
    namespace: 'ssap',
    start: 0,
    end: 10000,
    id: 'ad-start',
  }), false);

  const { controller, video } = await createController({
    yt: {
      config_: {
        EXPERIMENT_FLAGS: {
          html5_enable_ssap_entity_id: true,
        },
      },
    },
  });

  assert.equal(controller.recordSsapRange({
    namespace: 'ssap',
    start: 10000,
    end: 30000,
    id: 'ad-break',
  }), false);
  assert.equal(controller.recordSsapRange({
    namespace: 'ssap',
    start: 0,
    end: 10000,
    id: 'ad-start',
  }), true);
  assert.equal(controller.recordSsapRange({
    namespace: 'ssap',
    start: 10000,
    end: 30000,
    id: 'ad-break',
  }), true);

  video.currentTime = 0;
  video.duration = 30;
  video.loop = true;
  assert.equal(controller.correctSsapLoop(), true);
  assert.ok(video.currentTime >= 10);
  assert.equal(video.loop, true);

  video.currentTime = 0;
  video.duration = 50;
  video.loop = true;
  assert.equal(controller.correctSsapLoop(), false);
  assert.equal(video.currentTime, 0);
});

test('YouTube player guard installs the global SSAP array hook only when the SSAP experiment is enabled', async () => {
  const { context, controller } = await createController();
  const nativePush = context.Array.prototype.push;

  assert.equal(controller.installSsapGuard(), false);
  assert.strictEqual(context.Array.prototype.push, nativePush);

  context.yt = {
    config_: {
      EXPERIMENT_FLAGS: {
        html5_enable_ssap_entity_id: true,
      },
    },
  };

  assert.equal(controller.installSsapGuard(), true);
  assert.notStrictEqual(context.Array.prototype.push, nativePush);

  const installedPush = context.Array.prototype.push;
  assert.equal(controller.installSsapGuard(), true);
  assert.strictEqual(context.Array.prototype.push, installedPush);
});

test('YouTube player guard keeps broad DOM and Array hooks opt-in by default', async () => {
  const { context, controller } = await createController();
  const nativeArrayPush = context.Array.prototype.push;
  const nativeAppendChild = context.Node.prototype.appendChild;

  assert.equal(controller.install(), true);

  assert.strictEqual(context.Array.prototype.push, nativeArrayPush);
  assert.strictEqual(context.Node.prototype.appendChild, nativeAppendChild);
  assert.equal(controller.getAbnormalityGuardStats().installed, true);
});

test('YouTube player guard suppresses targeted abnormality reset callbacks', async () => {
  const { context, controller } = await createController();
  let abnormalityRan = false;
  let sourceMatchedRan = false;
  let normalRan = false;
  function onAbnormalityDetected() {
    abnormalityRan = true;
  }
  function detectorContinuation() {
    const marker = 'adblock enforcement detected';
    sourceMatchedRan = true;
    return marker;
  }
  function normalContinuation() {
    normalRan = true;
  }

  normalContinuation.toString = () => {
    throw new Error('normal callback body should not be inspected');
  };

  assert.equal(controller.install(), true);
  let stats = controller.getAbnormalityGuardStats();
  assert.equal(stats.installed, true);
  assert.equal(stats.hits, 0);

  await context.Promise.resolve('x').then(onAbnormalityDetected);
  await context.Promise.resolve('x').then(detectorContinuation);
  await context.Promise.resolve('x').then(normalContinuation);

  assert.equal(abnormalityRan, false);
  assert.equal(sourceMatchedRan, false);
  assert.equal(normalRan, true);
  stats = controller.getAbnormalityGuardStats();
  assert.equal(stats.installed, true);
  assert.equal(stats.hits, 2);
});

test('YouTube player guard reset-lite shields enforcement storage without deleting user data', async () => {
  const { context, controller } = await createController();

  context.localStorage.setItem('yt-player-volume', '75');
  context.localStorage.setItem('yt-player-quality', 'hd1080');
  context.localStorage.setItem('yt-adblock-enforcement', 'wall');
  context.localStorage.setItem('playback_blocked_by_adblock', '1');
  context.sessionStorage.setItem('yt-player-session', 'keep');
  context.sessionStorage.setItem('blocker_detected_state', '1');

  assert.equal(controller.install(), true);
  let stats = controller.getStorageResetLiteStats();
  assert.equal(stats.installed, true);
  assert.equal(stats.reads, 0);
  assert.equal(stats.writes, 0);

  assert.equal(context.localStorage.getItem('yt-player-volume'), '75');
  assert.equal(context.localStorage.getItem('yt-player-quality'), 'hd1080');
  assert.equal(context.sessionStorage.getItem('yt-player-session'), 'keep');
  assert.equal(context.localStorage.getItem('yt-adblock-enforcement'), null);
  assert.equal(context.localStorage.getItem('playback_blocked_by_adblock'), null);
  assert.equal(context.sessionStorage.getItem('blocker_detected_state'), null);

  context.localStorage.setItem('yt-adblock-enforcement', 'new-wall');
  context.localStorage.setItem('yt-player-volume', '80');

  assert.equal(context.localStorage.map.has('yt-adblock-enforcement'), false);
  assert.equal(context.localStorage.getItem('yt-player-volume'), '80');
  assert.deepEqual(
    [0, 1, 2, 3].map(index => context.localStorage.key(index)).filter(Boolean),
    ['yt-player-volume', 'yt-player-quality']
  );
  stats = controller.getStorageResetLiteStats();
  assert.equal(stats.installed, true);
  assert.equal(stats.reads, 3);
  assert.equal(stats.writes, 1);
});

test('YouTube player guard does not reload or wipe profile data from a visible wall during install', async () => {
  const marks = [];
  let cookieWrites = 0;
  let reloads = 0;
  const document = {
    documentElement: {
      setAttribute(name, value) {
        marks.push({ name, value });
      },
    },
    body: {
      textContent: '',
    },
    addEventListener: () => {},
    querySelector(selector) {
      return String(selector).includes('ytd-enforcement-message-view-model')
        ? { textContent: "Ad blockers violate YouTube's Terms of Service" }
        : null;
    },
    get cookie() {
      return '';
    },
    set cookie(value) {
      cookieWrites += value ? 1 : 0;
    },
  };
  const { context, controller } = await createController({
    document,
    indexedDB: {
      databases: async () => [],
    },
    caches: {
      keys: async () => [],
      delete: async () => true,
    },
    navigator: {
      serviceWorker: {
        getRegistrations: async () => [],
      },
    },
    location: {
      hostname: 'www.youtube.com',
      href: `${youtubeOrigin}/watch?v=test`,
      origin: youtubeOrigin,
      pathname: '/watch',
      reload() {
        reloads += 1;
      },
    },
  });

  context.localStorage.setItem('yt-player-volume', '75');
  context.localStorage.setItem('yt-adblock-enforcement', 'wall');
  context.sessionStorage.setItem('talon.youtube.resetLite.reloaded.v3', '1');

  assert.equal(controller.install(), true);
  await Promise.resolve();
  await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));

  const stats = controller.getStorageResetLiteStats();
  assert.equal(context.sessionStorage.getItem('talon.youtube.resetLite.reloaded.v5'), null);
  assert.equal(context.localStorage.map.has('yt-player-volume'), true);
  assert.equal(context.localStorage.map.has('yt-adblock-enforcement'), false);
  assert.equal(reloads, 0);
  assert.equal(stats.persistentRuns, 0);
  assert.equal(stats.wallRecoveryReloads, 0);
  assert.equal(cookieWrites, 0);
  assert.equal(marks.some(entry => entry.value === 'wall-present'), false);
  assert.equal(marks.some(entry => entry.value === 'reloading'), false);
});

test('YouTube player guard does not install wall recovery observers during normal install', async () => {
  const marks = [];
  const mutationCallbacks = [];
  let cookieWrites = 0;
  let reloads = 0;
  let wallVisible = false;
  const document = {
    documentElement: {
      setAttribute(name, value) {
        marks.push({ name, value });
      },
    },
    body: {
      textContent: '',
    },
    addEventListener: () => {},
    querySelector(selector) {
      return wallVisible && String(selector).includes('ytd-enforcement-message-view-model')
        ? { textContent: "Ad blockers violate YouTube's Terms of Service" }
        : null;
    },
    get cookie() {
      return '';
    },
    set cookie(value) {
      cookieWrites += value ? 1 : 0;
    },
  };
  class HarnessMutationObserver {
    constructor(callback) {
      mutationCallbacks.push(callback);
    }
    observe() {}
    disconnect() {}
  }
  const { context, controller } = await createController({
    document,
    indexedDB: {
      databases: async () => [],
    },
    caches: {
      keys: async () => [],
      delete: async () => true,
    },
    navigator: {
      serviceWorker: {
        getRegistrations: async () => [],
      },
    },
    location: {
      hostname: 'www.youtube.com',
      href: `${youtubeOrigin}/watch?v=test`,
      origin: youtubeOrigin,
      pathname: '/watch',
      reload() {
        reloads += 1;
      },
    },
    MutationObserver: HarnessMutationObserver,
    setTimeout(callback, delay) {
      if ( Number(delay) <= 100 ) {
        callback();
      }
      return 1;
    },
  });

  context.localStorage.setItem('yt-player-volume', '75');
  assert.equal(controller.install(), true);
  assert.equal(reloads, 0);
  assert.equal(mutationCallbacks.length, 0);

  wallVisible = true;
  await Promise.resolve();
  await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));

  const stats = controller.getStorageResetLiteStats();
  assert.equal(context.sessionStorage.getItem('talon.youtube.resetLite.reloaded.v5'), null);
  assert.equal(context.localStorage.map.has('yt-player-volume'), true);
  assert.equal(reloads, 0);
  assert.equal(stats.persistentRuns, 0);
  assert.equal(stats.wallRecoveryReloads, 0);
  assert.equal(cookieWrites, 0);
  assert.equal(marks.some(entry => entry.value === 'wall-present'), false);
  assert.equal(marks.some(entry => entry.value === 'reloading'), false);
});

test('YouTube player guard explicit wall observer marks the wall without reload recovery', async () => {
  const marks = [];
  let reloads = 0;
  const document = {
    documentElement: {
      setAttribute(name, value) {
        marks.push({ name, value });
      },
    },
    body: {
      textContent: '',
    },
    addEventListener: () => {},
    querySelector(selector) {
      return String(selector).includes('ytd-enforcement-message-view-model')
        ? { textContent: "Ad blockers violate YouTube's Terms of Service" }
        : null;
    },
  };
  const { context, controller } = await createController({
    document,
    location: {
      hostname: 'www.youtube.com',
      href: `${youtubeOrigin}/watch?v=test`,
      origin: youtubeOrigin,
      pathname: '/watch',
      reload() {
        reloads += 1;
      },
    },
  });

  context.localStorage.setItem('yt-player-volume', '75');
  context.localStorage.setItem('yt-adblock-enforcement', 'wall');
  context.sessionStorage.setItem('talon.youtube.resetLite.reloaded.v5', '1');

  assert.equal(controller.install(), true);
  assert.equal(controller.installWallRecoveryObserver(), true);
  await Promise.resolve();
  await Promise.resolve();
  await new Promise(resolve => setTimeout(resolve, 0));

  const stats = controller.getStorageResetLiteStats();
  assert.equal(context.localStorage.map.has('yt-player-volume'), true);
  assert.equal(context.localStorage.map.has('yt-adblock-enforcement'), false);
  assert.equal(reloads, 0);
  assert.equal(stats.persistentRuns, 0);
  assert.equal(stats.wallRecoveryReloads, 0);
  assert.equal(marks.some(entry => entry.value === 'wall-present'), true);
  assert.equal(marks.some(entry => entry.value === 'wall-present-no-reload'), true);
  assert.equal(marks.some(entry => entry.value === 'reloading'), false);
});

test('YouTube player guard leaves YouTube detector timers untouched by default', async () => {
  const scheduledTimers = [];
  const { context, controller } = await createController({
    setTimeout(callback, delay, ...args) {
      scheduledTimers.push({ callback, delay, args });
      return scheduledTimers.length;
    },
  });
  function nativeLookingCallback() {}
  nativeLookingCallback.toString = () => 'function check() { [native code] }';
  function normalCallback() {}

  assert.equal(controller.install(), true);
  let stats = controller.getDetectorTimerGuardStats();
  assert.equal(stats.installed, false);
  assert.equal(stats.hits, 0);

  context.setTimeout(nativeLookingCallback, 17000, 'detector');
  context.setTimeout(normalCallback, 17000, 'normal');
  context.setTimeout(nativeLookingCallback, 16000, 'other-delay');

  assert.equal(scheduledTimers[0].delay, 17000);
  assert.deepEqual(scheduledTimers[0].args, ['detector']);
  assert.equal(scheduledTimers[1].delay, 17000);
  assert.equal(scheduledTimers[2].delay, 16000);
  stats = controller.getDetectorTimerGuardStats();
  assert.equal(stats.installed, false);
  assert.equal(stats.hits, 0);
});

test('YouTube player guard can explicitly bridge guarded fetch into new about:blank iframes', async () => {
  const { context, controller } = await createController();
  const nativeAppendChild = context.Node.prototype.appendChild;

  assert.equal(controller.install(), true);
  assert.strictEqual(context.Node.prototype.appendChild, nativeAppendChild);
  assert.equal(controller.installIframeFetchBridge(), true);
  const parent = new context.Node();
  const blankFrame = new context.HTMLIFrameElement('about:blank');
  const remoteFrame = new context.HTMLIFrameElement('https://example.com/frame.html');

  assert.notStrictEqual(blankFrame.contentWindow.fetch, context.fetch);
  context.Node.prototype.appendChild.call(parent, blankFrame);
  context.Node.prototype.appendChild.call(parent, remoteFrame);

  assert.strictEqual(blankFrame.contentWindow.fetch, context.fetch);
  assert.strictEqual(blankFrame.contentWindow.Request, context.Request);
  assert.strictEqual(remoteFrame.contentWindow.fetch, remoteFrame.originalFetch);
  assert.strictEqual(remoteFrame.contentWindow.Request, remoteFrame.originalRequest);
});

test('YouTube player guard is public-safe page-world runtime without remote code', async () => {
  const source = await readSource('js/scripting/youtube-player-guard.js');

  assert.match(source, /talonYoutubePlayerGuard/);
  assert.match(source, /response payloads intact/);
  assert.match(source, /installStorageResetLiteGuard/);
  assert.match(source, /SSAP_NAMESPACE/);
  assert.doesNotMatch(source, /chrome\.runtime|browser\.runtime|runtime\.getURL/);
  assert.doesNotMatch(source, /createElement\(['"]script['"]\)/);
  const privateComparatorToken = String.fromCharCode(99, 111, 102, 102, 101, 101);
  assert.doesNotMatch(source, new RegExp(`analytics|posthog|${privateComparatorToken}-break`, 'i'));
  const httpsPrefix = 'https:' + '//';
  assert.doesNotMatch(source, new RegExp(`${httpsPrefix}analytics|${httpsPrefix}${privateComparatorToken}-break`, 'i'));
});



test('YouTube guard stop restores owned hooks and captured wrappers become pass-through', async () => {
  const { context, controller } = await createController();
  const originalGet = context.Storage.prototype.getItem;
  const originalSet = context.Storage.prototype.setItem;
  const originalThen = context.Promise.prototype.then;
  controller.install();
  const capturedSet = context.Storage.prototype.setItem;
  const capturedThen = context.Promise.prototype.then;
  controller.stop(); controller.stop();
  assert.equal(context.Storage.prototype.getItem, originalGet);
  assert.equal(context.Storage.prototype.setItem, originalSet);
  assert.equal(context.Promise.prototype.then, originalThen);
  capturedSet.call(context.localStorage, 'yt-enforcement', 'allowed');
  assert.equal(context.localStorage.getItem('yt-enforcement'), 'allowed');
  let called = false;
  await capturedThen.call(context.Promise.resolve(), function onAbnormalityDetected() { called = true; });
  assert.equal(called, true);
  assert.equal(controller.install(), true);
  assert.equal(context.localStorage.getItem('yt-enforcement'), null);
  assert.equal(controller.isActive(), true);
});

test('YouTube guard teardown preserves a later site-owned hook and does not stack on legacy controllers', async () => {
  const { context, controller, source } = await createController();
  controller.install();
  const siteGet = function () { return 'site'; };
  context.Storage.prototype.getItem = siteGet;
  controller.stop();
  assert.equal(context.Storage.prototype.getItem, siteGet);
  let legacyRefresh = 0;
  const legacy = { refresh() { legacyRefresh++; } };
  context.TalonYoutubePlayerGuardController = legacy;
  vm.runInNewContext(source, context);
  assert.equal(context.TalonYoutubePlayerGuardController, legacy);
  assert.equal(legacyRefresh, 0);
});

test('YouTube guard removes hooks before page caching and waits for authorized reinstall', async () => {
  const events = new Map();
  const { context, controller, video } = await createController({
    addEventListener(type, handler) { events.set(type, handler); },
    removeEventListener(type, handler) { if (events.get(type) === handler) events.delete(type); },
  });
  const originalGet = context.Storage.prototype.getItem;
  const originalSet = context.Storage.prototype.setItem;
  const originalThen = context.Promise.prototype.then;
  controller.install();
  const capturedSet = context.Storage.prototype.setItem;
  events.get('pagehide')({ persisted: true });
  assert.equal(controller.isActive(), false);
  assert.equal(context.Storage.prototype.getItem, originalGet);
  assert.equal(context.Storage.prototype.setItem, originalSet);
  assert.equal(context.Promise.prototype.then, originalThen);
  capturedSet.call(context.localStorage, 'yt-enforcement', 'allowed while cached');
  events.get('pageshow')?.({ persisted: true });
  assert.equal(context.localStorage.getItem('yt-enforcement'), 'allowed while cached');
  assert.equal(controller.isActive(), false);
  assert.equal(video.currentTime, 0);
  assert.equal(controller.install(), true);
  assert.equal(controller.isActive(), true);
});

test('Native Skip callbacks work without changing DOM event trust and stop with policy', async () => {
  class Target {
    addEventListener(type, callback, options) { (this.events ||= []).push({type,callback,options}); }
    removeEventListener(type, callback) { this.events = (this.events || []).filter(e=>e.type!==type || e.callback!==callback); }
  }
  class Mouse {
    constructor(type, options) { Object.assign(this, options, {type,isTrusted:false}); }
    preventDefault() { this.defaultPrevented = true; }
  }
  let adShowing = true;
  let visible = true;
  const player = {classList:{contains:()=>adShowing}};
  const button = Object.assign(new Target(), {
    isConnected:true, matches:selector=>selector!==':disabled', closest:()=>player,
    getClientRects:()=>visible?[{}]:[], getAttribute:()=>null,
  });
  const { controller } = await createController({EventTarget:Target,MouseEvent:Mouse});
  const nativeAdd = Target.prototype.addEventListener;
  const nativeRemove = Target.prototype.removeEventListener;
  controller.install();
  let clicks = 0;
  const callback = function(event) {
    if (event.isTrusted === false) return;
    assert.equal(this,button);
    assert.equal(event.target,button);
    assert.equal(event.type,'click');
    assert.equal(event.composedPath()[0],button);
    clicks++;
  };
  button.addEventListener('click',callback);
  assert.equal(button.events[0].callback,callback,'native listeners must remain unwrapped');
  const softwareEvent = new Mouse('click',{});
  callback(softwareEvent);
  assert.equal(clicks,0,'an ordinary software event still has its original trust flag');
  let accepted = 0;
  const request={target:button,composedPath:()=>[button,player],preventDefault:()=>accepted++};
  assert.equal(controller.activateSkipControl(request),true);
  assert.equal(clicks,1);
  assert.equal(accepted,1);
  assert.equal(softwareEvent.isTrusted,false);
  visible=false;
  assert.equal(controller.activateSkipControl(request),false);
  visible=true; adShowing=false;
  assert.equal(controller.activateSkipControl(request),false);
  adShowing=true;
  const capturedAdd=Target.prototype.addEventListener;
  controller.stop();
  assert.equal(Target.prototype.addEventListener,nativeAdd);
  assert.equal(Target.prototype.removeEventListener,nativeRemove);
  assert.equal(controller.activateSkipControl(request),false);
  assert.equal(button.events[0].callback,callback);
  controller.install();
  assert.equal(controller.activateSkipControl(request),true,'same document can resume after policy restoration');
  button.removeEventListener('click',callback);
  assert.equal(controller.activateSkipControl(request),false,'removed callbacks cannot be invoked');
  controller.stop();
  capturedAdd.call(button,'click',callback);
  assert.equal(controller.activateSkipControl(request),false);
});

test('Native Skip honors listener removal while unclassified and during dispatch', async () => {
  class Target { addEventListener() {} removeEventListener() {} }
  const {controller} = await createController({EventTarget:Target, MouseEvent:class {}});
  controller.install();
  const player = {classList:{contains:()=>true}};
  let classified = true;
  const button = Object.assign(new Target(), {matches:selector=>selector!==':disabled' && classified, closest:()=>player,
    getAttribute:()=>null, getClientRects:()=>[{}]});
  const calls = [];
  const stale = () => calls.push('stale');
  const later = () => calls.push('later');
  button.addEventListener('click', stale, true);
  classified = false;
  button.removeEventListener('click', stale, {capture:true});
  classified = true;
  button.addEventListener('click', () => {
    calls.push('current');
    button.removeEventListener('click', later);
    button.addEventListener('click', later);
  });
  button.addEventListener('click', later);
  assert.equal(controller.activateSkipControl({target:button}), true);
  assert.deepEqual(calls, ['current']);
  controller.stop();
});

test('badge-only native Skip requires a visible badge and positive clock in the same player', async () => {
  class Target { addEventListener() {} removeEventListener() {} }
  class Mouse {}
  const {controller} = await createController({EventTarget:Target, MouseEvent:Mouse});
  controller.install();
  const player = {classList:{contains:()=>false}};
  const marker = {isConnected:true,closest:selector=>selector.includes('movie_player')?player:null,
    getClientRects:()=>[{width:50,height:20}]};
  const clock = {...marker,textContent:'0:21'};
  player.querySelectorAll = selector => selector === '.ytp-ad-badge' ? [marker] : [clock];
  const button = Object.assign(new Target(), {matches:s=>s!==':disabled',
    closest:s=>s.includes('movie_player')?player:null,getAttribute:()=>null,getClientRects:()=>[{}]});
  let calls = 0;
  button.addEventListener('click',()=>calls++);
  const click = () => controller.activateSkipControl({target:button});
  assert.equal(click(), true);
  marker.hidden = true;
  assert.equal(click(), false);
  marker.hidden = false;
  clock.textContent = '0:00';
  assert.equal(click(), false);
  clock.textContent = '1:42';
  clock.closest = () => ({});
  assert.equal(click(), false);
  clock.closest = marker.closest;
  clock.getClientRects = () => [];
  assert.equal(click(), false);
  assert.equal(calls, 1);
  controller.stop();
});

test('native Skip respects disabled fieldsets, capture order and immediate cancellation', async () => {
  class Target { addEventListener() {} removeEventListener() {} }
  class Mouse {
    stopPropagation() { this.cancelBubble = true; }
    stopImmediatePropagation() { this.stopPropagation(); }
  }
  const {controller} = await createController({EventTarget:Target, MouseEvent:Mouse});
  controller.install();
  const player = {classList:{contains:()=>true}};
  for (const mode of ['disabled','cancel','capture','capture cancel','ordinary','propagation']) {
    const button = Object.assign(new Target(), {matches:s=>s!==':disabled'||mode==='disabled',
      closest:()=>player, getAttribute:()=>null, getClientRects:()=>[{}]});
    const calls = [];
    const guard = event => {
      calls.push('guard');
      if (mode.includes('cancel')) event.stopImmediatePropagation();
      if (mode === 'propagation') event.stopPropagation();
    };
    if (!mode.startsWith('capture')) button.addEventListener('click',guard);
    button.addEventListener('click',()=>calls.push('advance'));
    if (mode.startsWith('capture')) button.addEventListener('click',guard,{capture:true});
    const accepted = controller.activateSkipControl({target:button});
    assert.equal(accepted, mode !== 'disabled', mode);
    assert.deepEqual(calls, mode === 'disabled' ? [] :
      mode.includes('cancel') ? ['guard'] : ['guard','advance'], mode);
  }
  controller.stop();
});

test('native Skip runs only after capture reaches the target and never retries a canceled dispatch', async () => {
  class Mouse {
    stopImmediatePropagation() { this.stopped = true; }
  }
  class Target {
    addEventListener(type, fn, capture) {
      if (type === 'click' && capture === true) this.capture = fn;
    }
    removeEventListener(type, fn) {
      if (this.capture === fn) this.capture = undefined;
    }
    dispatchEvent(event) {
      this.parent.capture?.(event);
      if (!event.stopped) this.capture?.(event);
      if (!event.stopped) this.action(event);
    }
  }
  const {controller} = await createController({EventTarget:Target, MouseEvent:Mouse});
  controller.install();
  try {
    for (const kind of ['once','ancestor','property','observer','removed','target']) {
      const parent = new Target();
      const player = {classList:{contains:()=>true}};
      const calls = [];
      const button = Object.assign(new Target(), {parent, matches:sel=>sel!==':disabled',closest:()=>player,
        getAttribute:()=>null,getClientRects:()=>[{}],action:()=>calls.push('action')});
      const guard = event => {
        calls.push('capture');
        if (kind !== 'observer') event.stopImmediatePropagation();
      };
      if (kind==='once') button.addEventListener('click', guard, {once:true});
      if (kind==='property') button.onclick = guard;
      if (kind==='target') button.addEventListener('click',guard,true);
      if (['ancestor','observer','removed'].includes(kind)) parent.addEventListener('click',guard,true);
      if (kind==='removed') parent.removeEventListener('click',guard,true);
      button.addEventListener('click',button.action);
      const result = controller.activateSkipControl({target:button});
      const handled = ['observer','ancestor','removed'].includes(kind);
      assert.equal(result,handled,kind);
      assert.deepEqual(calls,kind==='ancestor'?['capture']:kind==='observer'?['capture','action']:
        kind==='removed'?['action']:[],kind);
      assert.equal(button.capture,kind==='target'?guard:undefined,'no temporary listener left on '+kind);
    }
  } finally {controller.stop();}
});

test('Native Skip bridge ignores unrelated, once-only and aborted listeners', async () => {
  class Target { addEventListener() {} removeEventListener() {} }
  class Mouse { constructor(type) { this.type=type; } }
  const { controller }=await createController({EventTarget:Target,MouseEvent:Mouse});
  controller.install();
  const player={classList:{contains:()=>true}};
  const button=Object.assign(new Target(),{matches:selector=>selector!==':disabled',closest:()=>player,getAttribute:()=>null,getClientRects:()=>[{}]});
  let calls=0;
  button.addEventListener('click',()=>calls++,{once:true});
  const signal={aborted:false};
  button.addEventListener('click',()=>calls++,{signal});
  signal.aborted=true;
  assert.equal(controller.activateSkipControl({target:button}),false);
  button.matches=()=>false;
  button.addEventListener('click',()=>calls++);
  assert.equal(controller.activateSkipControl({target:button}),false);
  assert.equal(calls,0);
  controller.stop();
});

const sampleWatchId = 'TestClip012';
const sampleWatchURL = youtubeOrigin + '/watch?v=' + sampleWatchId;

function watchResponse(fresh) {
  return {
    playabilityStatus: {status: 'OK'},
    videoDetails: {videoId: sampleWatchId, lengthSeconds: '122', isLiveContent: false},
    streamingData: {
      serverAbrStreamingUrl: fresh ? 'second' : 'initial',
      adaptiveFormats: [
        {width: 1920, height: 1080, fps: 30}, {width: 1280, height: 720, fps: 30},
        {audioTrack: {id: 'en', audioIsDefault: true}},
        {audioTrack: {id: 'fr', audioIsDefault: false}},
      ],
    },
    playerConfig: {audioConfig: {}},
    captions: {playerCaptionsTracklistRenderer: {captionTracks: [{vssId: 'en', languageCode: 'en'}]}},
    adPlacements: [{adPlacementRenderer: {
      config: {adPlacementConfig: {kind: 'AD_PLACEMENT_KIND_START'}},
      renderer: {clientForecastingAdRenderer: {}},
    }}],
    adSlots: fresh ? [] : [{assigned: true}],
    playerAds: [{playerLegacyDesktopWatchAdsRenderer: {}}],
  };
}

async function watchHarness(options = {}) {
  const listeners = new Map(), timers = new Map(), requests = [], calls = [];
  let seq = 0;
  const add = (type, fn, opts) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
    opts?.signal?.addEventListener('abort', () => listeners.get(type).delete(fn), {once: true});
  };
  const remove = (type, fn) => listeners.get(type)?.delete(fn);
  const attrs = {'data-talon-youtube-guard-main': 'installed', 'data-talon-youtube-ad-skip': 'running'};
  const initial = watchResponse(false), fresh = watchResponse(true);
  const state = {ad: true, id: sampleWatchId, quality: 'auto', inline: false, active: true};
  const next = {currentVideoEndpoint: {watchEndpoint: {videoId: sampleWatchId}}};
  const progress = {allowSeeking: true, loaded: 0, current: 0, clipStart: 0, seekableStart: 0};
  const player = {
    isConnected: true, matches: () => state.ad, classList: {contains: k => k === 'buffering-mode'},
    getVideoData: () => ({video_id: state.id}), getProgressState: () => progress,
    getPlayerResponse: () => initial, getWatchNextResponse: () => next,
    getCurrentTime: () => video.currentTime, getPlayerState: () => -1,
    getPlaybackRate: () => video.playbackRate, isMuted: () => video.muted,
    getPreferredQuality: () => 'auto', getUserPlaybackQualityPreference: () => state.quality,
    isInline: () => state.inline, getPlaylistId: () => null,
    querySelector: selector => selector.startsWith('video') ? video : null,
    querySelectorAll: () => [video], loadVideoByPlayerVars: x => calls.push(x),
  };
  const video = {
    tagName: 'VIDEO', matches: () => true, closest: () => player, isConnected: true,
    currentSrc: 'blob:' + youtubeOrigin + '/ad', duration: 15, currentTime: 0, readyState: 4,
    muted: true, volume: 0.75, playbackRate: 16, buffered: {length: 1},
    paused: false, ended: false, seeking: false, error: null,
  };
  const doc = {
    visibilityState: 'visible', addEventListener: add, removeEventListener: remove,
    querySelector: () => null, getElementById: () => state.active ? player : null,
    documentElement: {getAttribute: key => attrs[key] ?? null, setAttribute: (key,value) => {attrs[key]=value;}},
  };
  let complete;
  const hold = new Promise(resolve => { complete = resolve; });
  const contextOptions = {
    document: doc, addEventListener: add, removeEventListener: remove,
    TextDecoder, AbortController, navigator: {onLine: true, connection: {}},
    location: new URL(sampleWatchURL),
    setTimeout(fn, ms) { timers.set(++seq,{fn,ms}); return seq; },
    clearTimeout: id => timers.delete(id),
    async fetch(url, opts) {
      requests.push({url, opts});
      if (options.hold) await hold;
      if (options.error) throw new Error('offline');
      const text = options.html ?? ('<html><script nonce="demo">var ytInitialPlayerResponse = ' +
        JSON.stringify(fresh) + ';<\/script><h1>not part of the data</h1></html>');
      const bytes = new TextEncoder().encode(text);
      let pos = 0;
      return {
        url, status: 200, redirected: false,
        headers: new Headers({'content-type':'text/html; charset=UTF-8'}),
        body: new ReadableStream({pull(c) {
          if (pos >= bytes.length) { c.close(); return; }
          const end = Math.min(pos + (options.chunk || 199),bytes.length);
          c.enqueue(bytes.slice(pos, end)); pos = end;
        }}),
        ...options.response,
      };
    },
  };
  const {context: win, controller} = await createController(contextOptions);
  win.top = options.frame ? {} : win;
  assert.equal(controller.install(), true);
  attrs['data-talon-youtube-guard-main'] = 'installed';
  const emit = (type, trusted = true) => {
    for (const fn of [...listeners.get(type) || []]) fn({type, target:video, isTrusted:trusted});
  };
  const fire = ms => {
    for (const [id, timer] of [...timers]) {
      if (timer.ms === ms) { timers.delete(id); timer.fn(); }
    }
  };
  const arm = (trusted = true) => emit('playing', trusted);
  const finish = (kind = 'skip') => {
    if (kind === 'skip') attrs['data-talon-youtube-skip-activations'] = '1';
    if (kind === 'end') {
      video.currentTime = video.duration; video.paused = true; video.ended = true;
      emit('pause');
    }
    state.ad = false;
    Object.assign(video, {currentSrc:'blob:' + youtubeOrigin + '/movie', currentTime:0, duration:NaN,
      playbackRate:1, readyState:0, muted:false, buffered:{length:0}, paused:false, ended:false});
    emit('loadstart');
  };
  const check = async () => { fire(180); await new Promise(resolve => setImmediate(resolve)); };
  const settle = async () => { complete(); await new Promise(resolve => setImmediate(resolve)); };
  return {win, doc, controller, video, player, state, attrs, next, initial, fresh, progress,
    requests, calls, emit, arm, finish, fire, check, settle};
}

for (const kind of ['skip', 'end']) {
  test('Watch startup uses the original player once after ' + kind, async () => {
    const h = await watchHarness({chunk:7});
    h.fresh.videoDetails.title = 'Braces { } and escaped "quotes" · 日本語';
    h.arm();
    h.finish(kind);
    await h.check();
    assert.equal(h.requests.length, 1);
    const {url, opts} = h.requests[0];
    assert.equal(url, sampleWatchURL);
    assert.equal(opts.mode, 'same-origin');
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.referrerPolicy, 'no-referrer');
    assert.equal(opts.cache, 'no-store');
    assert.equal(opts.priority, 'low');
    assert.equal(h.calls.length, 1);
    const args = h.calls[0];
    assert.equal(args.video_id, sampleWatchId);
    assert.equal(args.mute, 0);
    assert.equal(args.raw_watch_next_response, h.next);
    assert.deepEqual(JSON.parse(JSON.stringify(args.raw_player_response)), h.fresh);
    assert.deepEqual(h.initial, watchResponse(false));
    assert.equal(h.video.currentTime,0);
    assert.equal(h.video.playbackRate,1);
    h.state.ad = true;
    Object.assign(h.video,{currentSrc:'blob:'+youtubeOrigin+'/another',muted:true,playbackRate:16,readyState:4});
    h.arm();
    h.finish();
    await h.check();
    assert.equal(h.calls.length,1);
    assert.equal(h.requests.length,1);
  });
}

function secondAd(h, kind = 'finished', buffer = 10) {
  h.video.currentTime = 0.25;
  h.arm();
  if (kind === 'finished') {
    h.video.currentTime=h.video.duration;
    h.emit('timeupdate');
  }
  if (kind !== 'unconfirmed') {
    h.video.currentSrc='';
    h.emit('emptied');
  }
  Object.assign(h.video,{currentTime:0,currentSrc:'blob:'+youtubeOrigin+'/second',
    buffered:{length:1,end:()=>buffer}});
  h.emit('playing');
}

test('Watch startup can read during a second accelerated ad but only acts after confirmed handoff', async () => {
  for (const previous of ['finished','released']) {
    for (const transition of ['skip','end','none']) {
      const h=await watchHarness({chunk:3});
      secondAd(h,previous);
      h.emit('playing');
      await h.settle();
      assert.equal(h.requests.length,1,previous);
      assert.equal(h.calls.length,0);
      h.emit('pointerdown',false);
      h.finish(transition);
      assert.equal(h.calls.length,0);
      await h.check();
      assert.equal(h.requests.length,1);
      assert.equal(h.calls.length,Number(transition!=='none'));
    }
  }
});

test('The site can finish the second ad by releasing its source without an ended event',async()=>{
  for (const mode of ['released','sameRate','noProgress','firstAd','pause','error','seek','noSource']) {
    const h=await watchHarness();
    if (mode==='firstAd') h.arm();
    else secondAd(h,'released');
    if (mode!=='noProgress') {
      h.video.currentTime=1;
      h.emit('timeupdate');
    }
    h.state.ad=false;
    if (mode==='pause') h.emit('pause');
    if (mode==='error') h.emit('error');
    if (mode==='seek') h.emit('seeking');
    if (mode!=='sameRate') h.video.playbackRate=1;
    h.video.currentSrc='';
    h.emit('emptied');
    h.finish('none');
    if (mode==='noSource') h.video.currentSrc='';
    await h.check();
    assert.equal(h.calls.length,Number(mode==='released'),mode);
  }
});

test('A finished read survives the network timeout and still expires with the opening', async () => {
  for (const end of [2200,20000]) {
    const h=await watchHarness();
    secondAd(h);
    await h.settle();
    h.fire(end);
    assert.equal(h.requests[0].opts.signal.aborted,end===20000);
    h.finish('end');
    await h.check();
    assert.equal(h.calls.length,Number(end===2200));
    assert.equal(h.requests.length,1);
  }
});

test('Watch startup waits for the real transition if the first ad or buffer is uncertain', async () => {
  for (const [kind,buffer] of [['unconfirmed',10],['finished',0.5]]) {
    const h=await watchHarness();
    secondAd(h,kind,buffer);
    assert.equal(h.requests.length,0);
    h.finish();
    await h.check();
    assert.equal(h.requests.length,1);
    assert.equal(h.calls.length,1);
  }
});

test('Watch startup cancels speculative work on a third ad, early progress, interruption or expiry', async () => {
  for (const event of ['third','progress','noSkip','pause','keydown','pointerdown','yt-navigate-start',
    'visibilitychange','stop','timeout','error','seeking','enterpictureinpicture']) {
    const h=await watchHarness({hold:true});
    secondAd(h);
    assert.equal(h.requests.length,1);
    if (event==='third') {
      h.video.currentSrc='blob:'+youtubeOrigin+'/third';
      h.emit('playing');
    } else if (event==='progress') {
      h.finish();
      h.emit('loadedmetadata');
    } else if (event==='timeout') h.fire(2200);
    else if (event==='stop') h.controller.stop();
    else if (event!=='noSkip') h.emit(event);
    if (event!=='progress') h.finish(event==='noSkip'?'none':'skip');
    await h.check();
    await h.settle();
    assert.equal(h.requests[0].opts.signal.aborted,true,event);
    assert.equal(h.calls.length,0,event);
    assert.equal(h.requests.length,1,event);
  }
});

test('Watch startup cannot rearm on a later ad after a user interruption',async()=>{
  const h=await watchHarness();
  h.arm();
  h.emit('keydown');
  secondAd(h);
  h.finish();
  await h.check();
  assert.equal(h.requests.length,0);
  assert.equal(h.calls.length,0);
});

test('Watch startup yields to prompt media and explicit controls', async () => {
  for (const type of ['loadedmetadata','playing','pause','seeking','error','emptied','loadstart',
    'pointerdown','keydown','visibilitychange','fullscreenchange','touchstart','wheel',
    'yt-navigate-start','popstate','hashchange','enterpictureinpicture','pagehide']) {
    const h = await watchHarness();
    h.arm();
    h.finish();
    h.emit(type);
    await h.check();
    assert.equal(h.requests.length,0,type);
    assert.equal(h.calls.length,0,type);
  }
});

test('Watch startup leaves unconfirmed transitions, special URLs and unsupported players alone', async () => {
  const cases = {
    hidden:h=>{h.doc.visibilityState='hidden';},
    hiddenPlayer:h=>{h.player.hidden=true;},
    invisible:h=>{h.player.checkVisibility=()=>false;},
    inert:h=>{h.player.inert=true;},
    offline:h=>{h.win.navigator.onLine=false;},
    limited:h=>{h.win.navigator.connection.effectiveType='3g';},
    dataSaver:h=>{h.win.navigator.connection.saveData=true;},
    embedded:h=>{h.state.inline=true;},
    playlist:h=>{h.win.location.search+='&list=demo';},
    offset:h=>{h.win.location.search+='&t=20';},
    duplicate:h=>{h.win.location.search+='&v='+sampleWatchId;},
    clip:h=>{h.win.location.pathname='/clip/片段';},
    existingProgress:h=>{h.progress.current=5;},
    changedTitle:h=>{h.state.id='OtherClip01';},
    extraMedia:h=>{h.player.querySelectorAll=()=>[h.video,h.video];},
    noPlayer:h=>{h.state.active=false;},
    missingAPI:h=>{delete h.player.loadVideoByPlayerVars;},
    expired:h=>{h.attrs['data-talon-youtube-ad-skip']='stopped';},
    ineligible:h=>{h.attrs['data-talon-youtube-guard-main']='stopped';},
    speed:h=>{h.video.playbackRate=1.25;},
    manualQuality:h=>{h.state.quality='small';},
    live:h=>{h.initial.videoDetails.isLiveContent=true;},
    private:h=>{h.initial.videoDetails.isPrivate=true;},
    paid:h=>{h.initial.streamingData.licenseInfos=[{}];},
    blocked:h=>{h.initial.playabilityStatus.status='UNPLAYABLE';},
    suspended:h=>{h.video.paused=true;},
    buffered:h=>{h.video.buffered.length=1;},
    prompt:h=>{h.video.readyState=2;},
    seeking:h=>{h.video.seeking=true;},
    error:h=>{h.video.error={};},
  };
  for (const [why,change] of Object.entries(cases)) {
    for (const late of [false,true]) {
      const h = await watchHarness({hold:true});
      h.arm();h.finish();
      if (late) await h.check();
      change(h);
      if (!late) await h.check();
      await h.settle();
      assert.equal(h.requests.length,late?1:0,why);
      assert.equal(h.calls.length,0,why+' changed during read '+late);
    }
  }
  for (const type of ['frame','untrusted','missing-end','normal-rate','not-muted','mid-roll']) {
    const h = await watchHarness({frame:type==='frame'});
    if (type==='normal-rate') h.video.playbackRate=1;
    if (type==='not-muted') h.video.muted=false;
    if (type==='mid-roll') { h.state.ad=false;h.emit('playing');h.state.ad=true; }
    h.arm(type!=='untrusted');h.finish(type==='missing-end'?'none':'skip');
    await h.check();
    assert.equal(h.requests.length,0,type);
  }
});

test('Watch startup keeps native loading on mismatches in content, quality, captions, audio or navigation', async () => {
  const cases = {
    title:h=>{h.fresh.videoDetails.videoId='OtherClip01';},
    live:h=>{h.fresh.videoDetails.isLiveContent=true;},
    notReady:h=>{h.fresh.playabilityStatus.status='LOGIN_REQUIRED';},
    newAd:h=>{h.fresh.adSlots.push({assigned:true});},
    assignment:h=>{h.fresh.adPlacements[0].adPlacementRenderer.renderer={ad:{}};},
    unfamiliar:h=>{h.fresh.playerAds=[{ad:{}}];},
    extraAssignment:h=>{h.fresh.playerAds[0].anotherAd={};},
    unknownSlots:h=>{h.fresh.adSlots=null;},
    invalidPlacements:h=>{h.fresh.adPlacements={};},
    noAudio:h=>{delete h.fresh.playerConfig.audioConfig;},
    offset:h=>{h.fresh.playerConfig.playbackStartConfig={startSeconds:15};},
    length:h=>{h.fresh.videoDetails.lengthSeconds='115';},
    sameStream:h=>{h.fresh.streamingData.serverAbrStreamingUrl='initial';},
    fewerSizes:h=>{h.fresh.streamingData.adaptiveFormats.shift();},
    differentFPS:h=>{h.fresh.streamingData.adaptiveFormats[0].fps=24;},
    codec:h=>{h.fresh.streamingData.adaptiveFormats[0].mimeType='video/webm';},
    color:h=>{h.fresh.streamingData.adaptiveFormats[0].colorInfo={transferCharacteristics:'HDR'};},
    channels:h=>{h.fresh.streamingData.adaptiveFormats[2].audioChannels=1;},
    sampleRate:h=>{h.fresh.streamingData.adaptiveFormats[2].audioSampleRate='44100';},
    noSound:h=>{h.fresh.streamingData.adaptiveFormats.length=2;},
    timestamp:h=>{h.fresh.playerConfig.playbackStartConfig={startTimeMs:3000};},
    invalidOffset:h=>{h.fresh.playerConfig.playbackStartConfig={startSeconds:'unknown'};},
    playlistEndpoint:h=>{h.next.currentVideoEndpoint.watchEndpoint.playlistId='queue';},
    resumeEndpoint:h=>{h.next.currentVideoEndpoint.watchEndpoint.startTimeSeconds=25;},
    missingVoice:h=>{h.fresh.streamingData.adaptiveFormats.pop();},
    differentDefault:h=>{h.fresh.streamingData.adaptiveFormats[2].audioTrack.audioIsDefault=false;},
    missingCC:h=>{delete h.fresh.captions;},
    endscreens:h=>{h.fresh.endscreen={};},
    volume:h=>{h.video.volume=0.5;},
    mute:h=>{h.video.muted=true;},
    quality:h=>{h.state.quality='hd1080';},
    next:h=>{h.next.currentVideoEndpoint.watchEndpoint.videoId='OtherClip01';},
    changedSource:h=>{h.video.currentSrc+='-new';},
    url:h=>{h.win.location.search='?v=OtherClip01';},
    detach:h=>{h.video.isConnected=false;},
  };
  for (const [why,change] of Object.entries(cases)) {
    const h = await watchHarness({hold:true});
    h.arm();h.finish('end');await h.check();
    assert.equal(h.requests.length,1);
    change(h);
    await h.settle();assert.equal(h.calls.length,0,why);
    assert.equal(h.requests[0].opts.signal.aborted,true);
  }
});

test('Watch startup rejects unreadable, oversized, redirected and non-data responses', async () => {
  for (const options of [
    {error:true}, {response:{redirected:true}}, {response:{url:sampleWatchURL+'&extra'}},
    {response:{status:403}}, {response:{status:429}}, {response:{body:null}},
    {response:{headers:new Headers({'content-type':'application/json'})}},
    {response:{headers:new Headers({'content-type':'text/html','content-length':'2097153'})}},
    {html:'<script>var ytInitialPlayerResponse = {not valid}</script>'},
    {html:'<script>var ytInitialPlayerResponse = {"partial":'},
    {html:'<script>var ytInitialPlayerResponse = {"a":"'+ 'x'.repeat(2097152), chunk:65536},
    {html:'<script>var ytInitialPlayerResponse = window.unknown()</script>'},
  ]) {
    const h = await watchHarness(options);
    h.arm();h.finish();await h.check();
    assert.equal(h.calls.length,0);
    assert.equal(h.requests.length,1);
    assert.equal(h.requests[0].opts.signal.aborted,true);
  }
});

test('Watch startup stops work during a pending read and ignores late completions', async () => {
  for (const type of ['loadedmetadata','playing','pause','seeking','error','emptied','loadstart',
    'pointerdown','keydown','visibilitychange','fullscreenchange','touchstart','wheel',
    'yt-navigate-start','popstate','hashchange','enterpictureinpicture','pagehide','timeout','stop']) {
    const h = await watchHarness({hold:true});
    h.arm();
    h.finish();
    await h.check();
    assert.equal(h.requests.length,1);
    if (type==='stop') h.controller.stop();
    else if (type==='timeout') h.fire(2200);
    else h.emit(type);
    assert.equal(h.requests[0].opts.signal.aborted,true,type);
    await h.settle();
    assert.equal(h.calls.length,0,type);
  }
});
