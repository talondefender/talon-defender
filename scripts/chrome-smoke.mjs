import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { chromium } from 'playwright';
import { CHROME_REVIEW_URL, EDGE_REVIEW_URL } from '../shared/links.js';

const rootDir = process.cwd();
const args = process.argv.slice(2);
const argValue = name => args[args.indexOf(name) + 1];
const browserTarget = args.includes('--browser') ? argValue('--browser') : 'chrome';
if (![ 'chrome', 'edge' ].includes(browserTarget)) { throw new Error('unsupported browser target'); }
const packageDir = path.resolve(rootDir, args.includes('--dir') ? argValue('--dir') :
  browserTarget === 'edge' ? 'dist/edge-extension' : 'dist/extension');
let distDir = packageDir;
const existingPackage = args.includes('--existing-package');
const required = args.includes('--required') || process.env.TALON_CHROME_SMOKE_REQUIRED === '1';
const headed = !args.includes('--headless') && process.env.TALON_CHROME_SMOKE_HEADLESS !== '1';
const expectedMajor = args.includes('--expect-major') ? Number(argValue('--expect-major')) : 0;
const reportPath = args.includes('--report') ? path.resolve(argValue('--report')) : '';
const MODE_NONE = 0;
const MODE_OPTIMAL = 2;
const TRUSTED_DIRECTIVE_BASE_RULE_ID = 8000000;
const PAYWALL_DYNAMIC_RULE_ID = 8500000;
const CONTROL_PAGE_PATH = 'web_accessible_resources/noop.html';
const DEFAULT_RULESET_IDS = [
  'ublock-filters',
  'talon-youtube-allow',
  'talon-site-fixes',
  'easylist',
  'easyprivacy',
  'talon-privacy',
  'ublock-badware',
  'urlhaus-full',
];

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const exists = async filePath => {
  if (!filePath) { return false; }
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
};

const assert = (condition, message) => {
  if (condition) { return; }
  throw new Error(message);
};

const runPackage = () => {
  const result = spawnSync(process.execPath, [browserTarget === 'edge' ? 'scripts/package-edge-extension.mjs' : 'scripts/package-extension.mjs'], {
    cwd: rootDir,
    stdio: 'inherit',
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(`package-extension failed with exit code ${result.status}`);
  }
};

async function testBannerPreview(context, control, state) {
  const page = await context.newPage();
  let keepForRestoration = false;
  const marker = '[data-talon-banner-preview]';
  const buttonHost = slot => marker + ':has(+ ' + slot + '),' + slot + ' > ' + marker +
    ',' + marker + ':has(+ .ad-wrapper ' + slot + ')';
  const frame = '<iframe id="google_ads_iframe_fixture" srcdoc="Banner"></iframe>';
  const markup = '<!doctype html><style>iframe{width:100%;height:90px;border:0;display:block} .slot{width:728px;max-width:100%}</style>' +
    '<div class="slot" id="div-gpt-ad-mixed"><p>Publisher content</p>' + frame + '</div>' +
    '<div class="slot"><iframe id="ordinary" srcdoc="Article embed"></iframe></div>' +
    '<div class="ad-wrapper" style="min-height:110px;padding:8px"><div class="slot" id="div-gpt-ad-demo"></div></div>' +
    '<div class="slot" id="div-gpt-ad-lazy"></div>' +
    '<button id="later">Load banner</button>' +
    '<script>document.addEventListener("click", e => { if (e.target.closest(".slot")) e.stopPropagation(); }, true);</script>';
  await page.route('https://*.test/**', route => route.fulfill({ contentType: 'text/html', body: markup }));
  const addBanner = () => page.locator('#div-gpt-ad-demo').evaluate((el, html) => { el.innerHTML = html; }, frame);
  const open = async hostname => {
    await page.goto('https://' + hostname + '/');
    await page.bringToFront();
    await addBanner();
  };
  try {
    await open('banner-preview.test');
    if (state !== 'expired') {
      await page.waitForTimeout(800);
      assert(await page.locator(marker).count() === 0, state + ' customer saw a banner prompt');
      if (state === 'trial') {
        await sendRuntimeMessage(control, { what:'setFilteringMode', hostname:'allowed-publisher.test', level:MODE_NONE });
        assert(await sendRuntimeMessage(control, { what:'getFilteringMode', hostname:'allowed-publisher.test' }) === MODE_NONE,
          'could not prepare Allowed Site before expiry');
      }
      return;
    }
    const visible = page.locator(buttonHost('#div-gpt-ad-demo'));
    const offer = page.locator('[data-talon-banner-offer]');
    const key = 'bannerManualHideOfferV1';
    const frameLocator = page.locator('#div-gpt-ad-demo iframe');
    const readControl = async (kind, slot = '#div-gpt-ad-demo') => control.evaluate(async ({id, kind, selector}) => {
      const [row] = await chrome.scripting.executeScript({target:{tabId:id}, args:[kind, selector], func: (kind, selector) => {
        const host = document.querySelector(selector);
        const root = chrome.dom.openOrClosedShadowRoot(host);
        const element = root.querySelector(kind === 'hide' ? 'button' : 'a');
        const rect = element.getBoundingClientRect();
        const frame = document.querySelector('#div-gpt-ad-demo iframe').getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2, name: element.textContent,
          ariaLabel: element.getAttribute('aria-label'), title: element.title,
          href: element.href, rel: element.rel, controls: root.querySelectorAll('a,button').length,
          copy: root.querySelector('p')?.textContent, logo: root.querySelector('img')?.getAttribute('src'),
          aboveAd: rect.bottom <= frame.top + 1,
          inFlow: kind === 'offer' && host.nextElementSibling?.matches('.ad-wrapper[data-talon-banner-collapsed]') && getComputedStyle(host).position === 'relative',
          dismiss: root.querySelector('.dismiss')?.getAttribute('aria-label'),
          adExposed: kind !== 'hide' || document.elementFromPoint(frame.left+frame.width/2, frame.top+frame.height/2)?.tagName === 'IFRAME' };
      }});
      return row.result;
    }, { id: await getTabIdForUrl(control, page.url()), kind, selector: kind === 'hide' ? buttonHost(slot) : '[data-talon-banner-offer]' });
    const waitCount = hides => waitFor('durable manual hide count ' + hides, async () => {
      const state = (await getLocalStorage(control, [key]))[key];
      return state?.hides === hides ? state : null;
    });
    async function hideAd({ restartWorker = false } = {}) {
      await visible.waitFor();
      const action = await readControl('hide');
      assert(action.name && action.controls === 1 && !action.href && action.adExposed && action.aboveAd, 'hide button obscured the ad or exposed checkout');
      if (restartWorker) {
        assert(await stopExtensionServiceWorker(context, control, new URL(control.url()).hostname), 'could not stop worker before manual hide');
      }
      await page.mouse.click(action.x, action.y);
      await frameLocator.waitFor({ state:'hidden' });
      await visible.waitFor({ state:'detached' });
    }
    async function expectQuiet(count) {
      const state = await waitCount(count);
      assert(await offer.count() === 0, 'unexpected automatic blocking offer');
      return state;
    }

    await visible.waitFor();
    assert(await page.locator(buttonHost('#div-gpt-ad-mixed')).count() === 0, 'preview covered editorial content');
    await page.waitForTimeout(5500);
    assert(await frameLocator.isVisible() && !await offer.count(), 'ad or offer changed without a click');
    await page.locator('#div-gpt-ad-lazy').evaluate(el => { el.style.minHeight = '80px'; });
    await page.locator(buttonHost('#div-gpt-ad-lazy')).waitFor();
    const expectedLabel = await control.evaluate(() => chrome.i18n.getMessage('bannerPreviewHide'));
    for (const slot of ['#div-gpt-ad-demo', '#div-gpt-ad-lazy']) {
      const button = await readControl('hide', slot);
      assert([button.name, button.ariaLabel, button.title].every(label => label === expectedLabel),
        'inconsistent manual-hide label for ' + slot);
    }
    const below = page.locator('#later');
    const before = (await below.boundingBox()).y;
    // Rotate the ad on the next task after the real mouse release. The click
    // must collapse the reservation before the publisher replaces the slot.
    await page.evaluate(() => window.addEventListener('pointerup', () => setTimeout(() => {
      const slot = document.querySelector('#div-gpt-ad-demo');
      const wrapper = slot.closest('.ad-wrapper');
      wrapper.dataset.hiddenBeforeRotation = String(wrapper.getBoundingClientRect().height === 0);
      slot.replaceWith(slot.cloneNode(true));
    }, 0), { capture: true, once: true }));
    await hideAd({ restartWorker: true });
    await page.locator('.ad-wrapper[data-hidden-before-rotation="true"]').waitFor({ state:'attached' });
    await expectQuiet(1);
    assert(before - (await below.boundingBox()).y >= 110, 'ad wrapper still reserved space after hide');
    const wrapper = page.locator('.ad-wrapper');
    await wrapper.evaluate(el => {
      el.removeAttribute('data-talon-banner-collapsed');
      el.style.setProperty('display', 'grid', 'important');
    });
    await page.waitForFunction(() => {
      const el = document.querySelector('.ad-wrapper');
      return el.hasAttribute('data-talon-banner-collapsed') && el.getBoundingClientRect().height === 0;
    });
    await wrapper.evaluate(el => el.replaceWith(el.cloneNode(true)));
    await page.locator('.ad-wrapper').evaluate(wrapper => {
      const story = document.createElement('p');
      story.id = 'rotated-story';
      story.textContent = 'Publisher story';
      wrapper.append(story);
    });
    await page.locator('#rotated-story').waitFor({ state: 'visible' });
    assert(await wrapper.evaluate(el => el.style.display === 'grid' && el.style.getPropertyPriority('display') === 'important'),
      'releasing the cloned wrapper lost the publisher display setting');
    assert(await frameLocator.isHidden(), 'restoring publisher content also restored the hidden ad');
    assert(await page.locator(buttonHost('#div-gpt-ad-lazy')).isVisible(), 'hiding one slot removed the other control');
    assert(await page.locator('#ordinary').isVisible(), 'ordinary iframe was hidden');
    await addBanner();
    await frameLocator.waitFor({ state:'hidden' });
    assert((await getLocalStorage(control, [key]))[key].hides === 1, 'ad rotation counted a second hide');
    await page.locator('#div-gpt-ad-mixed p').evaluate(el => el.remove());
    await page.locator(buttonHost('#div-gpt-ad-mixed')).waitFor();
    assert(await page.locator(marker).count() === 2, 'multiple eligible slots did not get independent controls');
    await page.reload();
    await addBanner();
    await visible.waitFor();
    assert(await frameLocator.isVisible(), 'refresh did not restore the banner');

    await open('allowed-publisher.test');
    await page.waitForTimeout(650);
    assert(!await page.locator(marker).count(), 'Allowed Site received a preview');
    await open('another-publisher.test');
    await hideAd();
    await expectQuiet(2);
    assert(await stopExtensionServiceWorker(context, control, new URL(control.url()).hostname), 'could not test persisted hides after worker restart');
    await open('third-publisher.test');
    await hideAd();
    await offer.waitFor();
    await waitCount(0);
    const details = await readControl('offer');
    assert(details.controls === 2 && details.dismiss && details.inFlow && details.logo?.endsWith('/icons/icon128.png') &&
      details.copy === 'Ad hidden. To hide ads automatically, activate Talon Defender.' &&
      details.name === 'activate Talon Defender' && details.rel.includes('noreferrer'), 'offer copy or link attributes invalid');
    assert(details.href === 'https://talondefender.com/en/checkout/?source=banner_expired_overlay',
      'banner activation link must open localized checkout with its overlay source');
    await context.route(details.href, route => route.fulfill({contentType:'text/html', body:'<title>Checkout test</title>'}));
    try {
      const newTab = page.waitForEvent('popup');
      await page.mouse.click(details.x, details.y);
      const checkout = await newTab;
      await checkout.waitForURL(details.href);
      assert(await checkout.evaluate(() => document.referrer === ''), 'publisher was sent to checkout');
      await checkout.close();
    } finally { await context.unroute(details.href); }
    await page.bringToFront();
    for (const count of [1,2]) {
      await open('banner-preview.test');
      await hideAd();
      await expectQuiet(count);
    }
    await open('third-publisher.test');
    await visible.waitFor();
    assert(!await offer.count(), 'viewing the sixth ad displayed an offer before a hide');
    await control.evaluate(async ({id,selector}) => chrome.scripting.executeScript({target:{tabId:id}, args:[selector], func: selector => {
      const host = document.querySelector(selector);
      chrome.dom.openOrClosedShadowRoot(host).querySelector('button').focus();
    }}), {id:await getTabIdForUrl(control, page.url()), selector:buttonHost('#div-gpt-ad-demo')});
    await page.keyboard.press('Enter');
    await offer.waitFor();
    await waitCount(0);
    await page.keyboard.press('Tab');
    const offerLinkFocused = await control.evaluate(async id => {
      const [row] = await chrome.scripting.executeScript({target:{tabId:id}, func: () => {
        const host = document.querySelector('[data-talon-banner-offer]');
        return document.activeElement === host && chrome.dom.openOrClosedShadowRoot(host).activeElement?.localName === 'a';
      }});
      return row.result;
    }, await getTabIdForUrl(control, page.url()));
    assert(offerLinkFocused, 'Tab did not reach the paid offer');
    await page.keyboard.press('Escape');
    await offer.waitFor({ state:'detached' });
    assert(await page.evaluate(() => document.activeElement.hasAttribute('data-talon-hide-status')), 'Escape lost the reading position');
    await page.evaluate(() => {
      const widget = document.createElement('section');
      widget.id = 'mixed-widget';
      widget.className = 'trc_rbox_container';
      widget.innerHTML = '<div class="trc_rbox trc-content-sponsored"><div style="display:flow-root;overflow:hidden">' +
        '<div class="videoCube syndicatedItem" id="sponsored-tile" style="float:left;width:200px"><div style="height:80px">Sponsored story</div></div>' +
        '<div class="videoCube" id="editorial-tile">Publisher story</div></div></div>';
      document.body.append(widget);
    });
    await page.locator('#sponsored-tile > ' + marker).waitFor();
    // An older build could leave three hides pending during its cooldown.
    await setLocalStorage(control, {[key]:{hides:3,lastOfferMs:Date.now()}});
    const tileAction = await readControl('hide', '#sponsored-tile');
    await page.mouse.click(tileAction.x, tileAction.y);
    await page.locator('[data-talon-banner-offer]:has(+ #mixed-widget)').waitFor();
    const migrated = await waitCount(0);
    assert(!('lastOfferMs' in migrated), 'legacy cooldown timestamp still stored');
    assert(await page.locator('#editorial-tile').isVisible(), 'inline confirmation removed an editorial tile');
    const closePoint = await control.evaluate(async id => {
      const [row] = await chrome.scripting.executeScript({target:{tabId:id},func:async () => {
        const host = document.querySelector('[data-talon-banner-offer]');
        const shadow = chrome.dom.openOrClosedShadowRoot(host);
        await shadow.querySelector('img').decode();
        const rect = shadow.querySelector('.dismiss').getBoundingClientRect();
        return {x:rect.x+rect.width/2, y:rect.y+rect.height/2};
      }});
      return row.result;
    }, await getTabIdForUrl(control, page.url()));
    await page.mouse.click(closePoint.x, closePoint.y);
    await offer.waitFor({state:'detached'});
    assert(await page.locator('#sponsored-tile').isHidden(), 'dismissing the confirmation restored the ad');
    const layoutPage = await context.newPage();
    try {
      // This site is identified solely by its bundled cosmetic rule. Its two
      // ad cells share a grid with a story and must remain independent.
      await layoutPage.route('https://www.ctvnews.ca/**', route => route.fulfill({contentType:'text/html',
        body:'<main style="display:grid;grid-template-columns:1fr 1fr"><div class="b-ads-custom" style="min-height:180px"></div>' +
          '<article><h2>Keep this story</h2></article><div class="b-ads-custom" style="min-height:180px"></div></main>'}));
      await layoutPage.goto('https://www.ctvnews.ca/');
      const first = layoutPage.locator('.b-ads-custom').first();
      await first.locator(marker).waitFor();
      // A late creative must stay at its normal offset inside the fixed cell.
      await first.evaluate((el, html) => {
        const slot = document.createElement('div');
        slot.id = 'div-gpt-ad-late';
        slot.innerHTML = html;
        el.append(slot);
      }, frame);
      assert(await first.evaluate(el => Math.abs(el.querySelector('iframe').getBoundingClientRect().top -
        el.getBoundingClientRect().top) < 1), 'manual control displaced a creative inside a grid cell');
      await layoutPage.keyboard.press('Tab');
      await layoutPage.keyboard.press('Enter');
      await first.waitFor({state:'hidden'});
      assert(await layoutPage.locator('.b-ads-custom').last().isVisible() && await layoutPage.locator('h2').isVisible(),
        'manual cosmetic rule hid another ad or story');
      // No site-specific rules. The reservation holds the space even before
      // the auction fills; the publisher can later remount its creative.
      await layoutPage.route('https://layout-publisher.test/**', route => route.fulfill({contentType:'text/html',
        body:'<main><div data-ad-unit="leader" style="min-height:220px"><div class="publisher-layout">' +
          '<p>Advertisement</p><div class="publisher-stage"><div id="div-gpt-ad-first"></div></div></div></div>' +
          '<article><h2>Next story</h2></article><div class="ad-wrapper" style="min-height:150px">' +
          '<div id="div-gpt-ad-neighbor"></div></div></main>'}));
      await layoutPage.goto('https://layout-publisher.test/');
      const shell = layoutPage.locator('[data-ad-unit="leader"]');
      const story = layoutPage.locator('article');
      await layoutPage.locator(marker).first().waitFor();
      const storyTop = await story.evaluate(el => el.getBoundingClientRect().top);
      const countAfterHide = ((await getLocalStorage(control, [key]))[key].hides + 1) % 3;
      await layoutPage.keyboard.press('Tab');
      await layoutPage.keyboard.press('Enter');
      await shell.waitFor({state:'hidden'});
      assert(await story.evaluate(el => el.getBoundingClientRect().top) <= storyTop - 180,
        'next story did not reclaim the ad reservation');
      await waitCount(countAfterHide);
      await layoutPage.locator('.publisher-stage').evaluate((el, html) => {
        el.innerHTML = '<div id="div-gpt-ad-replaced">' + html + '</div>';
      }, frame);
      await layoutPage.waitForTimeout(250);
      assert(await shell.isHidden() && await layoutPage.locator('.ad-wrapper').isVisible() &&
        await layoutPage.locator(marker).count() === 1, 'rotated creative restored a reservation or affected a different ad');
      assert((await getLocalStorage(control, [key]))[key]?.hides === countAfterHide, 'ad rotation counted another hide');
      await shell.evaluate(el => el.insertAdjacentHTML('beforeend','<h2>New editorial content</h2>'));
      await shell.locator('h2').waitFor({state:'visible'});
      assert(await layoutPage.locator('#div-gpt-ad-replaced').isHidden(), 'ad returned when its container gained a story');
      await layoutPage.route('https://www.cbc.ca/**', route => route.fulfill({contentType:'text/html',
        body:'<section class="sectionContainer" style="padding-bottom:20px"><div class="sectionContainer-wrapper">' +
          '<div class="sectionContainer-main"><div class="adContainer-fixture intercept-fixture" style="height:290px">' +
          '</div></div></div></section><article>Next story</article>'}));
      await layoutPage.goto('https://www.cbc.ca/');
      const section = layoutPage.locator('section');
      await layoutPage.locator(marker).waitFor();
      await layoutPage.keyboard.press('Tab');
      const tabId = await getTabIdForUrl(control, layoutPage.url());
      const buttonPosition = () => control.evaluate(async id => {
        const [row] = await chrome.scripting.executeScript({ target:{tabId:id}, func:() => {
          const hosts = document.querySelectorAll('[data-talon-banner-preview]');
          const host = hosts[0];
          const button = chrome.dom.openOrClosedShadowRoot(host).querySelector('button');
          const rect = button.getBoundingClientRect();
          const shell = document.querySelector('section').getBoundingClientRect();
          return [hosts.length, document.activeElement === host, rect.top - shell.top,
            shell.right - rect.right, rect.width, rect.height];
        }});
        return row.result;
      }, tabId);
      const initial = await buttonPosition();
      assert(initial[0] === 1 && initial[1], 'empty reservation missing keyboard-accessible hide button');
      const labelMarkup = '<div class="ad-label-wrapper" style="position:absolute;left:50%">Advertisement <button>Report</button></div>';
      const slot = section.locator('.adContainer-fixture');
      await slot.evaluate((el, html) => { el.innerHTML = html; }, labelMarkup + '<div id="div-gpt-ad-test">' + frame + '</div>');
      // Allow the content script's debounced mutation reconciliation to run.
      await layoutPage.waitForTimeout(180);
      assert(JSON.stringify(await buttonPosition()) === JSON.stringify(initial), 'hide button moved or lost focus when the ad filled');
      await slot.locator('.ad-label-wrapper').evaluate(el => el.remove());
      await layoutPage.waitForTimeout(180);
      await slot.evaluate((el, html) => el.insertAdjacentHTML('afterbegin', html), labelMarkup);
      await layoutPage.waitForTimeout(180);
      assert(JSON.stringify(await buttonPosition()) === JSON.stringify(initial), 'ad label refresh moved the hide button');
      assert(await section.evaluate(el => el.getBoundingClientRect().height) === 310, 'control grew the reserved ad section');
      await layoutPage.keyboard.press('Enter');
      await section.waitFor({state:'hidden'});
      assert(await layoutPage.locator('article').isVisible(), 'hiding an ad also hid the following story');
      await section.locator('.sectionContainer-main').evaluate(el => {
        const story = document.createElement('h2');
        story.textContent = 'Late story';
        el.append(story);
      });
      await section.locator('h2').waitFor({state:'visible'});
      assert(await section.locator('iframe').isHidden(), 'restoring a mixed section also restored its hidden creative');

      await layoutPage.route('https://reserved-banner.test/**', route => route.fulfill({contentType:'text/html',
        body:'<header><div class="masthead-banner-ad-container layout" style="min-height:295px"><aside data-ad-slot="true">' +
          '<div id="dfp-ad-leader" style="width:0;height:0"></div></aside></div><nav>News</nav></header>' +
          '<main><h1>Article</h1><div id="dfp-ad-mixed"><p>Keep this editorial text</p></div></main>'}));
      await layoutPage.goto('https://reserved-banner.test/');
      const mastheadAd = layoutPage.locator('.masthead-banner-ad-container');
      const mastheadButton = layoutPage.locator(marker);
      await mastheadButton.waitFor();
      await layoutPage.locator('#dfp-ad-leader').evaluate(slot => {
        slot.style.cssText = 'width:728px;height:110px';
        slot.innerHTML = '<div class="ad-slot__label">Advertisement</div>' +
          '<div id="google_ads_iframe_rich__container__"><iframe id="google_ads_iframe_rich" hidden></iframe></div>';
      });
      // Some auctions expand outside the delivery iframe after the button has appeared.
      const creativeContainer = layoutPage.locator('#google_ads_iframe_rich__container__');
      await creativeContainer.evaluate(el => {
        el.insertAdjacentHTML('beforeend','<div><div><iframe title="Display creative" srcdoc="Ad"></iframe></div></div>');
      });
      await layoutPage.waitForTimeout(180);
      assert(await mastheadButton.count() === 1 && await mastheadButton.isVisible() &&
        await creativeContainer.locator('[title="Display creative"]').isVisible(),
        'the filled creative and its single manual button must both remain visible before a click');
      await layoutPage.locator('#dfp-ad-mixed').evaluate(el => {
        el.insertAdjacentHTML('beforeend','<div id="google_ads_iframe_other__container__"><p>Editorial caption</p>' +
          '<iframe id="google_ads_iframe_different"></iframe></div>');
      });
      await layoutPage.waitForTimeout(180);
      assert(await mastheadButton.count() === 1, 'creative authorized a manual hide on a mixed editorial slot');
      const nav = layoutPage.locator('nav');
      const navBefore = await nav.evaluate(el => el.getBoundingClientRect().top);
      await layoutPage.keyboard.press('Tab');
      await layoutPage.keyboard.press('Enter');
      await mastheadAd.waitFor({state:'hidden'});
      assert(await nav.isVisible() && await nav.evaluate(el => el.getBoundingClientRect().top) <= navBefore - 250 &&
        await layoutPage.locator('h1').isVisible() && await layoutPage.locator('#dfp-ad-mixed > p').isVisible() &&
        await layoutPage.getByText('Editorial caption').isVisible(),
        'manual hide failed to reclaim the masthead reservation or removed neighboring content');
      await layoutPage.reload();
      await mastheadButton.waitFor();
      // Chrome may leave listeners on an old tab after an unpacked reload.
      // Force the synchronous failure in that tab's isolated world.
      await control.evaluate(async id => {
        await chrome.scripting.executeScript({target:{tabId:id}, func:() => {
          const send = chrome.runtime.sendMessage.bind(chrome.runtime);
          chrome.runtime.sendMessage = (request, ...args) => {
            if (request.what === 'getBannerPreviewPolicy') throw new Error('Extension context invalidated.');
            return send(request, ...args);
          };
          window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true}));
        }});
      }, await getTabIdForUrl(control, layoutPage.url()));
      await mastheadButton.waitFor({state:'detached'});
      assert(await mastheadAd.isVisible(), 'losing the extension context collapsed the ad');
    } finally { await layoutPage.close(); }
    keepForRestoration = true;
    return page;
  } finally { if (!keepForRestoration) await page.close(); }
}

async function testCompilerPolicy(context, extensionId) {
  const page = await context.newPage();
  try {
    await page.goto('chrome-extension://' + extensionId + '/js/offscreen/compile-filters.html');
    const result = await page.evaluate(async () => {
      const { compileFilters, toMv3Data } = await import('./compile-filters.js');
      const filters = 'example.com##+js(set-constant, talonParityProbe, true)\nexample.com##.sponsored';
      const compiled = await toMv3Data('sandbox', compileFilters('sandbox', filters, {
        localSource: true, nativeCssHas: true, trustedSource: true,
      }));
      const violation = new Promise(resolve => {
        document.addEventListener('securitypolicyviolation', event => {
          if (event.effectiveDirective === 'connect-src') resolve(event.blockedURI);
        });
        setTimeout(() => resolve(''), 3000);
      });
      await fetch('https://example.invalid/compiler-policy-check').catch(() => {});
      return { scripts: [...compiled.isolated ?? [], ...compiled.main ?? []].map(s => s.id),
        blocked: await violation };
    });
    assert(result.scripts.some(id => id.endsWith('-scriptlets')), 'packaged scriptlet failed to compile');
    assert(result.scripts.some(id => id.includes('cosmetic') || id.includes('css')), 'packaged cosmetic filter failed to compile');
    assert(result.blocked.startsWith('https://example.invalid'), 'compiler did not enforce connect-src');
  } finally {
    await page.close();
  }
}

async function testCheckoutActivation(context, extensionId) {
  const checkout = await context.newPage();
  const key = 'TD-1234-5678-9ABC-DEFG';
  async function send(body) {
    return checkout.evaluate(async ({ id, body }) => {
      try { return await chrome.runtime.sendMessage(id, body); } catch { return null; }
    }, { id: extensionId, body });
  }
  const worker = context.serviceWorkers().find(w => w.url().startsWith('chrome-extension://' + extensionId + '/'));
  assert(worker, 'extension worker missing before checkout test');
  // All browser network access is isolated by the smoke profile. Stub only
  // the remote verifier; exercise the real worker, storage and message sender.
  await worker.evaluate(() => {
    const original = globalThis.fetch;
    globalThis.fetch = (url, init) => {
      if (String(url).endsWith('/v1/license/verify')) {
        if (self.checkoutVerifierUnavailable) {
          return Promise.resolve(new Response(null, { status: 503 }));
        }
        return Promise.resolve(Response.json({ active: true, plan: 'annual',
          entitledUntil: new Date(Date.now() + 86400000).toISOString() }));
      }
      return original(url, init);
    };
  });
  await checkout.route('https://talondefender.com/**', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><title>Checkout test</title>',
  }));
  await checkout.goto('https://talondefender.com/en/pricing/');
  assert(!(await send({ what: 'talonCheckoutReadyV1' }))?.ready, 'unexpected external sender accepted');
  await checkout.goto('https://talondefender.com/ja/thank-you/');
  assert((await send({ what: 'talonCheckoutReadyV1' }))?.ready, 'checkout probe failed');
  assert(!(await send({ what: 'getEntitlementStatus' }))?.status, 'external internal command accepted');
  assert((await send({ what: 'talonCheckoutActivateV1', licenseKey: key }))?.activated,
    'checkout did not receive verified activation');
  assert((await send({ what: 'talonCheckoutActivateV1', licenseKey: key }))?.activated,
    'reopening the checkout failed to verify the same key');
  const paidControl = await context.newPage();
  try {
    await gotoControlPage(paidControl, extensionId);
    await testBannerPreview(context, paidControl, 'paid');
  } finally { await paidControl.close(); }
  await worker.evaluate(() => { self.checkoutVerifierUnavailable = true; });
  assert((await send({ what: 'talonCheckoutActivateV1', licenseKey: key }))?.activated === false,
    'cached paid status was reported after a failed verification');
  assert((await send({ what: 'talonCheckoutActivateV1', licenseKey: 'TD-9876-5432-1ABC-DEFG' }))?.activated === false,
    'checkout replaced an existing key');
  await checkout.close();
}

const findChromeExecutable = async () => {
  if (browserTarget === 'edge') {
    const edgeCandidates = [process.env.TALON_EDGE_PATH, process.env.EDGE_PATH,
      path.join(process.env['PROGRAMFILES(X86)'] || '', 'Microsoft/Edge/Application/msedge.exe'),
      path.join(process.env.PROGRAMFILES || '', 'Microsoft/Edge/Application/msedge.exe'),
      '/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge'];
    for (const candidate of edgeCandidates) { if (await exists(candidate)) return candidate; }
    return '';
  }
  const candidates = [
    process.env.TALON_CHROME_PATH,
    process.env.CHROME_PATH,
  ];

  try {
    candidates.push(chromium.executablePath());
  } catch {
  }

  if (process.platform === 'win32') {
    candidates.push(
      path.join(process.env.LOCALAPPDATA || '', 'Google/Chrome/Application/chrome.exe'),
      path.join(process.env.PROGRAMFILES || '', 'Google/Chrome/Application/chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || '', 'Google/Chrome/Application/chrome.exe')
    );
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  } else {
    candidates.push(
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser'
    );
  }

  for (const candidate of candidates) {
    if (await exists(candidate)) { return candidate; }
  }
  return '';
};

const getExtensionIdFromManifest = async () => {
  const raw = await fs.readFile(path.join(distDir, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(raw);
  const key = typeof manifest.key === 'string' ? manifest.key.trim() : '';
  if (key === '') { return ''; }
  const digest = createHash('sha256').update(Buffer.from(key, 'base64')).digest();
  const alphabet = 'abcdefghijklmnop';
  let out = '';
  for (let i = 0; i < 16; i += 1) {
    out += alphabet[digest[i] >> 4];
    out += alphabet[digest[i] & 0x0f];
  }
  return out;
};

const getExtensionIdFromServiceWorker = async context => {
  const worker = context.serviceWorkers()[0] ||
    await context.waitForEvent('serviceworker', { timeout: 15000 }).catch(() => null);
  const match = worker?.url()?.match(/^chrome-extension:\/\/([^/]+)\//);
  return match?.[1] || '';
};

const stopExtensionServiceWorker = async (context, page, extensionId) => {
  const session = await context.newCDPSession(page);
  const versions = new Map();
  const collect = event => {
    for (const version of event?.versions || []) {
      versions.set(version.versionId, version);
    }
  };
  session.on('ServiceWorker.workerVersionUpdated', collect);
  try {
    await session.send('ServiceWorker.enable');
    await sleep(500);
    const version = Array.from(versions.values()).find(entry =>
      typeof entry?.scriptURL === 'string' &&
      entry.scriptURL.startsWith(`chrome-extension://${extensionId}/`)
    );
    if (!version?.versionId) { return false; }
    await session.send('ServiceWorker.stopWorker', {
      versionId: version.versionId,
    });
    await sleep(500);
    return true;
  } finally {
    await session.detach().catch(() => {});
  }
};

const waitFor = async (label, fn, { timeoutMs = 15000, intervalMs = 250 } = {}) => {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value) { return value; }
    } catch (error) {
      lastError = error;
    }
    await sleep(intervalMs);
  }
  const suffix = lastError instanceof Error ? `: ${lastError.message}` : '';
  throw new Error(`${label} timed out${suffix}`);
};

const sendRuntimeMessage = (page, message) =>
  page.evaluate(payload => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`runtime message timed out: ${payload.what}`)), 20000);
    chrome.runtime.sendMessage(payload, response => {
      clearTimeout(timeout);
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(response);
    });
  }), message);

const setLocalStorage = (page, data) =>
  page.evaluate(payload => new Promise((resolve, reject) => {
    chrome.storage.local.set(payload, () => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(true);
    });
  }), data);

const setSyncStorage = (page, data) =>
  page.evaluate(payload => new Promise((resolve, reject) => {
    chrome.storage.sync.set(payload, () => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(true);
    });
  }), data);

const getLocalStorage = (page, keys) =>
  page.evaluate(payload => new Promise((resolve, reject) => {
    chrome.storage.local.get(payload, result => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(result);
    });
  }), keys);

const getSyncStorage = (page, keys) =>
  page.evaluate(payload => new Promise((resolve, reject) => {
    chrome.storage.sync.get(payload, result => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(result);
    });
  }), keys);

const getEnabledRulesets = page =>
  page.evaluate(() => new Promise((resolve, reject) => {
    chrome.declarativeNetRequest.getEnabledRulesets(ids => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(ids);
    });
  }));

const getDynamicRules = (page, ruleIds) =>
  page.evaluate(ids => new Promise((resolve, reject) => {
    chrome.declarativeNetRequest.getDynamicRules({ ruleIds: ids }, rules => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(rules);
    });
  }), ruleIds);

const getAllDynamicRules = page =>
  page.evaluate(() => new Promise((resolve, reject) => {
    chrome.declarativeNetRequest.getDynamicRules(rules => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(rules);
    });
  }));

const getAllSessionRules = page =>
  page.evaluate(() => new Promise((resolve, reject) => {
    chrome.declarativeNetRequest.getSessionRules(rules => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(rules);
    });
  }));

const getTabIdForUrl = (page, url) =>
  page.evaluate(targetUrl => new Promise((resolve, reject) => {
    chrome.tabs.query({ url: targetUrl }, tabs => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(Number.isInteger(tabs?.[0]?.id) ? tabs[0].id : -1);
    });
  }), url);

const getRegisteredContentScriptCount = page =>
  page.evaluate(() => new Promise((resolve, reject) => {
    chrome.scripting.getRegisteredContentScripts(entries => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
        return;
      }
      resolve(Array.isArray(entries) ? entries.length : -1);
    });
  }));

const waitForOptionsStartup = page =>
  waitFor('extension startup', async () => {
    const response = await sendRuntimeMessage(page, { what: 'getOptionsPageData' });
    if (typeof response?.error === 'string' && response.error !== '') {
      throw new Error(response.error);
    }
    return Array.isArray(response?.rulesetDetails) && response.rulesetDetails.length > 0
      ? response
      : null;
  }, { timeoutMs: 45000 });

const gotoControlPage = (page, extensionId) =>
  page.goto(`chrome-extension://${extensionId}/${CONTROL_PAGE_PATH}`, {
    waitUntil: 'domcontentloaded',
  });

const runPopupSmoke = async (context, controlPage, extensionId) => {
  const welcomeURL = 'https://talondefender.com/welcome-live/?source=first_popup_open';
  const welcomeRoute = 'https://talondefender.com/welcome-live/**';
  const welcomeKeys = [ 'firstPopupWelcomePending', 'firstPopupWelcomeSeenAt' ];
  await waitFor('fresh-install first-popup welcome intent', async () => {
    const stored = await getLocalStorage(controlPage, welcomeKeys);
    return stored.firstPopupWelcomePending && !stored.firstPopupWelcomeSeenAt;
  }, { timeoutMs: 45000, intervalMs: 25 });
  await context.route(welcomeRoute, route => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: '<!doctype html><title>Local welcome navigation fixture</title>',
  }));
  const popupPage = await context.newPage();
  await popupPage.setViewportSize({ width: 540, height: 600 });
  const pageErrors = [];
  popupPage.on('pageerror', error => pageErrors.push(String(error)));
  await popupPage.addInitScript(() => {
    window.__popupSmokeExpiredShown = false;
    window.__popupSmokeReviewShown = false;
    new MutationObserver(() => {
      const overlay = document.getElementById('expiredOverlay');
      if (overlay && overlay.hidden === false) {
        window.__popupSmokeExpiredShown = true;
      }
      if (document.getElementById('reviewCard')?.hidden === false) {
        window.__popupSmokeReviewShown = true;
      }
    }).observe(document, { subtree: true, childList: true, attributes: true });
  });
  const popupURL = `chrome-extension://${extensionId}/popup/popup.html`;
  try {
    const startedAt = Date.now();
    await popupPage.goto(popupURL, { waitUntil: 'domcontentloaded' });
    const welcomeState = await waitFor('first-popup welcome acknowledgment', async () => {
      const stored = await getLocalStorage(controlPage, welcomeKeys);
      return Number(stored.firstPopupWelcomeSeenAt) > 0 &&
        stored.firstPopupWelcomePending === undefined ? stored : null;
    }, { timeoutMs: 45000, intervalMs: 25 });
    const welcomeAcknowledgedMs = Date.now() - startedAt;
    const welcomeTabId = await getTabIdForUrl(controlPage, welcomeURL);
    assert(welcomeTabId >= 0, 'first popup acknowledged a welcome tab that was not opened');
    await waitFor('popup controls and entitlement', async () => {
      const summary = await sendRuntimeMessage(popupPage, {
        what: 'popupPanelData', compact: true,
      });
      const visible = await popupPage.evaluate(() => {
        const popup = document.querySelector('.popup');
        const toggle = document.getElementById('toggleProtection');
        return popup?.hidden === false && toggle?.disabled === false &&
          document.getElementById('expiredOverlay')?.hidden === true;
      });
      return summary?.startupReady === true &&
        summary?.entitlementStatus?.status === 'trial' && visible;
    }, { timeoutMs: 45000 });
    const controlsReadyMs = Date.now() - startedAt;
    const layout = await popupPage.evaluate(() => {
      const cta = document.getElementById('subscribeNow').getBoundingClientRect();
      return { width: document.body.getBoundingClientRect().width,
        height: Math.max(document.body.scrollHeight, document.documentElement.scrollHeight),
        ctaTop: cta.top, ctaBottom: cta.bottom };
    });
    assert(layout.width === 540 && layout.height <= 600 &&
      layout.ctaTop >= 0 && layout.ctaBottom <= 600,
    `popup purchase CTA requires scrolling: ${JSON.stringify(layout)}`);
    assert(await popupPage.evaluate(() => window.__popupSmokeExpiredShown) === false,
      'fresh popup displayed an expired-subscription overlay');

    // Closing the welcome tab makes a mistaken repeat observable even when
    // normal navigation would otherwise reuse an already-open matching tab.
    await controlPage.evaluate(tabId => chrome.tabs.remove(tabId), welcomeTabId);
    await popupPage.reload({ waitUntil: 'domcontentloaded' });
    await popupPage.waitForFunction(() => document.querySelector('.popup')?.hidden === false);
    const repeated = await sendRuntimeMessage(popupPage, { what: 'maybeOpenFirstPopupWelcome' });
    assert(repeated?.opened === false, 'repeated popup reopened its welcome page');
    assert(await getTabIdForUrl(controlPage, welcomeURL) === -1,
      'repeated popup created another welcome tab');
    const repeatedState = await getLocalStorage(controlPage, welcomeKeys);
    assert(repeatedState.firstPopupWelcomeSeenAt === welcomeState.firstPopupWelcomeSeenAt,
      'repeated popup changed its original welcome receipt');
    const tabsBeforeRating = context.pages().length;
    await popupPage.locator('[data-review-rating="3"]').click();
    assert(await popupPage.locator('#reviewThanks').isVisible(), 'popup rating did not show its receipt');
    assert(await popupPage.locator('#reviewStars').isHidden(), 'popup rating controls did not settle');
    assert(context.pages().length === tabsBeforeRating, 'a low popup rating opened a tab');
    await waitFor('saved popup review response', async () =>
      (await getLocalStorage(controlPage, ['popupReviewResponded'])).popupReviewResponded === true);
    await popupPage.reload({ waitUntil: 'domcontentloaded' });
    await popupPage.waitForFunction(() => document.getElementById('toggleProtection')?.disabled === false);
    assert(await popupPage.locator('#reviewCard').isHidden(), 'review prompt returned after reopening');
    assert(await popupPage.evaluate(() => window.__popupSmokeReviewShown) === false,
      'review stars flashed before the saved response was read');
    // Reset only this disposable test profile to cover the independent high-score path.
    await controlPage.evaluate(() => chrome.storage.local.remove('popupReviewResponded'));
    await popupPage.reload({ waitUntil: 'domcontentloaded' });
    await popupPage.locator('#reviewStars').waitFor({state:'visible'});
    const reviewURL = browserTarget === 'edge' ? EDGE_REVIEW_URL : CHROME_REVIEW_URL;
    await popupPage.locator('[data-review-rating="4"]').click();
    const reviewTabId = await waitFor('popup store review navigation', async () => {
      const id = await getTabIdForUrl(controlPage, reviewURL);
      return id >= 0 ? id : null;
    });
    await controlPage.evaluate(tabId => chrome.tabs.remove(tabId), reviewTabId);
    // Each reopening gets a new document. Even an unresponsive worker panel
    // read must not hold usable local state behind the message timeout.
    const cachedReopenMs = [];
    const reopen = await context.newPage();
    try {
      await reopen.addInitScript(() => {
        const send = chrome.runtime.sendMessage.bind(chrome.runtime);
        chrome.runtime.sendMessage = (message, ...args) =>
          message?.what === 'popupPanelData'
            ? new Promise(() => {})
            : send(message, ...args);
        window.__cachedPopupReadyMs = null;
        new MutationObserver(() => {
          if (window.__cachedPopupReadyMs !== null) return;
          const root = document.querySelector('.popup');
          const toggle = document.getElementById('toggleProtection');
          if (root?.hidden === false && toggle?.disabled === false) {
            window.__cachedPopupReadyMs = performance.now();
          }
        }).observe(document, { subtree: true, childList: true, attributes: true });
      });
      for (let cycle = 0; cycle < 6; cycle += 1) {
        await reopen.goto(popupURL, { waitUntil: 'domcontentloaded' });
        await reopen.waitForFunction(() => window.__cachedPopupReadyMs !== null);
        cachedReopenMs.push(await reopen.evaluate(() => window.__cachedPopupReadyMs));
        assert(await reopen.locator('#reviewCard').isHidden(), 'saved high rating returned during rapid reopening');
        await reopen.goto('about:blank');
      }
      assert(cachedReopenMs.every(ms => ms < 1800),
        `cached popup waited for the 2-second panel timeout: ${cachedReopenMs.join(', ')}`);
    } finally {
      await reopen.close().catch(() => {});
    }
    assert(pageErrors.length === 0, `popup page errors: ${pageErrors.join(' | ')}`);
    return { welcomeAcknowledgedMs, controlsReadyMs, cachedReopenMs };
  } finally {
    await popupPage.close().catch(() => {});
    await context.unroute(welcomeRoute);
  }
};

const writeEntitlementState = async (page, { local, sync }) => {
  let localStored = null;
  let syncStored = null;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await setLocalStorage(page, { talonEntitlement: local });
    await setSyncStorage(page, { talonEntitlementSync: sync });
    await sleep(150);
    localStored = await getLocalStorage(page, ['talonEntitlement']);
    syncStored = await getSyncStorage(page, ['talonEntitlementSync']);
    if (
      localStored?.talonEntitlement?.trialEndMs === local.trialEndMs &&
      syncStored?.talonEntitlementSync?.trialEndMs === sync.trialEndMs
    ) {
      return page;
    }
    await sleep(250 * (attempt + 1));
  }
  assert(
    false,
    `entitlement smoke write did not persist: local=${JSON.stringify(localStored?.talonEntitlement || null)} sync=${JSON.stringify(syncStored?.talonEntitlementSync || null)}`
  );
  return page;
};

const runYouTubePolicySmoke = async (context, control) => {
  const feedbackCopy = await control.evaluate(() => Object.fromEntries([
    'ActiveTitle', 'ActiveDetail', 'ActiveAria', 'ExpiredTitle', 'ExpiredDetail',
    'ExpiredAria', 'RestoreButton', 'RestoreAria',
  ].map(name => [name, chrome.i18n.getMessage(`youtubeAdFeedback${name}`)])));
  assert(Object.values(feedbackCopy).every(value => typeof value === 'string' && value.trim()),
    'YouTube feedback translations are missing from the packaged extension');
  const entitlementBefore = (await getLocalStorage(control, ['talonEntitlement'])).talonEntitlement;
  const syncBefore = (await getSyncStorage(control, ['talonEntitlementSync'])).talonEntitlementSync;
  const origin = 'https:' + '//www.youtube.com';
  const allowedOrigin = 'https:' + '//m.youtube.com';
  const fulfillYouTubeFixture = route => route.fulfill({
    status: 200, contentType: 'text/html',
    body: `<!doctype html><title>Local policy test</title><script>
      window.fixtureGuardBeforeInline = window.TalonYoutubePlayerGuardController?.isActive?.() === true;
      localStorage.setItem('yt-enforcement-fixture', 'probe');
      window.fixtureInlineValue = localStorage.getItem('yt-enforcement-fixture');
      window.fixtureDocumentId = Math.random();
      window.fixturePromoClicks = 0;
    </script><div id="movie_player" class="html5-video-player ad-showing" style="position:relative;width:640px;height:360px"><video></video><div class="ytp-ad-player-overlay-layout"><div class="ytp-ad-player-overlay-layout__player-card-container">Ad card</div><div class="ytp-ad-player-overlay-layout__ad-info-container">Ad information</div><div class="ytp-ad-player-overlay-layout__ad-disclosure-banner-container">Sponsored</div><div class="ytp-ad-player-overlay-layout__skip-or-preview-container" style="width:100px;height:40px"></div></div></div><ytd-companion-slot-renderer>Companion ad</ytd-companion-slot-renderer>`,
  });
  const fulfillWithPromo = async route => {
    // Separate a non-modal promotional renderer from ordinary popup content.
    const response = {
      fulfill: options => route.fulfill({...options, body: options.body +
        '<ytd-popup-container><yt-mealbar-promo-renderer id="fixturePremiumPromo">Premium promotion<button onclick="window.fixturePromoClicks++">Promotion action</button></yt-mealbar-promo-renderer><div id="fixtureUserDialog" role="dialog"><button>Ordinary dialog action</button></div></ytd-popup-container>'}),
    };
    return fulfillYouTubeFixture(response);
  };
  await context.route(`${origin}/**`, fulfillWithPromo);
  await context.route(`${allowedOrigin}/**`, fulfillYouTubeFixture);
  const setMode = (level, hostname = 'www.youtube.com') => sendRuntimeMessage(control, {
    what: 'setFilteringMode', hostname, level,
  });
  assert(await setMode(MODE_OPTIMAL) === MODE_OPTIMAL, 'YouTube enable failed');
  assert(await setMode(MODE_NONE, 'm.youtube.com') === MODE_NONE, 'YouTube opt-out fixture failed');
  const fixture = await context.newPage();
  const configLoadErrors = [];
  fixture.on('console', message => {
    if (message.type() === 'error' && /native-heuristics\.json|Unsafe attempt to load URL/.test(message.text())) {
      configLoadErrors.push(message.text());
    }
  });
  const allowedFixture = await context.newPage();
  const checkNarrowFeedback = async () => {
    await fixture.evaluate(() => Object.assign(document.getElementById('movie_player').style,
      { width: '320px', height: '180px' }));
    await waitFor('YouTube feedback fits a narrow player in a desktop window', () => fixture.evaluate(() => {
      const player = document.getElementById('movie_player').getBoundingClientRect();
      const overlay = document.getElementById('talon-youtube-ad-feedback');
      if (!overlay) { return false; }
      const bounds = overlay.getBoundingClientRect();
      return bounds.width > 0 && bounds.left >= player.left && bounds.right <= player.right &&
        bounds.top >= player.top && bounds.bottom <= player.bottom &&
        Array.from(overlay.querySelectorAll('a, .talon-youtube-ad-feedback-title')).every(element => {
          if (getComputedStyle(element).display === 'none') { return true; }
          const rect = element.getBoundingClientRect();
          return rect.left >= bounds.left && rect.right <= bounds.right &&
            rect.top >= bounds.top && rect.bottom <= bounds.bottom;
        });
    }));
    await fixture.evaluate(() => Object.assign(document.getElementById('movie_player').style,
      { width: '640px', height: '360px' }));
  };
  try {
    const extensionId = new URL(control.url()).hostname;
    const stoppedBeforeNavigation = await stopExtensionServiceWorker(context, control, extensionId);
    assert(stoppedBeforeNavigation, 'YouTube first-navigation worker eviction did not run');
    await fixture.goto(`${origin}/watch?v=local-policy-test`);
    const early = await fixture.evaluate(() => ({
      beforeInline: window.fixtureGuardBeforeInline, value: window.fixtureInlineValue,
      document: window.fixtureDocumentId,
    }));
    assert(early.beforeInline && early.value === null, 'YouTube document-start guard was late or missing');
    await waitFor('YouTube ad runtime', () => fixture.evaluate(() =>
      document.querySelector('video').playbackRate === 16));
    await waitFor('YouTube protected feedback', () => fixture.evaluate(expected => {
      const overlay = document.getElementById('talon-youtube-ad-feedback');
      const cta = overlay?.querySelector('.talon-youtube-ad-feedback-cta');
      return overlay?.dataset.mode === 'protected' && overlay.getClientRects().length > 0 &&
        overlay.querySelector('.talon-youtube-ad-feedback-title')?.textContent === expected.ActiveTitle &&
        overlay.querySelector('.talon-youtube-ad-feedback-detail')?.textContent === expected.ActiveDetail &&
        overlay.getAttribute('aria-label') === expected.ActiveAria &&
        getComputedStyle(overlay).pointerEvents === 'none' &&
        getComputedStyle(cta).display === 'none';
    }, feedbackCopy));
    const nativeTabId = await getTabIdForUrl(control, fixture.url());
    await waitFor('native heuristic config from extension background', () => control.evaluate(async tabId => {
      const rows = await chrome.scripting.executeScript({
        target:{tabId,frameIds:[0]},world:'ISOLATED',
        func:async()=>{
          if (!self.TalonNativeHeuristicsController) return false;
          const ready = await self.TalonNativeHeuristicsReady;
          const response = await chrome.runtime.sendMessage({what:'getPackagedNativeHeuristicsConfig'});
          return ready?.applied === true && response?.ok === true && Array.isArray(response.config?.labelRegexes);
        },
      });
      return rows[0]?.result === true;
    },nativeTabId));
    assert(configLoadErrors.length === 0, `native config resource errors: ${configLoadErrors.join(' | ')}`);
    await checkNarrowFeedback();
    assert(await fixture.evaluate(() =>
      getComputedStyle(document.getElementById('fixturePremiumPromo')).display === 'none' &&
      document.getElementById('fixtureUserDialog').getClientRects().length > 0 &&
      document.querySelector('#fixtureUserDialog button').getClientRects().length > 0 &&
      window.fixturePromoClicks === 0),
    'YouTube promotion remained visible, hid an ordinary dialog, or clicked an offer');
    assert(await fixture.evaluate(() => [
      '.ytp-ad-player-overlay-layout__player-card-container',
      '.ytp-ad-player-overlay-layout__ad-info-container',
      '.ytp-ad-player-overlay-layout__ad-disclosure-banner-container',
      'ytd-companion-slot-renderer',
    ].every(selector => getComputedStyle(document.querySelector(selector)).display === 'none') &&
      getComputedStyle(document.querySelector('.ytp-ad-player-overlay-layout__skip-or-preview-container')).display !== 'none'),
    'YouTube modern ad surfaces remained visible or the Skip container was hidden');
    await fixture.evaluate(() => {
      window.fixtureSkipCounts = { plain: 0, native: 0, empty: 0, outside: 0, navigation: 0, content: 0 };
      const player = document.getElementById('movie_player');
      window.fixtureFeedbackElement = document.getElementById('talon-youtube-ad-feedback');
      window.fixtureFeedbackRemovals = 0;
      window.fixtureFeedbackObserver = new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.removedNodes) {
            if (node === window.fixtureFeedbackElement) { window.fixtureFeedbackRemovals++; }
          }
        }
      });
      window.fixtureFeedbackObserver.observe(player, { childList: true });
      const addControl = (parent, label, name) => {
        const button = document.createElement('button');
        button.textContent = label;
        button.dataset.fixtureSkip = name;
        button.addEventListener('click', () => {
          window.fixtureSkipCounts[name] += 1;
          if (name === 'plain') { button.hidden = true; }
        });
        parent.append(button);
      };
      addControl(document.body, 'Skip', 'outside');
      addControl(player, 'Skip navigation', 'navigation');
      addControl(player, 'Skip', 'plain');
    });
    await waitFor('YouTube plain Skip activation', () => fixture.evaluate(() =>
      window.fixtureSkipCounts.plain > 0));
    assert(await fixture.evaluate(() => window.fixtureSkipCounts.plain === 1),
      'YouTube activated a plain Skip button more than once');
    await fixture.evaluate(() => {
      const player = document.getElementById('movie_player');
      document.querySelector('[data-fixture-skip="plain"]').remove();
      const empty = document.createElement('div');
      empty.className = 'ytp-ad-skip-button-container';
      empty.style.cssText = 'width:80px;height:24px;';
      empty.addEventListener('click', () => { window.fixtureSkipCounts.empty += 1; });
      const button = document.createElement('button');
      button.className = 'ytp-skip-ad-button';
      button.textContent = 'Skip ads';
      button.addEventListener('click', event => {
        // Modern native controls reject a software-generated DOM click.
        if (event.isTrusted === false) { return; }
        window.fixtureSkipCounts.native += 1;
        const video = player.querySelector('video');
        window.fixtureSkipMediaState = { rate: video.playbackRate, muted: video.muted };
        button.hidden = true;
        // Native media switching can precede ad-class teardown.
        setTimeout(() => player.classList.remove('ad-showing'), 800);
      });
      player.querySelector('.ytp-ad-player-overlay-layout__skip-or-preview-container').append(empty, button);
    });
    await waitFor('YouTube native Skip after empty wrapper', () => fixture.evaluate(() =>
      window.fixtureSkipCounts.native > 0));
    assert(await fixture.evaluate(() => window.fixtureSkipCounts.native === 1 &&
      window.fixtureSkipCounts.empty === 0 && window.fixtureSkipCounts.outside === 0 &&
      window.fixtureSkipCounts.navigation === 0),
    'YouTube Skip activation clicked a wrapper, duplicate, or unrelated control');
    assert(await fixture.evaluate(() => window.fixtureSkipMediaState.rate === 1 &&
      window.fixtureSkipMediaState.muted === false),
    'YouTube native Skip received accelerated or muted media');
    await sleep(500);
    assert(await fixture.evaluate(() => document.querySelector('video').playbackRate === 1 &&
      document.querySelector('video').muted === false),
    'YouTube reapplied ad acceleration during the asynchronous Skip transition');
    assert(await fixture.evaluate(() => window.fixtureFeedbackRemovals === 0 &&
      document.getElementById('talon-youtube-ad-feedback') === window.fixtureFeedbackElement &&
      window.fixtureFeedbackElement.getClientRects().length > 0),
    'YouTube feedback disappeared or restarted between ad acceleration and native Skip');
    await fixture.evaluate(() => window.fixtureFeedbackObserver.disconnect());
    await fixture.evaluate(() => {
      const player = document.getElementById('movie_player');
      player.querySelector('.ytp-ad-skip-button-container').remove();
      player.querySelector('.ytp-skip-ad-button').remove();
      player.classList.remove('ad-showing');
    });
    await waitFor('YouTube playback restoration after Skip fixtures', () => fixture.evaluate(() =>
      document.querySelector('video').playbackRate === 1 &&
      document.getElementById('talon-youtube-ad-feedback') === null));
    assert(await fixture.evaluate(() =>
      getComputedStyle(document.getElementById('fixturePremiumPromo')).display === 'none'),
    'YouTube promotion hiding stopped when the main video resumed');
    await fixture.evaluate(() => {
      const button = document.createElement('button');
      button.textContent = 'Skip';
      button.dataset.fixtureSkip = 'content';
      button.addEventListener('click', () => { window.fixtureSkipCounts.content += 1; });
      document.getElementById('movie_player').append(button);
    });
    await sleep(1100);
    assert(await fixture.evaluate(() => window.fixtureSkipCounts.content === 0 &&
      window.fixtureSkipCounts.outside === 0 && window.fixtureSkipCounts.navigation === 0 &&
      document.querySelector('video').playbackRate === 1),
    'YouTube treated a non-ad Skip control as an advertisement');
    await fixture.evaluate(() => {
      document.querySelector('[data-fixture-skip="content"]').remove();
      document.getElementById('movie_player').classList.add('ad-showing');
    });
    await waitFor('YouTube restored ad fixture', () => fixture.evaluate(() =>
      document.querySelector('video').playbackRate === 16));
    assert(await setMode(MODE_NONE) === MODE_NONE, 'YouTube disable failed');
    await waitFor('YouTube live teardown', () => fixture.evaluate(() =>
      window.TalonYoutubePlayerGuardController?.isActive?.() === false &&
      document.querySelector('video').playbackRate === 1 &&
      document.getElementById('talon-youtube-ad-feedback') === null &&
      document.getElementById('talon-youtube-ad-skip-style') === null &&
      document.getElementById('talon-youtube-ad-feedback-style') === null));
    assert(await fixture.evaluate(() =>
      document.getElementById('fixturePremiumPromo').getClientRects().length > 0 &&
      document.getElementById('fixtureUserDialog').getClientRects().length > 0 &&
      window.fixturePromoClicks === 0),
    'YouTube promotion rule survived disable or interacted with the offer');
    const stopped = await fixture.evaluate(() => {
      localStorage.setItem('yt-enforcement-fixture', 'allowed');
      document.dispatchEvent(new Event('visibilitychange'));
      document.dispatchEvent(new Event('yt-navigate-finish'));
      return { value: localStorage.getItem('yt-enforcement-fixture'), document: window.fixtureDocumentId };
    });
    assert(stopped.value === 'allowed' && stopped.document === early.document,
      'YouTube disable modified navigation or kept the storage hook');
    await sleep(800);
    assert(await fixture.evaluate(() => document.querySelector('video').playbackRate) === 1,
      'YouTube event restarted stopped ad playback handling');
    await fixture.reload();
    assert(await fixture.evaluate(() => window.TalonYoutubePlayerGuardController === undefined &&
      window.fixtureInlineValue === 'probe'), 'Allowed Sites still injected YouTube guard');
    await sleep(600);
    assert(await fixture.evaluate(() => document.getElementById('talon-youtube-ad-feedback') === null),
      'Allowed Sites rendered YouTube feedback');
    await fixture.evaluate(() => {
      window.TalonYoutubePlayerGuardController = { refresh() { window.legacyRefreshCalled = true; } };
    });
    const legacyTabId = await getTabIdForUrl(control, fixture.url());
    await control.evaluate(async tabId => chrome.scripting.executeScript({
      target: { tabId }, world: 'ISOLATED',
      func: () => {
        globalThis.TalonYoutubeAdSkipController = { refresh() { globalThis.legacyAdSkipRefreshed = true; } };
      },
    }), legacyTabId);
    assert(await setMode(MODE_OPTIMAL) === MODE_OPTIMAL, 'YouTube re-enable failed');
    assert(await fixture.evaluate(() => !window.legacyRefreshCalled &&
      window.TalonYoutubePlayerGuardController.revision === undefined),
      'YouTube update stacked on an irreversible legacy guard');
    const isolatedLegacy = await control.evaluate(async tabId => chrome.scripting.executeScript({
      target: { tabId }, world: 'ISOLATED',
      func: () => !globalThis.legacyAdSkipRefreshed && globalThis.TalonYoutubeAdSkipController.revision === undefined,
    }), legacyTabId);
    assert(isolatedLegacy[0]?.result === true, 'YouTube update restarted the legacy isolated controller');
    await fixture.reload();
    assert(await fixture.evaluate(() => window.TalonYoutubePlayerGuardController?.revision === 2),
      'YouTube migration did not complete after natural navigation');
    await allowedFixture.goto(`${allowedOrigin}/watch?v=local-policy-test`);
    const expired = {
      trialStartMs: Date.now() - 8 * 24 * 60 * 60 * 1000,
      trialEndMs: Date.now() - 24 * 60 * 60 * 1000,
    };
    await writeEntitlementState(control, {
      local: { ...entitlementBefore, ...expired }, sync: { ...syncBefore, ...expired },
    });
    await waitFor('YouTube expired entitlement', async () =>
      (await sendRuntimeMessage(control, { what: 'getEntitlementStatus' }))?.status === 'expired');
    await waitFor('YouTube entitlement teardown', () => fixture.evaluate(() =>
      window.TalonYoutubePlayerGuardController?.isActive?.() === false &&
      document.querySelector('video').playbackRate === 1));
    await waitFor('YouTube expired feedback', () => fixture.evaluate(expected => {
      const overlay = document.getElementById('talon-youtube-ad-feedback');
      const cta = overlay?.querySelector('.talon-youtube-ad-feedback-cta');
      return overlay?.dataset.mode === 'expired' && cta?.textContent === expected.RestoreButton &&
        cta.getAttribute('aria-label') === expected.RestoreAria &&
        overlay.querySelector('.talon-youtube-ad-feedback-title')?.textContent === expected.ExpiredTitle &&
        overlay.querySelector('.talon-youtube-ad-feedback-detail')?.textContent === expected.ExpiredDetail &&
        overlay.getAttribute('aria-label') === expected.ExpiredAria &&
        cta.getClientRects().length > 0 && getComputedStyle(cta).pointerEvents === 'auto' &&
        new URL(cta.href).searchParams.get('source') === 'youtube_expired_overlay';
    }, feedbackCopy));
    await checkNarrowFeedback();
    await fixture.evaluate(() => document.getElementById('movie_player').classList.remove('ad-showing'));
    await waitFor('YouTube expired feedback clears after ad', () => fixture.evaluate(() =>
      document.getElementById('talon-youtube-ad-feedback') === null));
    await fixture.evaluate(() => document.getElementById('movie_player').classList.add('ad-showing'));
    await waitFor('YouTube expired feedback returns for next ad', () => fixture.evaluate(() =>
      document.getElementById('talon-youtube-ad-feedback')?.dataset.mode === 'expired'));
    assert(await allowedFixture.evaluate(() => document.getElementById('talon-youtube-ad-feedback') === null &&
      document.querySelector('video').playbackRate === 1), 'Expired observer ignored an existing Allowed Sites choice');
    await allowedFixture.reload();
    await sleep(600);
    assert(await allowedFixture.evaluate(() => document.getElementById('talon-youtube-ad-feedback') === null &&
      document.getElementById('talon-youtube-ad-feedback-style') === null &&
      window.TalonYoutubePlayerGuardController === undefined), 'Expired observer rendered on an opted-out navigation');
    await fixture.reload();
    assert(await fixture.evaluate(() => window.TalonYoutubePlayerGuardController === undefined &&
      window.fixtureInlineValue === 'probe'), 'Expired entitlement injected YouTube guard');
    await waitFor('YouTube expired feedback after navigation', () => fixture.evaluate(() =>
      document.getElementById('talon-youtube-ad-feedback')?.dataset.mode === 'expired'));
    await writeEntitlementState(control, { local: entitlementBefore, sync: syncBefore });
    await waitFor('YouTube restored entitlement', async () =>
      (await sendRuntimeMessage(control, { what: 'getEntitlementStatus' }))?.status === 'trial');
    await waitFor('YouTube entitlement live restoration', () => fixture.evaluate(() =>
      window.TalonYoutubePlayerGuardController?.isActive?.() === true &&
      document.querySelector('video').playbackRate === 16 &&
      document.getElementById('talon-youtube-ad-feedback')?.dataset.mode === 'protected'));
    assert(await fixture.evaluate(() => document.querySelectorAll('#talon-youtube-ad-feedback').length === 1),
      'YouTube entitlement restoration left duplicate feedback');
    const entitlementAfter = (await getLocalStorage(control, ['talonEntitlement'])).talonEntitlement;
    assert(entitlementAfter.deviceId === entitlementBefore.deviceId &&
      entitlementAfter.trialStartMs === entitlementBefore.trialStartMs &&
      entitlementAfter.trialEndMs === entitlementBefore.trialEndMs,
    'YouTube lifecycle did not preserve device and trial state');
  } finally {
    await fixture.close();
    await allowedFixture.close();
    await context.unroute(`${origin}/**`);
    await context.unroute(`${allowedOrigin}/**`);
  }
};

const run = async () => {
  if (!existingPackage) { runPackage(); }

  const browserPath = await findChromeExecutable();
  if (browserPath === '') {
    const message = `${browserTarget} smoke skipped: no browser executable found. Set the matching TALON_CHROME_PATH or TALON_EDGE_PATH.`;
    if (required) { throw new Error(message); }
    console.warn(message);
    return;
  }

  let extensionIdFromKey = await getExtensionIdFromManifest();
  if (browserTarget === 'chrome' && expectedMajor === 0) {
    assert(extensionIdFromKey !== '', 'packaged manifest is missing a stable extension key');
  }

  const userDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'talon-chrome-smoke-'));
  distDir = path.join(userDataDir, 'package');
  await fs.cp(packageDir, distDir, { recursive: true });
  const lifecycleServer = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Talon lifecycle smoke</title>');
  });
  await new Promise((resolve, reject) => {
    lifecycleServer.once('error', reject);
    lifecycleServer.listen(0, '127.0.0.1', resolve);
  });
  const lifecycleAddress = lifecycleServer.address();
  assert(
    lifecycleAddress && typeof lifecycleAddress === 'object',
    'lifecycle smoke server did not expose an address'
  );
  const lifecycleUrl = `http://127.0.0.1:${lifecycleAddress.port}/`;
  const context = await chromium.launchPersistentContext(path.join(userDataDir, 'profile'), {
    executablePath: browserPath,
    headless: headed === false,
    args: [
      ...(headed ? [] : [ '--headless=new' ]),
      `--disable-extensions-except=${distDir}`,
      `--load-extension=${distDir}`,
      '--disable-default-apps',
      '--disable-sync',
      '--no-default-browser-check',
      '--no-first-run',
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    ],
  });

  try {
    const browserVersion = context.browser()?.version() || '';
    if (expectedMajor) {
      assert(Number(browserVersion.split('.')[0]) === expectedMajor,
        `expected browser major ${expectedMajor}, got ${browserVersion}`);
    }
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.hostname === '127.0.0.1' || url.hostname === 'localhost' ||
        url.protocol === 'chrome-extension:' ? route.continue() : route.abort();
    });
    if (extensionIdFromKey === '') { extensionIdFromKey = await getExtensionIdFromServiceWorker(context); }
    assert(extensionIdFromKey !== '', 'loaded extension service worker was not found');
    let page = await context.newPage();
    await gotoControlPage(page, extensionIdFromKey);

    const extensionIdFromWorker = await getExtensionIdFromServiceWorker(context);
    if (extensionIdFromWorker !== '') {
      assert(
        extensionIdFromWorker === extensionIdFromKey,
        `service worker extension id mismatch: ${extensionIdFromWorker} !== ${extensionIdFromKey}`
      );
    }

    // Open the real popup while its worker is still starting. Waiting for the
    // options response first would hide the first-click startup regression.
    const popupTimings = await runPopupSmoke(context, page, extensionIdFromKey);

    let optionsData;
    try {
      optionsData = await waitForOptionsStartup(page);
    } catch (error) {
      const warmup = await sendRuntimeMessage(page, {
        what: 'popupWarmup',
      }).catch(reason => ({ transportError: `${reason}` }));
      const diagnostics = await getLocalStorage(page, [
        'contentScriptRegistrationMutationJournalV1',
        'entitlementEffectsDirtyV1',
        'injectableCssCacheDirtyV1',
        'injectableRuntimeStateV1',
        'injectableSyncDiagnosticsV1',
        'initialSetupPendingV1',
        'pendingRemoteScriptletReloadHintV1',
        'sandboxFilters.dnrDirtyV1',
        'sandboxFilters.registrationDirtyV1',
        'startupDocumentRuntimeDirtyV1',
        'startupSessionCommitV1',
      ]).catch(reason => ({ storageError: `${reason}` }));
      throw new Error(
        `${error instanceof Error ? error.message : error}; ` +
        `popupWarmup=${JSON.stringify(warmup)}; ` +
        `diagnostics=${JSON.stringify(diagnostics)}`
      );
    }
    assert(Array.isArray(optionsData.rulesetDetails), 'options startup response is malformed');

    const enabledRulesets = await waitFor('default DNR rulesets', async () => {
      const ids = await getEnabledRulesets(page);
      return DEFAULT_RULESET_IDS.every(id => ids.includes(id)) ? ids : null;
    });
    assert(
      DEFAULT_RULESET_IDS.every(id => enabledRulesets.includes(id)),
      `default rulesets not enabled: ${enabledRulesets.join(',')}`
    );

    const dynamicRegexRules = await waitFor('base dynamic regex rules', async () => {
      const rules = await getAllDynamicRules(page);
      const regexRules = rules.filter(rule =>
        typeof rule?.condition?.regexFilter === 'string' &&
        rule.id < TRUSTED_DIRECTIVE_BASE_RULE_ID
      );
      return regexRules.length >= 100 ? regexRules : null;
    });
    assert(
      dynamicRegexRules.length >= 100,
      `base dynamic regex rules missing: ${dynamicRegexRules.length}`
    );

    const strictSessionRules = await waitFor('strict-block session rules', async () => {
      const rules = await getAllSessionRules(page);
      const strictRules = rules.filter(rule =>
        rule?.action?.type === 'redirect' &&
        typeof rule?.action?.redirect?.regexSubstitution === 'string'
      );
      return strictRules.length >= 100 ? strictRules : null;
    });
    const strictRuleIds = strictSessionRules.map(rule => rule.id);
    assert(
      new Set(strictRuleIds).size === strictRuleIds.length,
      'strict-block session rules contain duplicate ids'
    );

    const startupErrors = await sendRuntimeMessage(page, { what: 'getConsoleOutput' });
    assert(Array.isArray(startupErrors), 'background error log response is malformed');
    // External DNS is deliberately blocked. This one expected transport error
    // exercises stored/packaged fallback; all other startup errors still fail.
    const unexpectedStartupErrors = startupErrors.filter(entry =>
      String(entry).endsWith('community-sync: Failed to fetch') === false);
    assert(
      unexpectedStartupErrors.length === 0,
      `background startup errors: ${unexpectedStartupErrors.join(' | ')}`
    );

    const lifecyclePage = await context.newPage();
    await lifecyclePage.goto(lifecycleUrl, { waitUntil: 'domcontentloaded' });
    let lifecycleTabId = await getTabIdForUrl(page, lifecycleUrl);
    assert(lifecycleTabId >= 0, 'lifecycle smoke tab was not discoverable');
    const reloadStateBefore = await sendRuntimeMessage(page, {
      what: 'getTabReloadNeededState',
      tabId: lifecycleTabId,
    });
    assert(
      reloadStateBefore?.reason === '',
      `fresh install unexpectedly requested a tab reload: ${JSON.stringify(reloadStateBefore)}`
    );

    // An unpacked-extension reload/update makes Chrome rebuild dynamic
    // content-script registrations. Exercise the same startup repair path in
    // this isolated profile without disabling the command-line-loaded test
    // extension itself.
    const registeredCountBeforeRepair =
      await getRegisteredContentScriptCount(page);
    assert(
      registeredCountBeforeRepair > 0,
      'lifecycle smoke had no registered content scripts to repair'
    );
    await page.evaluate(() => new Promise((resolve, reject) => {
      chrome.scripting.unregisterContentScripts(() => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
          return;
        }
        chrome.alarms.create('injectable-startup-retry', {
          when: Date.now() + 100,
        });
        resolve(true);
      });
    }));
    await waitFor('startup registration repair', async () => {
      const count = await getRegisteredContentScriptCount(page);
      return count === registeredCountBeforeRepair ? true : null;
    }, { timeoutMs: 45000 });
    await waitFor('startup registration journal settlement', async () => {
      const state = await getLocalStorage(page, [
        'pendingRemoteScriptletReloadHintV1',
      ]);
      return state?.pendingRemoteScriptletReloadHintV1 === undefined
        ? true
        : null;
    }, { timeoutMs: 45000 });
    lifecycleTabId = await getTabIdForUrl(page, lifecycleUrl);
    assert(lifecycleTabId >= 0, 'lifecycle smoke tab disappeared after extension reload');
    const reloadStateAfter = await sendRuntimeMessage(page, {
      what: 'getTabReloadNeededState',
      tabId: lifecycleTabId,
    });
    assert(
      reloadStateAfter?.reason === '',
      `same-version registration repair requested a tab reload: ${JSON.stringify(reloadStateAfter)}`
    );
    const reloadLedgerAfter = await getLocalStorage(page, [
      'reloadNeededTabsV1',
      'pendingRemoteScriptletReloadHintV1',
    ]);
    assert(
      reloadLedgerAfter?.reloadNeededTabsV1 === undefined,
      `same-version registration repair left a reload ledger: ${JSON.stringify(reloadLedgerAfter)}`
    );
    assert(
      reloadLedgerAfter?.pendingRemoteScriptletReloadHintV1 === undefined,
      `same-version registration repair left a pending journal: ${JSON.stringify(reloadLedgerAfter)}`
    );
    await lifecyclePage.close();

    const wakeStateBefore = await getLocalStorage(page, [
      'injectableSyncDiagnosticsV1',
      'injectableRuntimeStateV1',
    ]);
    const workerStopped = await stopExtensionServiceWorker(
      context,
      page,
      extensionIdFromKey
    ).catch(() => false);
    if (workerStopped) {
      await waitForOptionsStartup(page);
      const wakeStateAfter = await getLocalStorage(page, [
        'injectableSyncDiagnosticsV1',
        'injectableRuntimeStateV1',
      ]);
      assert(
        (Number(wakeStateAfter?.injectableSyncDiagnosticsV1?.updatedAt) || 0) ===
          (Number(wakeStateBefore?.injectableSyncDiagnosticsV1?.updatedAt) || 0),
        'unchanged service-worker wake rebuilt injectable registrations'
      );
      assert(
        JSON.stringify(wakeStateAfter?.injectableRuntimeStateV1 || null) ===
          JSON.stringify(wakeStateBefore?.injectableRuntimeStateV1 || null),
        'unchanged service-worker wake rewrote persisted injectable state'
      );
    } else {
      if (required) { throw new Error('required service-worker eviction assertion could not run'); }
      console.warn('Chrome smoke could not force service-worker eviction; no-op wake assertion skipped.');
    }

    const entitlementReadBefore = await getLocalStorage(page, [
      'injectableSyncDiagnosticsV1',
      'injectableRuntimeStateV1',
    ]);
    await sendRuntimeMessage(page, { what: 'getEntitlementStatus' });
    const entitlementReadAfter = await getLocalStorage(page, [
      'injectableSyncDiagnosticsV1',
      'injectableRuntimeStateV1',
    ]);
    assert(
      JSON.stringify(entitlementReadAfter) === JSON.stringify(entitlementReadBefore),
      'read-only entitlement status request mutated injectable state'
    );

    const now = Date.now();
    const deviceId = `smoke-${now}`;
    await testBannerPreview(context, page, 'trial');
    page = await writeEntitlementState(page, {
      local: {
        trialStartMs: now - 10 * 24 * 60 * 60 * 1000,
        trialEndMs: now - 24 * 60 * 60 * 1000,
        deviceId,
      },
      sync: {
        trialStartMs: now - 10 * 24 * 60 * 60 * 1000,
        trialEndMs: now - 24 * 60 * 60 * 1000,
      },
    });
    const expiredStatus = await waitFor('expired entitlement paywall', async () => {
      const status = await sendRuntimeMessage(page, { what: 'getEntitlementStatus' });
      if (status?.status !== 'expired') {
        throw new Error(`status=${status?.status || 'missing'}`);
      }
      return status;
    });
    assert(expiredStatus.status === 'expired', 'expired entitlement status was not applied');

    const paywallRules = await waitFor('paywall allow-all rule', async () => {
      const rules = await getDynamicRules(page, [PAYWALL_DYNAMIC_RULE_ID]);
      return rules.length === 1 && rules[0]?.action?.type === 'allowAllRequests'
        ? rules
        : null;
    });
    assert(paywallRules.length === 1, 'paywall allow-all rule was not installed');
    const listOptions = await context.newPage();
    await listOptions.goto('chrome-extension://' + extensionIdFromKey + '/options/options.html');
    await listOptions.waitForFunction(() => {
      const inputs = [...document.querySelectorAll('label.toggle input')];
      return inputs.length === 5 && inputs.some(input => input.checked) && inputs.every(input =>
        input.disabled && input.closest('label').querySelector('em').textContent === chrome.i18n.getMessage(
          input.checked || input.indeterminate ? 'popupStatusProtectionPaused' : 'uiDisabled'));
    });
    const expiredBannerPage = await testBannerPreview(context, page, 'expired');

    page = await writeEntitlementState(page, {
      local: {
        trialStartMs: now,
        trialEndMs: now + 7 * 24 * 60 * 60 * 1000,
        deviceId,
      },
      sync: {
        trialStartMs: now,
        trialEndMs: now + 7 * 24 * 60 * 60 * 1000,
      },
    });
    const restoredStatus = await waitFor('restored trial entitlement', async () => {
      const status = await sendRuntimeMessage(page, { what: 'getEntitlementStatus' });
      if (status?.status !== 'trial') {
        throw new Error(`status=${status?.status || 'missing'}`);
      }
      return status;
    });
    assert(restoredStatus.status === 'trial', 'trial entitlement was not restored');
    await listOptions.waitForFunction(() => [...document.querySelectorAll('label.toggle input')].every(input =>
      !input.disabled && input.closest('label').querySelector('em').textContent === chrome.i18n.getMessage(
        input.indeterminate ? 'uiPartial' : input.checked ? 'uiActive' : 'uiDisabled')));
    await listOptions.close();
    await expiredBannerPage.waitForFunction(() =>
      !document.querySelector('[data-talon-banner-collapsed]') &&
      !document.querySelector('[data-talon-banner-offer]'));
    await expiredBannerPage.close();

    await waitFor('paywall allow-all removal', async () => {
      const rules = await getDynamicRules(page, [PAYWALL_DYNAMIC_RULE_ID]);
      return rules.length === 0 ? true : null;
    });

    const allowSiteLevel = await sendRuntimeMessage(page, {
      what: 'setFilteringMode',
      hostname: 'example.com',
      level: MODE_NONE,
    });
    assert(
      allowSiteLevel === MODE_NONE,
      `allowed site level was not saved: ${JSON.stringify(allowSiteLevel)}`
    );

    const allowedSiteModes = await sendRuntimeMessage(page, { what: 'getFilteringModeDetails' });
    assert(
      Array.isArray(allowedSiteModes?.none) && allowedSiteModes.none.includes('example.com'),
      `Allowed Sites did not list example.com: ${JSON.stringify(allowedSiteModes)}`
    );

    await waitFor('allowed site allow-all DNR rule', async () => {
      const rules = await getDynamicRules(page, [TRUSTED_DIRECTIVE_BASE_RULE_ID]);
      const rule = rules[0];
      return rule?.action?.type === 'allowAllRequests' &&
        Array.isArray(rule?.condition?.requestDomains) &&
        rule.condition.requestDomains.includes('example.com')
        ? rules
        : null;
    });

    const protectSiteLevel = await sendRuntimeMessage(page, {
      what: 'setFilteringMode',
      hostname: 'example.com',
      level: MODE_OPTIMAL,
    });
    assert(protectSiteLevel === MODE_OPTIMAL, `site protection level was not restored: ${protectSiteLevel}`);

    const protectedSiteModes = await sendRuntimeMessage(page, { what: 'getFilteringModeDetails' });
    assert(
      Array.isArray(protectedSiteModes?.none) && protectedSiteModes.none.includes('example.com') === false,
      `Allowed Sites did not remove example.com: ${JSON.stringify(protectedSiteModes)}`
    );

    const quotaMessage = await page.evaluate(async () => {
      const mod = await import(chrome.runtime.getURL('/options/ruleset-toggle-state.js'));
      return mod.formatRulesetApplyError({
        error: 'static_ruleset_quota_exceeded',
        staticRuleQuota: {
          requiredStaticRuleCount: 5000,
          projectedAvailableStaticRuleCount: 3500,
        },
      });
    });
    assert(
      quotaMessage === 'Chrome rule limit: needs 5000, available 3500',
      `unexpected options quota message: ${quotaMessage}`
    );

    await runYouTubePolicySmoke(context, page);
    await testCompilerPolicy(context, extensionIdFromKey);
    await testCheckoutActivation(context, extensionIdFromKey);
    if (reportPath) {
      await fs.writeFile(reportPath, JSON.stringify({
        browser: browserTarget, version: browserVersion, expectedMajor,
        executable: path.basename(browserPath), verifiedAt: new Date().toISOString(),
        popup: popupTimings,
      }, null, 2) + '\n');
    }
    console.log(`${browserTarget} smoke passed with ${path.basename(browserPath)} ${context.browser()?.version()} and extension ${extensionIdFromKey}. Popup: ${JSON.stringify(popupTimings)}`);
  } finally {
    await context.close().catch(() => {});
    await new Promise(resolve => lifecycleServer.close(resolve));
    if (!path.resolve(userDataDir).startsWith(path.resolve(os.tmpdir()) + path.sep)) {
      throw new Error('refusing profile cleanup outside the temporary directory');
    }
    await fs.rm(userDataDir, { recursive: true, force: true }).catch(() => {});
  }
};

run().catch(error => {
  console.error('Chrome smoke failed.');
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exit(1);
});
