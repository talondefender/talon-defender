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
    // Publishers sometimes reuse a text node without replacing its containing label.
    await wrapper.evaluate(el => el.insertAdjacentHTML('beforeend', '<span id="ad-label">Advertisement</span>'));
    await page.waitForTimeout(150);
    const label = page.locator('#ad-label');
    assert(await label.isHidden(), 'an ordinary ad label should stay collapsed');
    await label.evaluate(el => { el.firstChild.data = 'Publisher update'; });
    await label.waitFor({ state: 'visible' });
    assert(await frameLocator.isHidden(), 'revealing updated text also revealed the ad');
    await label.evaluate(el => el.remove());
    await wrapper.waitFor({ state:'hidden' });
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
    // A cached history entry keeps the same document. Recheck policy on
    // restoration while keeping the viewer's manual hides until a reload.
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true})));
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true})));
    await page.locator(buttonHost('#div-gpt-ad-lazy')).waitFor({state:'visible',timeout:5000});
    assert(await frameLocator.isHidden(), 'restoring a cached document forgot its manual hide');
    assert((await getLocalStorage(control, [key]))[key].hides === 1, 'restoring a hidden ad counted it twice');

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
    assert(details.href === 'https://talondefender.com/en/trial-expired/?source=banner_expired_overlay',
      'banner activation link must open the localized trial page with its overlay source');
    await context.route(details.href, route => route.fulfill({contentType:'text/html', body:'<title>Trial expired</title>'}));
    try {
      const newTab = page.waitForEvent('popup');
      await page.mouse.click(details.x, details.y);
      const landing = await newTab;
      await landing.waitForURL(details.href);
      assert(await landing.evaluate(() => document.referrer === ''), 'publisher was sent to the trial page');
      await landing.close();
    } finally { await context.unroute(details.href); }
    await page.bringToFront();
    await open('banner-preview.test');
    await hideAd();
    const fourth = await expectQuiet(1);
    assert(fourth.count === 4 && fourth.firstDay > 0, 'the offer reset review progress');
    // Move this fixture to a second local date and isolate it from popup ratings.
    const history = await getLocalStorage(control, ['youtubeReviewV1','popupReviewResponded']);
    await control.evaluate(() => chrome.storage.local.remove(['youtubeReviewV1','popupReviewResponded']));
    await setLocalStorage(control, { [key]: { ...fourth, firstDay: 20000101 } });
    await open('banner-preview.test');
    const beforeReview = (await below.boundingBox()).y;
    await hideAd();
    await waitCount(2);
    const review = page.locator('[data-talon-banner-review]');
    await review.waitFor({state:'visible',timeout:5000});
    const reviewButtons = await control.evaluate(async id => {
      const [row] = await chrome.scripting.executeScript({target:{tabId:id},func:() => {
        const host = document.querySelector('[data-talon-banner-review]');
        const root = chrome.dom.openOrClosedShadowRoot(host);
        return Array.from(root.querySelectorAll('button'), b => {
          const r = b.getBoundingClientRect();
          return {x:r.left+r.width/2, y:r.top+r.height/2, label:b.ariaLabel || b.textContent};
        });
      }});
      return row.result;
    }, await getTabIdForUrl(control,page.url()));
    assert(reviewButtons.length === 7 && reviewButtons[0].label.includes('1') &&
      reviewButtons[5].label === 'Maybe later', 'banner review controls missing');
    await page.mouse.click(reviewButtons[5].x, reviewButtons[5].y);
    await review.waitFor({state:'detached',timeout:3000});
    await waitFor('shared banner deferral', async () => {
      const { youtubeReviewV1:r } = await getLocalStorage(control, ['youtubeReviewV1']);
      return r?.after > Date.now()+13*86400000 && r.after <= Date.now()+14*86400000;
    });
    assert(beforeReview - (await below.boundingBox()).y >= 110, 'review left an empty ad reservation');
    await control.evaluate(() => chrome.storage.local.remove(['youtubeReviewV1','popupReviewResponded']));
    await setLocalStorage(control, history);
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

    // Verify the activation message independently of the review card. Keep
    // the pointer over it past the deadline, then let it dismiss itself.
    await setLocalStorage(control, { [key]: { hides: 2 } });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await open('third-publisher.test');
    await visible.waitFor();
    const beforeTimeout = (await below.boundingBox()).y;
    await hideAd();
    await offer.waitFor();
    await offer.hover({ position: { x: 12, y: 12 } });
    await page.waitForTimeout(8400);
    assert(await offer.evaluate(el => getComputedStyle(el).opacity === '1'),
      'activation message faded while hovered');
    await offer.evaluate(el => {
      window.activationFade = {};
      el.addEventListener('pointerleave', () => { window.activationFade.left = performance.now(); });
      el.addEventListener('transitionrun', event => {
        if (event.propertyName !== 'opacity') return;
        window.activationFade.started = performance.now();
        window.activationFade.duration = getComputedStyle(el).transitionDuration;
      });
    });
    await page.mouse.move(1, 1);
    await offer.waitFor({ state: 'detached', timeout: 12000 });
    const fade = await page.evaluate(() => window.activationFade);
    assert(fade.started - fade.left >= 7000 && fade.duration === '0.3s',
      'activation message skipped its reading time or opacity transition');
    assert(await frameLocator.isHidden() && beforeTimeout - (await below.boundingBox()).y >= 110,
      'timed dismissal restored the banner or left a gap');
    await waitCount(0);
    await page.emulateMedia({ reducedMotion: null });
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
    const widget = page.locator('#mixed-widget');
    const story = '<article id="widget-story"><a href="#news">Local news</a><button>Read more</button></article>';
    await page.locator('#editorial-tile').evaluate((node, html) => { node.outerHTML = html; }, story);
    await sleep(250);
    assert(await widget.locator('#widget-story button').isVisible(), 'hiding a sponsored tile hid a publisher control');
    await widget.locator('#widget-story').evaluate(node => node.remove());
    await page.locator('#mixed-widget[data-talon-banner-collapsed]').waitFor({state:'attached',timeout:3000});
    await widget.evaluate(node => node.append('Publisher headline'));
    await widget.waitFor({state:'visible',timeout:3000});
    await widget.evaluate(node => node.lastChild.remove());
    await page.locator('#mixed-widget[data-talon-banner-collapsed]').waitFor({state:'attached',timeout:3000});
    await widget.locator('.trc_rbox').evaluate((node, html) => node.insertAdjacentHTML('beforeend', html), story);
    await widget.locator('#widget-story button').waitFor({state:'visible',timeout:3000});
    assert(await widget.locator('#widget-story a').isVisible() && await page.locator('#sponsored-tile').isHidden(),
      'a late story failed to reappear independently of the hidden ad');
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

      // A full-size transparent layer must not receive the click intended
      // for Hide. Change only the ancestor's eligibility between checks.
      await layoutPage.route('https://banner-coverage.test/**', route => route.fulfill({
        contentType:'text/html', body:'<main><section></section><h1>News</h1></main>',
      }));
      await layoutPage.goto('https://banner-coverage.test/');
      const coverageTab = await getTabIdForUrl(control, layoutPage.url());
      const branch = layoutPage.locator('section');
      const hide = layoutPage.locator(marker);
      for (const tile of [false, true]) {
        await branch.evaluate((section, tile) => {
          section.className = tile ? 'trc_rbox' : '';
          section.innerHTML = tile
            ? '<div class="videoCube syndicatedItem" style="width:360px;height:120px;position:relative">' +
              '<a href="#sponsor" style="position:absolute;inset:0;z-index:10">Sponsored</a></div>'
            : '<div id="div-gpt-ad-covered" style="position:fixed;bottom:0;left:0;width:100%;height:70px;overflow:hidden">' +
              '<iframe id="google_ads_iframe_covered" style="position:absolute;inset:0;width:100%;height:100%;z-index:10"></iframe></div>';
          const target = section.querySelector('a') || section.querySelector('iframe').contentWindow;
          target.addEventListener('click', () => { section.dataset.adClicked = 'true'; });
        }, tile);
        await hide.waitFor();
        const attr = tile ? 'role' : 'inert';
        await branch.evaluate((el, name) => el.setAttribute(name, name === 'role' ? 'dialog' : ''), attr);
        await hide.waitFor({state:'detached',timeout:4000});
        await branch.evaluate((el, name) => el.removeAttribute(name), attr);
        await hide.waitFor({timeout:4000});
        const point = await control.evaluate(async tabId => {
          const [row] = await chrome.scripting.executeScript({target:{tabId}, func:() => {
            const host = document.querySelector('[data-talon-banner-preview]');
            const rect = chrome.dom.openOrClosedShadowRoot(host).querySelector('button').getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            return {x, y, reachable: document.elementFromPoint(x, y) === host};
          }});
          return row.result;
        }, coverageTab);
        assert(point.reachable, 'a positioned ad covered the Hide button');
        if (!tile) {
          // A retired sticky ad must not intercept clicks through its transparent layer.
          await branch.evaluate(el => {
            el.style.opacity = '0';
            el.style.pointerEvents = 'none';
          });
          await hide.waitFor({state:'detached',timeout:4000});
          await branch.evaluate(el => {
            el.style.removeProperty('opacity');
            el.style.removeProperty('pointer-events');
          });
          await hide.waitFor({timeout:4000});
          await branch.evaluate(el => {
            el.fadeTest = el.animate([{opacity:1}, {opacity:0,pointerEvents:'none'}],
              {duration:140,fill:'forwards'});
          });
          await hide.waitFor({state:'detached',timeout:4000});
          await branch.evaluate(el => el.fadeTest.cancel());
          await hide.waitFor({timeout:4000});
          for (const value of ['', 'plaintext-only']) {
            await branch.evaluate((el, mode) => el.setAttribute('contenteditable', mode), value);
            await hide.waitFor({state:'detached',timeout:4000});
            await branch.evaluate(el => el.removeAttribute('contenteditable'));
            await hide.waitFor({timeout:4000});
          }
        }
        await layoutPage.mouse.click(point.x, point.y);
        await hide.waitFor({state:'detached',timeout:4000});
        assert(await branch.getAttribute('data-ad-clicked') === null &&
          await branch.locator(tile ? '.videoCube' : '#div-gpt-ad-covered').isHidden() &&
          await layoutPage.locator('h1').isVisible(), 'Hide reached the ad or collapsed other content');
      }

      // The follow-up belongs to the viewer, even inside a linked ad.
      await layoutPage.route('https://banner-message.test/**', route => route.fulfill({
        contentType:'text/html', body:'<!doctype html><main><h1>Story</h1></main>'
      }));
      for (const kind of ['link','delegate','capture','press','bottom','top','sticky','grid',
        'fixedRail','contents','stickyWrapper','lateSticky','offset','absolute','resizeFixed','resizeSticky']) {
        const resizing = kind.startsWith('resize');
        const viewport = layoutPage.viewportSize();
        if (resizing) await layoutPage.setViewportSize({width:1280,height:800});
        await layoutPage.goto('https://banner-message.test/' + kind);
        await setLocalStorage(control, {[key]:{hides:2}});
        let initialPosition = await layoutPage.evaluate(kind => {
          const box = document.createElement(kind === 'link' ? 'a' : 'div');
          if (kind === 'link') box.href = '#sponsor';
          if (kind === 'delegate') box.addEventListener('click', () => { location.hash = 'sponsor'; });
          if (kind === 'capture' || kind === 'press') {
            box.addEventListener(kind === 'press' ? 'pointerdown' : 'click',
              () => { location.hash = 'sponsor'; }, true);
          }
          const slot = document.createElement('div');
          slot.id = 'div-gpt-ad-message';
          slot.style.cssText = 'width:640px;height:90px';
          const pinned = kind === 'bottom' || kind === 'top' || kind === 'fixedRail';
          if (kind === 'fixedRail' || kind === 'contents') box.className = 'rail-ad-slot-container';
          if (kind === 'contents') box.style.display = 'contents';
          if (pinned) {
            document.querySelector('main').style.height = '3000px';
            slot.style.position = 'fixed';
            slot.style[kind === 'fixedRail' ? 'bottom' : kind] = '0';
          }
          box.append(slot);
          document.body.append(box);
          const sticky = kind === 'sticky' || kind === 'grid' || kind === 'stickyWrapper';
          if (sticky || kind === 'lateSticky') {
            if (kind === 'grid') box.style.display = 'grid';
            if (kind === 'stickyWrapper') box.className = 'ad-wrapper';
            const pin = kind === 'stickyWrapper' ? box : slot;
            if (sticky) pin.style.position = 'sticky';
            pin.style.top = '0';
            const article = document.createElement('article');
            article.style.height = '3000px';
            if (kind === 'stickyWrapper') box.after(article);
            else box.append(article);
          }
          if (kind === 'offset' || kind === 'absolute' || kind.startsWith('resize')) {
            box.className = 'ad-wrapper';
            box.style.cssText = 'width:640px;min-height:90px';
            document.body.style.minHeight = '3600px';
            if (kind.startsWith('resize')) {
              const rule = kind === 'resizeFixed' ? 'position:fixed;bottom:0' : 'position:sticky;top:0';
              if (kind === 'resizeSticky') box.style.height = '2400px';
              document.head.insertAdjacentHTML('beforeend',
                '<style>@media(max-width:1050px){#div-gpt-ad-message{' + rule + '}}</style>');
            } else {
              box.style.position = kind === 'offset' ? 'relative' : 'absolute';
              box.style.top = '1200px';
            }
            window.scrollTo(0, 1010);
          }
          if (pinned || sticky) window.scrollTo(0, 600);
          // Scroll anchoring compensates for the removed sticky row. Check
          // the story's position in the viewport across both button clicks.
          return document.querySelector('article')?.getBoundingClientRect().top ?? window.scrollY;
        },kind);
        if (resizing) {
          await layoutPage.locator(marker).waitFor({timeout:5000});
          await layoutPage.setViewportSize({width:960,height:800});
          await layoutPage.locator(marker + ':has(+ .ad-wrapper)').waitFor({timeout:5000});
          initialPosition = await layoutPage.evaluate(() => scrollY);
        }
        if (kind === 'lateSticky') {
          await layoutPage.locator(marker).waitFor({timeout:5000});
          await layoutPage.locator('#div-gpt-ad-message').evaluate(el => { el.style.position = 'sticky'; });
          await layoutPage.locator(marker + ':has(+ #div-gpt-ad-message)').waitFor({timeout:5000});
          initialPosition = await layoutPage.evaluate(() => {
            window.scrollTo(0, 600);
            return document.querySelector('article').getBoundingClientRect().top;
          });
        }
        // The store row scrolls with the page, even above a sticky slot.
        // Return to it before testing the manual hide and follow-up.
        const flowRow = ['sticky','stickyWrapper','grid','lateSticky','offset','resizeSticky','resizeFixed'].includes(kind);
        if (flowRow) {
          await layoutPage.evaluate(() => window.scrollTo(0, 0));
          initialPosition = 0;
        }
        const tabId = await getTabIdForUrl(control, layoutPage.url());
        for (const attr of ['data-talon-banner-preview','data-talon-banner-offer']) {
          await layoutPage.locator('[' + attr + ']').waitFor({timeout:5000});
          const point = await control.evaluate(async ({tabId,attr}) => {
            const [row] = await chrome.scripting.executeScript({target:{tabId},args:[attr],func:attr => {
              const host = document.querySelector('[' + attr + ']');
              const root = chrome.dom.openOrClosedShadowRoot(host);
              const center = node => {
                const rect = node.getBoundingClientRect();
                return {x:rect.left + rect.width / 2,y:rect.top + rect.height / 2};
              };
              const reachable = [...root.querySelectorAll('button,a')].every(node => {
                const {x,y} = center(node);
                return document.elementFromPoint(x,y) === host;
              });
              return {...center(root.querySelector('button')),reachable};
            }});
            return row.result;
          },{tabId,attr});
          assert(point.reachable, kind + ' banner action was outside the viewport');
          await layoutPage.mouse.click(point.x,point.y);
          await layoutPage.locator('[' + attr + ']').waitFor({state:'detached',timeout:4000});
          assert(await layoutPage.evaluate(({y,flowRow}) => !location.hash &&
            (flowRow ? scrollY : document.querySelector('article')?.getBoundingClientRect().top ?? scrollY) === y,
            {y:initialPosition,flowRow}), kind + ' banner action followed the publisher link or moved the page');
        }
        await waitCount(0);
        if (resizing && viewport) await layoutPage.setViewportSize(viewport);
      }

      // A button in a clipped ad must not displace the ad's own controls.
      for (const position of ['sticky', 'fixed', 'absolute']) {
        await layoutPage.goto('https://banner-message.test/clip-' + position);
        await layoutPage.evaluate(position => {
          document.querySelector('main').insertAdjacentHTML('beforeend',
            '<section class="ad-wrapper" style="position:relative;width:640px;height:90px">' +
            '<div id="div-gpt-ad-clip" style="width:640px;height:90px;overflow:hidden;position:' + position + '">' +
            '<iframe id="google_ads_iframe_clip" style="display:block;width:100%;height:90px;border:0" ' +
            'srcdoc="<button style=position:absolute;bottom:2px;left:8px>Info</button>' +
            '<button style=position:absolute;right:3px;top:3px>Close</button>"></iframe></div></section>');
        }, position);
        await layoutPage.locator(marker).waitFor();
        for (const action of ['Info','Close']) {
          const info = layoutPage.frameLocator('iframe').getByText(action, {exact:true});
          await info.evaluate(button => button.addEventListener('click', () => { button.dataset.clicked = 'yes'; }));
          const rect = await info.boundingBox();
          await layoutPage.mouse.click(rect.x + rect.width / 2, rect.y + rect.height / 2);
          assert(await info.getAttribute('data-clicked') === 'yes', position + ' placement obstructed ' + action);
        }
      }

      // Keep the store row above the ad cell. The column beside it must
      // keep its original position, with no clipping of the ad frame.
      await layoutPage.goto('https://banner-message.test/grid-placement');
      await layoutPage.evaluate(() => {
        document.body.innerHTML = '<main style="width:800px;grid-template-columns:320px 1fr">' +
          '<div id="div-gpt-ad-row" style="width:320px;height:90px">' +
          '<iframe id="google_ads_iframe_row" style="display:block;width:320px;height:90px;border:0"></iframe>' +
          '</div><article style="height:90px">Story</article></main>';
      });
      await layoutPage.locator('main > ' + marker).waitFor();
      await layoutPage.locator('main').evaluate(node => { node.style.display = 'grid'; });
      await layoutPage.locator('#div-gpt-ad-row > ' + marker).waitFor();
      await layoutPage.locator('main').evaluate(node => { node.style.cssText += ';height:90px;overflow:hidden'; });
      await waitFor('unclipped creative and unchanged grid position', () => layoutPage.evaluate(() => {
        const main = document.querySelector('main').getBoundingClientRect();
        const frame = document.querySelector('iframe').getBoundingClientRect();
        const article = document.querySelector('article').getBoundingClientRect();
        return frame.top === main.top + 32 && frame.bottom === main.bottom &&
          article.top === main.top && article.left === frame.right;
      }));

      // A fixed row with visible overflow can cover the next headline.
      // Check the actual click target as well as the frame geometry.
      await layoutPage.goto('https://banner-message.test/fixed-row');
      await layoutPage.evaluate(() => {
        document.body.innerHTML = '<style>.pinned{position:fixed;right:0;bottom:0}</style>' +
          '<section style="display:grid;grid-template-rows:90px;width:640px">' +
          '<div id="div-gpt-ad-fixed" style="width:640px;height:90px">' +
          '<iframe id="google_ads_iframe_fixed" style="display:block;width:640px;height:90px;border:0"></iframe>' +
          '</div></section><a style="display:block;height:45px">Story</a>';
        document.querySelector('a').onclick = event => { event.target.dataset.clicked = 'yes'; };
      });
      await layoutPage.locator(marker).waitFor();
      const headline = layoutPage.locator('a');
      const headlineBox = await headline.boundingBox();
      await layoutPage.mouse.click(headlineBox.x + 80, headlineBox.y + 18);
      assert(await headline.getAttribute('data-clicked') === 'yes', 'an ad covered the story');
      const pinned = layoutPage.locator('#div-gpt-ad-fixed');
      // An explicitly static slot must not acquire an extra grid or flex item.
      for (const layout of ['display:grid;grid-auto-rows:90px',
        'display:flex;align-items:center;justify-content:center',
        'display:flex;flex-direction:column;align-items:center;gap:20px']) {
        await pinned.evaluate((el, css) => {
          el.style.cssText = 'position:static;width:640px;height:90px;' + css;
        }, layout);
        await waitFor('static slot preserves the creative: ' + layout, () => pinned.evaluate(el => {
          const frame = el.querySelector('iframe').getBoundingClientRect();
          const slot = el.getBoundingClientRect();
          const control = el.querySelector('[data-talon-banner-preview]')?.getBoundingClientRect();
          return frame.top === slot.top && frame.left === slot.left &&
            frame.width === slot.width && frame.height === slot.height &&
            control?.bottom === slot.top && control.height === 32 &&
            control.right === slot.right && control.left === slot.left;
        }));
        await headline.evaluate(el => el.removeAttribute('data-clicked'));
        await layoutPage.mouse.click(headlineBox.x + 80, headlineBox.y + 18);
        assert(await headline.getAttribute('data-clicked') === 'yes', 'static ad covered the story');
      }
      // The store row goes before the padded box and adds no scroll width.
      for (const display of ['block', 'grid', 'flex']) {
        await pinned.evaluate((el, display) => {
          el.parentElement.style.cssText = 'width:672px;height:114px;overflow:auto;position:relative';
          el.style.cssText = 'box-sizing:content-box;position:static;width:640px;height:90px;' +
            'padding:12px 16px;grid-auto-rows:90px;display:' + display;
        }, display);
        await waitFor('padded static ' + display + ' preserves scroll bounds', () => pinned.evaluate(el => {
          const box = el.parentElement;
          const frame = el.querySelector('iframe').getBoundingClientRect();
          const host = el.previousElementSibling?.getBoundingClientRect();
          return box.scrollWidth === box.clientWidth && box.scrollHeight === box.clientHeight &&
            host?.width === box.clientWidth && host.bottom === el.getBoundingClientRect().top &&
            frame.left >= host.left && frame.right <= host.right && frame.top === host.bottom + 12;
        }));
      }
      await pinned.evaluate(el => { el.style.cssText = 'width:640px;height:90px'; });
      await pinned.evaluate(el => {
        el.parentElement.style.cssText = 'overflow:hidden;width:640px';
      });
      await layoutPage.locator(marker + ':has(+ #div-gpt-ad-fixed)').waitFor();
      await pinned.evaluate(el => el.classList.add('pinned'));
      await waitFor('publisher can pin an existing ad', () => pinned.evaluate(el => {
        const box = el.querySelector('iframe').getBoundingClientRect();
        const control = el.querySelector('[data-talon-banner-preview]')?.getBoundingClientRect();
        return box.right === innerWidth && box.bottom === innerHeight && control?.bottom === box.top;
      }));
      await pinned.evaluate(el => el.classList.remove('pinned'));
      await waitFor('publisher can unpin the ad', () => pinned.evaluate(el =>
        el.querySelector('iframe').getBoundingClientRect().bottom <=
        document.querySelector('a').getBoundingClientRect().top));

      // Compare the actual button in the closed shadow tree with the
      // iframe. A clickable host alone does not rule out covering the ad.
      for (const kind of ['sticky-label','tight','scroll-x','narrow']) {
        await layoutPage.goto('https://banner-message.test/above-' + kind);
        await layoutPage.evaluate(kind => {
          const sticky = kind === 'sticky-label';
          const outer = kind === 'tight' ? 'height:90px;overflow:hidden' :
            kind === 'scroll-x' ? 'overflow-x:hidden' : '';
          document.body.innerHTML = '<header style="height:100px">Story</header>' +
            '<section style="width:400px;' + outer + '">' +
            '<div id="div-gpt-ad-above" style="' + (sticky ? 'position:sticky;top:50px' : '') + '">' +
            (sticky ? '<p style="height:24px;margin:0">Advertisement</p>' : '') +
            '<iframe id="google_ads_iframe_above" style="display:block;border:0;width:300px;height:90px;margin:auto"></iframe>' +
            '</div>' + (sticky ? '<div style="height:1500px"></div>' : '') + '</section>' +
            '<footer style="height:70px">Next story</footer>';
        }, kind);
        const id = await getTabIdForUrl(control, layoutPage.url());
        const clear = (expectedRight = null) => control.evaluate(async ({tabId,expectedRight}) => {
          const [row] = await chrome.scripting.executeScript({target:{tabId},args:[expectedRight],func:expectedRight => {
            const host = document.querySelector('[data-talon-banner-preview]');
            if (!host) return false;
            const button = chrome.dom.openOrClosedShadowRoot(host).querySelector('button');
            const b = button.getBoundingClientRect();
            const f = document.querySelector('iframe').getBoundingClientRect();
            return b.bottom <= f.top && Math.abs(b.right - (expectedRight ?? document.querySelector('section').getBoundingClientRect().right)) <= 1 &&
              b.top >= document.querySelector('header').getBoundingClientRect().bottom &&
              f.bottom <= document.querySelector('footer').getBoundingClientRect().top &&
              document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === host;
          }});
          return row.result;
        }, {tabId:id,expectedRight});
        await waitFor('button clears the top right of ' + kind, () => clear());
        if (kind === 'sticky-label') {
          const row = layoutPage.locator(marker);
          const y = (await row.boundingBox()).y;
          await layoutPage.evaluate(() => scrollTo(0, 440));
          assert(Math.abs((await row.boundingBox()).y - y + 440) < 1, 'row detached from its position in the page');
          await layoutPage.evaluate(() => scrollTo(0, 0));
          await waitFor('control returns with its row', () => clear());
        }
        if (kind === 'narrow') {
          const right = await layoutPage.locator('section').evaluate(el => el.getBoundingClientRect().right);
          await layoutPage.locator('iframe').evaluate(el => { el.style.width = '220px'; });
          await layoutPage.waitForTimeout(180);
          assert(await clear(right), 'changing ad width moved the button inside a stationary slot');
        }
      }

      await layoutPage.goto('https://banner-message.test/shared-reservation');
      await setLocalStorage(control, {[key]:{hides:0}});
      await layoutPage.evaluate(() => {
        document.body.innerHTML = '<section class="ad-wrapper" style="min-height:280px">' +
          '<div id="div-gpt-ad-one" style="height:90px"></div>' +
          '<div id="div-gpt-ad-two" style="height:90px"></div></section><article>Story</article>';
      });
      const shared = layoutPage.locator('.ad-wrapper');
      await layoutPage.locator(marker).nth(1).waitFor();
      await layoutPage.keyboard.press('Tab');
      await layoutPage.keyboard.press('Enter');
      await layoutPage.locator('#div-gpt-ad-one').waitFor({state:'hidden', timeout:4000});
      assert(await layoutPage.locator('#div-gpt-ad-two').isVisible(), 'first click hid both ads');
      await layoutPage.keyboard.press('Tab');
      await layoutPage.keyboard.press('Enter');
      await shared.waitFor({state:'hidden',timeout:4000});
      await shared.evaluate(el => el.insertAdjacentHTML('beforeend','<a href="#read">More news</a>'));
      await shared.locator('a').waitFor({state:'visible',timeout:4000});
      assert(await shared.locator('#div-gpt-ad-one').isHidden() && await shared.locator('#div-gpt-ad-two').isHidden(),
        'a late publisher link restored a hidden ad');
      await shared.locator('a').evaluate(el => el.remove());
      await shared.waitFor({state:'hidden',timeout:4000});
      await waitCount(2);

      // The previous correction must not pin a refreshed rail to its
      // old height. Keep the focused row stationary through each resize.
      await layoutPage.goto('https://banner-message.test/refresh-height');
      await layoutPage.evaluate(() => {
        document.body.innerHTML = '<style>aside,iframe{height:var(--size,250px);width:300px;overflow:hidden;border:0;display:block}</style>' +
          '<aside><div id="div-gpt-ad-refresh"><iframe id="google_ads_iframe_refresh"></iframe></div></aside>' +
          '<footer>Next story</footer>';
      });
      await layoutPage.locator(marker).waitFor();
      await layoutPage.keyboard.press('Tab');
      const rowTop = (await layoutPage.locator(marker).boundingBox()).y;
      for (const height of [250, 90, 350, 250]) {
        await layoutPage.evaluate(h => document.body.style.setProperty('--size', h + 'px'), height);
        await waitFor('rail fits refreshed ad ' + height, () => layoutPage.evaluate(({height,rowTop,marker}) => {
          const frame = document.querySelector('iframe').getBoundingClientRect();
          const row = document.querySelector(marker);
          return row === document.activeElement && row.getBoundingClientRect().top === rowTop &&
            frame.height === height && frame.bottom === document.querySelector('footer').getBoundingClientRect().top;
        }, {height,rowTop,marker}));
      }
      for (const position of ['relative','absolute']) {
        await layoutPage.evaluate(position => {
          const parent = document.querySelector('aside');
          parent.style.cssText = 'overflow:visible;position:relative;height:' + (position === 'absolute' ? '250px' : 'auto');
          parent.querySelector('div[id]').style.cssText = 'position:' + position + ';top:' +
            (position === 'absolute' ? '18px' : '40px');
        }, position);
        await waitFor('clear story after ' + position + ' placement', () => layoutPage.evaluate(() =>
          document.querySelector('iframe').getBoundingClientRect().bottom ===
            document.querySelector('footer').getBoundingClientRect().top));
      }

      // Cloning a grid cell copies the margin but loses its shadow button.
      await layoutPage.goto('https://banner-message.test/copy');
      await setLocalStorage(control, {[key]:{hides:0}});
      await layoutPage.evaluate(() => {
        document.body.innerHTML = '<aside style="display:grid;width:300px">' +
          '<div id="div-gpt-ad-copy" style="height:90px;position:static;margin-top:14px!important"></div></aside>';
      });
      const copyCell = layoutPage.locator('#div-gpt-ad-copy');
      await layoutPage.locator(marker).waitFor();
      const originalTop = (await copyCell.boundingBox()).y;
      for (let i = 0; i < 2; ++i) {
        await copyCell.evaluate(cell => cell.replaceWith(cell.cloneNode(true)));
        await waitFor('single live row with original spacing', () => copyCell.evaluate((cell, {marker,originalTop}) =>
          cell.querySelectorAll(marker).length === 1 && cell.querySelector(marker).offsetHeight > 0 &&
          cell.getBoundingClientRect().top === originalTop, {marker,originalTop}));
      }
      await layoutPage.keyboard.press('Tab');
      await layoutPage.keyboard.press('Enter');
      await copyCell.waitFor({state:'hidden',timeout:4000});
      assert(await copyCell.evaluate(cell => cell.style.marginTop === '14px' && cell.style.position === 'static' &&
        cell.style.getPropertyPriority('margin-top') === 'important'), 'lost original styles after a copied ad was hidden');
      await waitCount(1);

      // A second unit can arrive after the publisher label. Both buttons
      // must remain next to their own ad and hide independently.
      await layoutPage.route('https://www.cnn.com/banner-fixture', route => route.fulfill({contentType:'text/html',
        body:'<!doctype html><style>.ad{height:90px}</style><section class="ad-slot" data-ad-label-text="Advertisement" ' +
          'style="min-height:200px"><div id="ad_1" class="ad"></div></section><article>Story</article>'}));
      await layoutPage.goto('https://www.cnn.com/banner-fixture');
      await setLocalStorage(control, {[key]:{hides:0}});
      await layoutPage.locator(marker).waitFor();
      await layoutPage.locator('#ad_1').evaluate(el => { el.hidden = true; });
      await layoutPage.locator(marker).waitFor({state:'detached',timeout:4000});
      await layoutPage.locator('#ad_1').evaluate(el => { el.hidden = false; });
      await layoutPage.locator(marker).waitFor();
      await layoutPage.keyboard.press('Tab');
      await layoutPage.locator('section').evaluate(el => el.insertAdjacentHTML('beforeend','<div id="ad_2" class="ad"></div>'));
      await waitFor('each button directly precedes its own ad', () => layoutPage.evaluate(marker => {
        const buttons = document.querySelectorAll(marker);
        return buttons.length === 2 && buttons[0] === document.activeElement &&
          buttons[0].nextElementSibling?.id === 'ad_1' && buttons[1].nextElementSibling?.id === 'ad_2';
      }, marker));
      await layoutPage.keyboard.press('Tab');
      await layoutPage.keyboard.press('Enter');
      await layoutPage.locator('#ad_2').waitFor({state:'hidden',timeout:4000});
      assert(await layoutPage.locator('#ad_1').isVisible() && await layoutPage.locator(marker).count() === 1,
        'hiding the second banner also affected the first');
      await waitCount(1);

      // A noninteractive feedback label can reserve more space than the
      // creative. Release the wrapper again if the publisher adds a story.
      await layoutPage.goto('https://banner-message.test/reservation');
      await setLocalStorage(control, {[key]:{hides:0}});
      await layoutPage.evaluate(() => {
        document.querySelector('main').insertAdjacentHTML('afterbegin',
          '<section class="rail-ad-slot-container" style="min-height:310px;padding:12px">' +
          '<div class="layout"><div id="div-gpt-ad-reserved" style="height:90px"></div></div>' +
          '<div class="ad-feedback-link-container"><div class="ad-label"></div>' +
          '<div class="ad-feedback-link"><div>Ad Feedback</div></div></div></section>');
      });
      const reserved = layoutPage.locator('.rail-ad-slot-container');
      const reservationStory = layoutPage.locator('main h1');
      await layoutPage.locator(marker).waitFor();
      const previousTop = await reservationStory.evaluate(el => el.getBoundingClientRect().top);
      await layoutPage.keyboard.press('Tab');
      await layoutPage.keyboard.press('Enter');
      await reserved.waitFor({state:'hidden', timeout:5000});
      assert(await reservationStory.evaluate(el => el.getBoundingClientRect().top) <= previousTop - 310,
        'feedback label kept the original ad space open');
      const feedbackLabel = reserved.locator('.ad-feedback-link > div');
      await feedbackLabel.evaluate(el => el.setAttribute('onclick', 'this.dataset.clicked = "yes"'));
      await feedbackLabel.waitFor({state:'visible', timeout:5000});
      await feedbackLabel.click();
      assert(await feedbackLabel.getAttribute('data-clicked') === 'yes' &&
        await reserved.locator('#div-gpt-ad-reserved').isHidden(), 'new feedback action did not work independently');
      await feedbackLabel.evaluate(el => el.removeAttribute('onclick'));
      await reserved.waitFor({state:'hidden', timeout:5000});
      await reserved.locator('.ad-feedback-link').evaluate(el => {
        el.innerHTML = '<a href="#news">Ad Feedback</a>';
      });
      await reserved.locator('a').waitFor({state:'visible', timeout:5000});
      assert(await reserved.locator('#div-gpt-ad-reserved').isHidden(), 'a new link reopened the hidden ad');
      await waitCount(1);
      await setLocalStorage(control, {[key]:{hides:0}});

      // The action can already exist when the user hides the ad.
      await layoutPage.goto('https://banner-message.test/initial-action');
      await layoutPage.evaluate(() => {
        document.querySelector('main').insertAdjacentHTML('beforeend',
          '<section class="ad-wrapper" style="min-height:260px">' +
          '<div id="div-gpt-ad-first" style="height:90px"></div>' +
          '<div class="ad-feedback-link-container"><span tabindex="0">Ad Feedback</span></div></section>');
      });
      await layoutPage.locator(marker).waitFor();
      await layoutPage.keyboard.press('Tab');
      await layoutPage.keyboard.press('Enter');
      await layoutPage.locator('#div-gpt-ad-first').waitFor({state:'hidden'});
      const action = layoutPage.locator('section span:not([data-talon-hide-status])');
      assert(await action.isVisible(), 'hiding the ad also removed a keyboard action');
      await action.evaluate(node => node.removeAttribute('tabindex'));
      await layoutPage.locator('section').waitFor({state:'hidden',timeout:4000});
      await waitCount(1);
      await setLocalStorage(control, {[key]:{hides:0}});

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
    return checkout.evaluate(({ id, body }) => {
      let timer;
      return Promise.race([
        chrome.runtime.sendMessage(id, body),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Checkout message timed out: ' + body.what)), 20000);
        }),
      ]).finally(() => clearTimeout(timer));
    }, { id: extensionId, body });
  }
  const worker = context.serviceWorkers().find(w => w.url().startsWith('chrome-extension://' + extensionId + '/'));
  assert(worker, 'extension worker missing before checkout test');
  async function expectIgnored(body) {
    // Chromium 122 can keep a rejected external message pending until the
    // worker collects the unused response callback. Collect only in this
    // isolated test profile. A timeout or unexpected reply still fails.
    if (!context.browser().version().startsWith('122.')) {
      assert(await send(body) == null, 'unexpected external reply to ' + body.what);
      return;
    }
    const session = await context.browser().newBrowserCDPSession();
    try {
      const { targetInfos } = await session.send('Target.getTargets');
      const target = targetInfos.find(t => t.type === 'service_worker' && t.url === worker.url());
      assert(target, 'checkout worker missing from browser targets');
      const { sessionId } = await session.send('Target.attachToTarget', { targetId: target.targetId });
      const pending = Symbol();
      const reply = send(body);
      for (let id = 1; ; id++) {
        const value = await Promise.race([reply, sleep(400).then(() => pending)]);
        if (value !== pending) {
          assert(value == null, 'unexpected external reply to ' + body.what);
          return;
        }
        await session.send('Target.sendMessageToTarget', {
          sessionId, message: JSON.stringify({ id, method: 'HeapProfiler.collectGarbage' }),
        });
      }
    } finally { await session.detach(); }
  }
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
  await expectIgnored({ what: 'talonCheckoutReadyV1' });
  await checkout.goto('https://talondefender.com/ja/thank-you/');
  assert((await send({ what: 'talonCheckoutReadyV1' }))?.ready, 'checkout probe failed');
  await expectIgnored({ what: 'getEntitlementStatus' });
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
    // The successful tabs.create callback can precede the navigation commit.
    // Require the real welcome URL, just as for the store review navigation.
    const welcomeTabId = await waitFor('first popup welcome tab navigation', async () => {
      const id = await getTabIdForUrl(controlPage, welcomeURL);
      return id >= 0 ? id : null;
    });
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
    await popupPage.bringToFront();
    // Exercise a new invitation independently of a welcome-tab interruption.
    await popupPage.goto('about:blank');
    // Drain pending messages from the previous document before resetting
    // this test profile. A tokenless release queues behind its writes and
    // cannot modify any real grant.
    await sendRuntimeMessage(controlPage, { what: 'youtubeReview', action: 'release' });
    await controlPage.evaluate(async () => {
      await chrome.storage.local.remove('youtubeReviewV1');
      await chrome.storage.session.remove('youtubeReviewDocument');
    });
    await popupPage.goto(popupURL, { waitUntil: 'domcontentloaded' });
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
    await popupPage.goto('about:blank');
    await sendRuntimeMessage(controlPage, { what: 'youtubeReview', action: 'release' });
    await controlPage.evaluate(() => chrome.storage.local.remove(['popupReviewResponded', 'youtubeReviewV1']));
    await popupPage.goto(popupURL, { waitUntil: 'domcontentloaded' });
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

async function checkYoutubeReview(fixture, control) {
  // Use a synthetic media clock only inside this disposable YouTube fixture.
  // The packaged controller, worker, storage and all user clicks are real.
  await fixture.bringToFront();
  const tabId = await getTabIdForUrl(control, fixture.url());
  await control.evaluate(id => chrome.scripting.executeScript({
    target: { tabId: id }, world: 'ISOLATED', func: () => {
      const video = document.querySelector('#movie_player video');
      video.className = 'html5-main-video';
      Object.defineProperties(video, {
        duration: { value: 90 }, readyState: { value: 4 }, paused: { value: false },
        currentTime: { get: () => performance.now() / 1000 },
      });
    },
  }), tabId);
  const card = fixture.locator('#talon-youtube-review');
  const review = async () => (await getLocalStorage(control, ['youtubeReviewV1'])).youtubeReviewV1;
  const clickSkip = async () => {
    await fixture.evaluate(() => {
      const player = document.getElementById('movie_player');
      player.classList.add('ad-showing');
      const skip = document.createElement('button');
      skip.className = 'ytp-skip-ad-button';
      skip.textContent = 'Skip';
      skip.onclick = () => {
        skip.remove();
        player.classList.remove('ad-showing');
      };
      player.append(skip);
    });
    await fixture.waitForFunction(() => !document.querySelector('#movie_player.ad-showing'));
    assert(!await card.count(), 'review appeared before playback progress');
  };
  const controls = async () => control.evaluate(async id => {
    const [details] = await chrome.scripting.executeScript({
      target: { tabId: id }, func: () => {
        const host = document.getElementById('talon-youtube-review');
        const root = chrome.dom.openOrClosedShadowRoot(host);
        return Array.from(root.querySelectorAll('button'), node => {
          const r = node.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2, label: node.ariaLabel || node.textContent };
        });
      },
    });
    return details.result;
  }, tabId);
  // The popup already recorded a response in this profile.
  await clickSkip();
  await sleep(3000);
  assert(!await card.count() && !(await review())?.after, 'popup respondent received another review request');
  await control.evaluate(() => chrome.storage.local.remove(['popupReviewResponded','youtubeReviewV1']));
  await setLocalStorage(control, { youtubeReviewV1: { count: 4, firstDay: 0 } });
  await fixture.evaluate(() => {
    const dialog = document.createElement('dialog');
    dialog.id = 'review-cover';
    dialog.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;background:white';
    document.body.append(dialog);
    dialog.showModal();
  });
  await clickSkip();
  await sleep(3000);
  const covered = await review();
  assert(!await card.count() && covered?.count === 4 && !covered.attempt,
    'a review behind a modal counted as displayed');
  await fixture.locator('#review-cover').evaluate(node => { node.close(); node.remove(); });
  await clickSkip();
  await card.waitFor({ state: 'visible', timeout: 6000 });
  await waitFor('first review impression', async () => (await review())?.attempt === 1);
  const first = await controls();
  assert(first.length === 7 && first[6].label && first[1].label.includes('1') &&
    (await review()).attempt === 1, 'review controls or first impression missing');
  if (reportPath && browserTarget === 'chrome' && !expectedMajor) {
    await card.screenshot({ path: path.join(path.dirname(reportPath), 'youtube-review.png') });
  }
  const cardBounds = await card.boundingBox();
  assert(cardBounds?.x > 300 && cardBounds.y < 40 && cardBounds.y + cardBounds.height < 300,
    'review card is outside the top right or overlaps the controls');
  // Additional first-offer cases use only the disposable current Chrome profile.
  if (browserTarget === 'chrome' && !expectedMajor) {
    // Restoring trial access above can deliver a late policy refresh. A
    // cancelled invitation restores the prior progress and is not a timeout.
    // Observe the real signal without blocking or simulating it.
    await control.evaluate(id => chrome.scripting.executeScript({
      target: { tabId: id }, world: 'ISOLATED', func: () => {
        window.reviewPolicyRefresh = false;
        const observe = message => {
          if (message?.youtubeFeedbackPolicyChanged) window.reviewPolicyRefresh = true;
        };
        chrome.runtime.onMessage.addListener(observe);
        window.endReviewObservation = () => {
          chrome.runtime.onMessage.removeListener(observe);
          return window.reviewPolicyRefresh;
        };
      },
    }), tabId);
    const hoverAndWait = async () => {
      await fixture.mouse.move(first[3].x, first[3].y);
      await sleep(8300);
      const held = await card.isVisible();
      await fixture.mouse.move(10, 10);
      await card.waitFor({ state: 'detached', timeout: 9000 });
      return held;
    };
    let held = await hoverAndWait();
    const refreshed = await control.evaluate(async id => (await chrome.scripting.executeScript({
      target: { tabId: id }, world: 'ISOLATED', func: () => window.endReviewObservation(),
    }))[0].result, tabId);
    const progress = await review();
    if (refreshed && progress?.count === 4 && progress.firstDay === 0 && !progress.attempt) {
      // Require a new invitation on the next break, then exercise the full
      // hover and timeout again. Do not reset the profile or the deadline.
      await clickSkip();
      await card.waitFor({ state: 'visible', timeout: 6000 });
      held = await hoverAndWait();
    }
    assert(held, 'hover did not suspend the review timer');
    await clickSkip();
    await sleep(3000);
    const ignored = await review();
    assert(!await card.count() && ignored.attempt === 1 &&
      ignored.after > Date.now() + 29 * 86400000, 'ignored review did not wait thirty days');
    const resetFirstOffer = async () => {
      await control.evaluate(() => chrome.storage.local.remove('popupReviewResponded'));
      await setLocalStorage(control, { youtubeReviewV1: { count: 4, firstDay: 0 } });
      await clickSkip();
      await card.waitFor({ state: 'visible', timeout: 6000 });
    };
    for (const button of [0, 3]) {
      await resetFirstOffer();
      const tabsBefore = fixture.context().pages().length;
      await fixture.mouse.click(first[button].x, first[button].y);
      await card.waitFor({ state: 'detached', timeout: 4000 });
      assert(fixture.context().pages().length === tabsBefore, 'dismissal or low rating opened a tab');
      const flag = (await getLocalStorage(control, ['popupReviewResponded'])).popupReviewResponded;
      assert((flag === true) === (button === 3) && (await review()).attempt === 1,
        'dismissal and rating history did not match the selected action');
    }
    await resetFirstOffer();
  }
  await fixture.mouse.click(first[6].x, first[6].y);
  await waitFor('review deferral', async () => {
    const remaining = (await review())?.after - Date.now();
    return remaining > 13 * 86400000 && remaining <= 14 * 86400000;
  });
  await card.waitFor({ state: 'detached' });
  await setLocalStorage(control, { youtubeReviewV1: { attempt: 1, after: Date.now() - 1 } });
  await clickSkip();
  await card.waitFor({ state: 'visible', timeout: 6000 });
  await waitFor('deferred review impression', async () => (await review())?.attempt === 2);
  const second = await controls();
  assert(second.length === 7 && (await review()).attempt === 2, 'deferred invitation lost Maybe later');
  await fixture.mouse.click(second[4].x, second[4].y);
  const reviewUrl = browserTarget === 'edge' ? EDGE_REVIEW_URL : CHROME_REVIEW_URL;
  const reviewTabId = await waitFor('YouTube review store destination', async () => {
    const id = await getTabIdForUrl(control, reviewUrl);
    return id >= 0 ? id : null;
  });
  assert((await getLocalStorage(control, ['popupReviewResponded'])).popupReviewResponded === true,
    'YouTube response did not suppress the popup');
  await control.evaluate(id => chrome.tabs.remove(id), reviewTabId);
}

async function armDailyVideo(fixture, control) {
  const tabId = await getTabIdForUrl(control, fixture.url());
  await control.evaluate(id => chrome.scripting.executeScript({
    target: { tabId: id }, world: 'ISOLATED', func: () => {
      const video = document.querySelector('#movie_player video');
      video.className = 'html5-main-video';
      video.playbackRate = 1.5;
      let sampledAt = performance.now(), position = 0;
      Object.defineProperties(video, {
        duration: { value: 80 }, readyState: { value: 4 },
        paused: { get: () => video.hasAttribute('data-fixture-paused') },
        currentSrc: { get: () => video.dataset.stream || 'fixture' },
        currentTime: { get: () => {
          const now = performance.now();
          if (!video.paused) position += (now - sampledAt) * video.playbackRate / 1000;
          sampledAt = now;
          return position;
        } },
      });
    },
  }), tabId);
}

async function checkDailySkip(fixture, control) {
  const overlay = fixture.locator('#talon-youtube-ad-feedback');
  const skip = overlay.locator('.talon-daily-skip');
  const checkPlacement = async (reminder = false) => {
    const centered = () => overlay.evaluate(node => {
      const player = node.parentElement.getBoundingClientRect(), box = node.getBoundingClientRect();
      return Math.abs(box.left + box.width/2 - player.left - player.width/2) < 1 &&
        Math.abs(box.top + box.height/2 - player.top - player.height/2) < 1 && box.width >= 580 && box.height >= 155;
    });
    await waitFor('centered YouTube banner', centered);
    await overlay.evaluate((node, reminder) => {
      const player = node.parentElement;
      Object.assign(player.style, reminder ? {width:'300px',height:'165px'} : {width:'400px',height:'225px'});
      const button = document.createElement('button');
      button.className = 'ytp-skip-ad-button';
      button.id = 'fixture-raised-skip';
      button.textContent = 'Skip';
      button.style.cssText = 'position:absolute;bottom:70px;right:22px;width:86px;height:36px';
      button.onclick = () => { button.dataset.clicked = 'yes'; };
      player.append(button);
    }, reminder);
    await waitFor('native Skip remains clear', () => overlay.evaluate(node => {
      const skip = document.getElementById('fixture-raised-skip').getBoundingClientRect();
      const box = node.getBoundingClientRect();
      const player = node.parentElement.getBoundingClientRect();
      return (box.bottom < skip.top || box.top > skip.bottom) &&
        box.top >= player.top && box.bottom <= player.bottom;
    }));
    const native = fixture.locator('#fixture-raised-skip');
    await native.click({timeout:3000});
    assert(await native.getAttribute('data-clicked') === 'yes', 'daily banner intercepted native Skip');
    await native.evaluate(node => {
      Object.assign(node.parentElement.style, {width:'640px',height:'360px'});
      node.remove();
    });
    await waitFor('daily banner returns to center', centered);
  };
  const history = async () => (await getLocalStorage(control, ['youtubeDailySkipV1'])).youtubeDailySkipV1;
  const tabId = await getTabIdForUrl(control, fixture.url());
  const firstButton = await skip.elementHandle();
  await fixture.locator('video').first().evaluate(v => v.setAttribute('data-fixture-paused', ''));
  await sleep(650);
  assert(await firstButton.evaluate(node => node.isConnected &&
    node === document.querySelector('.talon-daily-skip')), 'paused ad replaced the daily button');
  await checkPlacement(true);
  await fixture.evaluate(() => {
    // A hidden preview can precede the watch player, and a paused video
    // can remain mounted alongside the ad that is actually playing.
    const player = document.getElementById('movie_player');
    const preview = document.createElement('div');
    preview.id = 'fixture-preview';
    preview.className = 'html5-video-player ad-showing';
    preview.hidden = true;
    player.before(preview);
    const spare = document.createElement('video');
    spare.id = 'fixture-paused-video';
    spare.className = 'html5-main-video';
    player.appendChild(spare);
  });
  await fixture.locator('video').first().evaluate(v => v.removeAttribute('data-fixture-paused'));
  await skip.waitFor({state:'visible'});
  assert(await firstButton.evaluate(node => node.isConnected), 'resume replaced the daily button');
  await firstButton.dispose();
  await skip.evaluate(button => button.click());
  await sleep(450);
  assert(!await history() && await fixture.evaluate(() => {
    const video = document.querySelector('video');
    return !video.muted && video.playbackRate === 1.5;
  }), 'a synthetic click or automatic skip changed post-trial playback');
  await checkPlacement();
  if (reportPath && browserTarget === 'chrome' && !expectedMajor) {
    await overlay.screenshot({path:path.join(path.dirname(reportPath), 'daily-skip.png')});
  }
  await skip.click();
  await waitFor('manual skip start before interruption', () => fixture.evaluate(() =>
    document.querySelector('video').playbackRate === 16));
  await sleep(250);
  await fixture.evaluate(() => {
    const video = document.querySelector('video');
    video.setAttribute('data-fixture-paused', '');
    video.dispatchEvent(new Event('pause'));
  });
  await waitFor('interrupted manual skip refunded', async () => !await history() &&
    await fixture.evaluate(() => {
      const video = document.querySelector('video');
      return !video.muted && video.playbackRate === 1.5;
    }));
  await fixture.evaluate(() => {
    document.getElementById('fixture-preview').remove();
    document.getElementById('fixture-paused-video').remove();
  });
  await fixture.locator('video').first().evaluate(v => v.removeAttribute('data-fixture-paused'));
  await skip.click();
  await waitFor('one requested acceleration', () => fixture.evaluate(() => {
    const video = document.querySelector('video');
    return video.muted && video.playbackRate === 16;
  }));
  await sleep(250);
  await fixture.evaluate(() => document.getElementById('movie_player').classList.remove('ad-showing'));
  await waitFor('post-trial playback restoration', () => fixture.evaluate(() => {
    const video = document.querySelector('video');
    return !video.muted && video.playbackRate === 1.5;
  }));
  await waitFor('completed manual skip counted after the break', async () =>
    (await history())?.count === 1, {timeoutMs:5000, intervalMs:100});
  await fixture.reload();
  await fixture.locator('[data-daily="used"]').waitFor({state:'visible'});
  assert(!await skip.count(), 'reloading granted another skip');
  assert(await overlay.evaluate(node => {
    const title = 'Talon Defender could skip ads like this';
    const detail = node.querySelector('.talon-youtube-ad-feedback-detail');
    const cta = node.querySelector('.talon-youtube-ad-feedback-cta');
    const close = node.querySelector('.talon-daily-close');
    const player = node.parentElement.getBoundingClientRect();
    const bounds = node.getBoundingClientRect();
    return node.querySelector('.talon-youtube-ad-feedback-title')?.textContent === title &&
      node.getAttribute('aria-label') === title && node.getAttribute('aria-describedby') === detail?.id &&
      detail?.textContent === "You've used today's free ad skip. Reactivate your protection to skip YouTube ads automatically." &&
      detail.clientHeight > 0 && Math.abs(bounds.left + bounds.width/2 - player.left - player.width/2) < 1 &&
      Math.abs(bounds.top + bounds.height/2 - player.top - player.height/2) < 1 &&
      cta?.textContent === 'Restore Talon Defender' && cta.getAttribute('aria-label') === 'Restore Talon Defender (view plans)' &&
      cta.href === 'https://talondefender.com/en/trial-expired/?source=youtube_expired_overlay' &&
      [close, cta].every(control => {
        const rect = control.getBoundingClientRect();
        return document.elementFromPoint(rect.left + rect.width/2, rect.top + rect.height/2) === control;
      });
  }), 'expected the centered restore banner after using the daily skip');
  await checkPlacement();
  if (reportPath && browserTarget === 'chrome' && !expectedMajor) {
    await overlay.screenshot({path:path.join(path.dirname(reportPath), 'daily-used.png')});
  }
  // Start a new simulated day with no Skip button. Add a control only
  // after acceleration starts, and have it ignore the first activation.
  await armDailyVideo(fixture, control);
  await setLocalStorage(control, {youtubeDailySkipV1:{day:20000101, count:1}});
  await skip.click();
  await waitFor('manual skip awaiting a late control', () => fixture.evaluate(() =>
    document.querySelector('video').playbackRate === 16));
  await fixture.evaluate(() => {
    const player = document.getElementById('movie_player');
    const button = document.createElement('button');
    button.textContent = 'Skip';
    window.lateClicks = 0;
    button.onclick = () => {
      if (++window.lateClicks === 2) player.classList.remove('ad-showing');
    };
    player.append(button);
  });
  await waitFor('retry of an ignored late Skip', () => fixture.evaluate(() =>
    window.lateClicks === 2 && !document.querySelector('.ad-showing')),
    {timeoutMs:5500,intervalMs:100});
  // Some breaks leave a sponsored card with its own Skip and an ended
  // player. It can have a numbered ID and no legacy Skip button classes.
  await fixture.evaluate(() => {
    const player = document.getElementById('movie_player');
    player.querySelector('video').setAttribute('data-fixture-paused', '');
    const panel = document.createElement('div');
    panel.id = 'video-interstitial-buttoned-centered:fixture';
    const badge = document.createElement('span');
    badge.id = 'ad-badge:12';
    badge.textContent = 'Sponsored';
    const other = document.createElement('button');
    other.textContent = 'Learn more';
    other.onclick = () => { window.wrongControl = true; };
    const button = document.createElement('button');
    button.id = 'skip-button:16';
    button.textContent = 'Skip';
    window.cardClicks = 0;
    button.addEventListener('click', event => {
      if (event.isTrusted === false) return;
      window.cardClicks++;
      panel.remove();
    });
    panel.append(badge, other, button);
    player.append(panel);
  });
  await waitFor('sponsored card Skip over an inactive player', () => fixture.evaluate(() =>
    window.cardClicks === 1), {timeoutMs:3500,intervalMs:50});
  await waitFor('late Skip accounted for', async () => (await history())?.count === 2);
  await sleep(2500);
  await fixture.evaluate(() => document.getElementById('movie_player').classList.add('ad-showing'));
  await fixture.locator('[data-daily="used"]').waitFor({state:'visible'});
  await sleep(400);
  assert(await fixture.evaluate(() => {
    const video = document.querySelector('video');
    return window.lateClicks === 2 && !window.wrongControl && window.cardClicks === 1 &&
      !video.muted && video.playbackRate === 1.5;
  }), 'manual skip carried over to the next ad');
  // Start the two-ad case with no prior skips or review history. A single
  // press must qualify only after the entire break and resumed playback.
  await control.evaluate(async () => {
    await chrome.storage.local.remove(['popupReviewResponded','youtubeReviewV1','youtubeDailySkipV1']);
    await chrome.storage.session.remove(['youtubeDailyReviewV1','youtubeReviewDocument']);
  });
  // YouTube normally opens the watch page in the home page's document.
  // Test the actual tab URL change with and without its custom event.
  const watchUrl = fixture.url();
  await fixture.goto(new URL('/', watchUrl).href);
  await armDailyVideo(fixture, control);
  await overlay.waitFor({state:'visible'});
  assert(!await skip.count(), 'home page incorrectly offered a daily skip');
  await fixture.evaluate(url => history.pushState({}, '', url), watchUrl);
  await skip.waitFor({state:'visible', timeout:5000});
  await fixture.evaluate(() => history.pushState({}, '', '/shorts/fixture'));
  await skip.waitFor({state:'detached', timeout:5000});
  await fixture.evaluate(url => {
    history.pushState({}, '', url);
    document.dispatchEvent(new CustomEvent('yt-navigate-finish', {bubbles:true}));
  }, watchUrl);
  await skip.waitFor({state:'visible'});
  assert(await overlay.count() === 1, 'duplicate expired feedback after YouTube navigation');
  await fixture.evaluate(() => {
    const player = document.getElementById('movie_player');
    window.dailyClicks = 0;
    const badge = document.createElement('span');
    badge.className = 'ytp-ad-badge';
    badge.textContent = 'Ad 1 of 2';
    player.append(badge);
    const button = document.createElement('button');
    button.className = 'ytp-skip-ad-button';
    button.textContent = 'Skip';
    button.disabled = true;
    button.addEventListener('click', event => {
      if (event.isTrusted === false) return;
      window.dailyClicks++;
      const video = player.querySelector('video');
      window.dailyMedia = { rate:video.playbackRate, muted:video.muted };
      button.hidden = true;
      video.dataset.stream = 'resumed-content';
      setTimeout(() => {
        player.classList.remove('ad-showing');
        video.dataset.stream = 'watch';
      }, 1800);
    });
    player.append(button);
  });
  await skip.focus();
  await fixture.keyboard.press('Enter');
  await fixture.locator('[data-daily="handling"]').waitFor({state:'visible',timeout:5000});
  await fixture.evaluate(() => document.dispatchEvent(new CustomEvent('yt-navigate-finish', {bubbles:true})));
  await sleep(450);
  assert(await fixture.evaluate(() => {
    const v = document.querySelector('video');
    return v.muted && v.playbackRate === 16 && !window.dailyClicks &&
      !window.TalonYoutubePlayerGuardController;
  }), 'daily skip fired during the countdown or started paid protection');
  if (reportPath && browserTarget === 'chrome' && !expectedMajor) {
    await overlay.screenshot({path:path.join(path.dirname(reportPath), 'daily-handling.png')});
  }
  await fixture.evaluate(() => { document.querySelector('.ytp-skip-ad-button').disabled = false; });
  await waitFor('daily skip after YouTube countdown', () => fixture.evaluate(() => window.dailyClicks === 1),
    {timeoutMs:4000,intervalMs:50});
  await sleep(1300);
  assert(await fixture.evaluate(() => {
    const v = document.querySelector('video');
    return v.dataset.stream === 'resumed-content' && window.dailyMedia.rate === 1.5 && !window.dailyMedia.muted &&
      v.playbackRate === 1.5 && !v.muted && window.dailyClicks === 1;
  }), 'daily native Skip did not receive and keep the original media state');
  const card = fixture.locator('#talon-youtube-review');
  await waitFor('content gap in the ad break', () => fixture.evaluate(() =>
    document.querySelector('video').dataset.stream === 'watch'), {intervalMs:50});
  await sleep(1100);
  assert(!await card.count() && !await skip.count() && await fixture.evaluate(() => {
    const video = document.querySelector('video');
    return !video.muted && video.playbackRate === 1.5 && window.dailyClicks === 1;
  }), 'free skip touched content or prompted between two ads');
  await fixture.evaluate(() => {
    const player = document.getElementById('movie_player');
    player.querySelector('video').dataset.stream = 'ad-two';
    player.querySelector('.ytp-ad-badge').textContent = 'Ad 2 of 2';
    player.classList.add('ad-showing');
  });
  await waitFor('second ad accelerated with the original gesture', () => fixture.evaluate(() => {
    const video = document.querySelector('video');
    return video.muted && video.playbackRate === 16 && window.dailyClicks === 1;
  }), {timeoutMs:3000,intervalMs:50});
  assert(!await skip.count(), 'the second ad required another manual skip');
  await sleep(400);
  await fixture.evaluate(() => {
    const player = document.getElementById('movie_player');
    const second = document.createElement('button');
    second.className = 'ytp-skip-ad-button';
    second.textContent = 'Skip';
    second.addEventListener('click', event => {
      if (event.isTrusted === false) return;
      const video = player.querySelector('video');
      window.dailySecondMedia = {rate:video.playbackRate, muted:video.muted};
      window.dailyClicks++;
      second.hidden = true;
      player.classList.remove('ad-showing');
      video.dataset.stream = 'watch';
    });
    player.append(second);
  });
  await waitFor('late native Skip on the second ad', () => fixture.evaluate(() =>
    window.dailyClicks === 2 && window.dailySecondMedia.rate === 1.5 && !window.dailySecondMedia.muted),
    {timeoutMs:3000,intervalMs:50});
  await card.waitFor({state:'visible', timeout:7000});
  assert((await history())?.count === 1, 'the first free skip must qualify on its own');
  await waitFor('first free skip review impression', async () =>
    (await getLocalStorage(control, ['youtubeReviewV1'])).youtubeReviewV1?.attempt === 1);
  const title = await control.evaluate(async id => {
    const [response] = await chrome.scripting.executeScript({
      target: { tabId: id }, func: () => chrome.dom.openOrClosedShadowRoot(
        document.getElementById('talon-youtube-review')).querySelector('header span').textContent,
    });
    return response.result;
  }, tabId);
  assert(title === 'Back to your video!', 'unexpected free skip review message');
  assert(await fixture.evaluate(() => window.dailyClicks === 2), 'expected one native activation per ad');
  if (reportPath && browserTarget === 'chrome' && !expectedMajor) {
    await card.screenshot({path:path.join(path.dirname(reportPath), 'daily-review.png')});
  }
  await setLocalStorage(control, {popupReviewResponded:true});
  await card.waitFor({state:'detached'});
  await waitFor('closed card released the review grant', () => control.evaluate(async () =>
    !(await chrome.storage.session.get('youtubeReviewDocument')).youtubeReviewDocument));
  await control.evaluate(() => chrome.storage.local.remove('youtubeReviewV1'));
  await fixture.reload();
  await fixture.locator('[data-daily="used"]').waitFor({state:'visible'});
  assert(!await skip.count() && await getRegisteredContentScriptCount(control) === 0,
    'a review changed skip access or registered automatic protection');
}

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
      { width: '300px', height: '165px', whiteSpace: 'nowrap' }));
    await waitFor('YouTube feedback fits a narrow player in a desktop window', () => fixture.evaluate(() => {
      const player = document.getElementById('movie_player').getBoundingClientRect();
      const overlay = document.getElementById('talon-youtube-ad-feedback');
      if (!overlay) { return false; }
      const bounds = overlay.getBoundingClientRect();
      return bounds.width > 0 && bounds.left >= player.left && bounds.right <= player.right &&
        bounds.top >= player.top && bounds.bottom <= player.bottom &&
        (!overlay.dataset.daily ||
          getComputedStyle(overlay.querySelector('.talon-youtube-ad-feedback-copy')).whiteSpace === 'normal') &&
        Array.from(overlay.querySelectorAll('button, a, .talon-youtube-ad-feedback-title')).every(element => {
          if (getComputedStyle(element).display === 'none') { return true; }
          const rect = element.getBoundingClientRect();
          if (element.matches('button, a') &&
              document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2) !== element) return false;
          return rect.left >= bounds.left && rect.right <= bounds.right &&
            rect.top >= bounds.top && rect.bottom <= bounds.bottom && element.scrollWidth <= element.clientWidth + 1;
        });
    }));
    await fixture.evaluate(() => Object.assign(document.getElementById('movie_player').style,
      { width: '640px', height: '360px', whiteSpace: '' }));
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
      addControl(document.body, 'Skip ads with Premium', 'outside');
      addControl(document.body, 'How to skip ads on YouTube', 'outside');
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
      const unrelated = document.createElement('button');
      unrelated.textContent = 'Learn more';
      empty.append(unrelated);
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
        // Sample relative to the click. Driver polling can outlast this ad.
        window.fixtureHandoff = new Promise(resolve => setTimeout(() => {
          const feedback = document.getElementById('talon-youtube-ad-feedback');
          resolve({
            duringAd: player.classList.contains('ad-showing'),
            restored: video.playbackRate === 1 && video.muted === false,
            continuous: window.fixtureFeedbackRemovals === 0 && feedback !== null &&
              feedback === window.fixtureFeedbackElement && feedback.getClientRects().length > 0,
          });
        }, 500));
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
    const handoff = await fixture.evaluate(() => window.fixtureHandoff);
    assert(handoff.duringAd, 'YouTube Skip transition was sampled after the ad ended');
    assert(handoff.restored,
      'YouTube reapplied ad acceleration during the asynchronous Skip transition');
    assert(handoff.continuous,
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
    await fixture.bringToFront();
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
    await armDailyVideo(fixture, control);
    await waitFor('YouTube expired feedback', () => fixture.evaluate(() => {
      const overlay = document.getElementById('talon-youtube-ad-feedback');
      const cta = overlay?.querySelector('.talon-youtube-ad-feedback-cta');
      return overlay?.dataset.mode === 'expired' && overlay.dataset.daily === 'ready' &&
        cta?.textContent === 'Skip Unlimited Ads' && cta.getAttribute('aria-label') === cta.textContent &&
        overlay.querySelector('.talon-daily-skip')?.textContent === 'Skip Ad for Free' &&
        overlay.getAttribute('aria-label') === 'Talon Defender. Want to skip this YouTube ad?' &&
        cta.getClientRects().length > 0 && getComputedStyle(cta).pointerEvents === 'auto' &&
        cta.href === 'https://talondefender.com/en/trial-expired/?source=youtube_expired_overlay';
    }));
    await checkNarrowFeedback();
    await fixture.evaluate(() => document.getElementById('movie_player').classList.remove('ad-showing'));
    await waitFor('YouTube expired feedback clears after ad', () => fixture.evaluate(() =>
      document.getElementById('talon-youtube-ad-feedback') === null));
    // A returning ad marker can display the daily action. It cannot
    // accelerate the movie or grant a playback request by itself.
    const blink = await control.evaluate(async id => {
      const [row] = await chrome.scripting.executeScript({target:{tabId:id}, func:() => {
        const player = document.getElementById('movie_player');
        const observer = globalThis.TalonYoutubeEntitlementObserverController;
        player.classList.add('ad-showing');
        observer.tick();
        const video = player.querySelector('video');
        const safe = !!player.querySelector('.talon-daily-skip') &&
          !observer.takeDailyRequest() && !video.muted && video.playbackRate === 1.5;
        player.classList.remove('ad-showing');
        observer.tick();
        return safe;
      }});
      return row.result;
    }, await getTabIdForUrl(control, fixture.url()));
    assert(blink, 'an ad marker blink changed playback or the daily action');
    await fixture.evaluate(() => {
      document.querySelector('video').dataset.stream = 'next-ad';
      document.getElementById('movie_player').classList.add('ad-showing');
    });
    await waitFor('YouTube expired feedback returns for next ad', () => fixture.evaluate(() =>
      document.getElementById('talon-youtube-ad-feedback')?.dataset.mode === 'expired'));
    // YouTube can reuse a player across watch pages and show the new
    // clip before providing a plain ad label without a countdown.
    const watchAddress = fixture.url();
    await fixture.evaluate(() => {
      document.getElementById('movie_player').classList.remove('ad-showing');
      history.replaceState({}, '', '/watch?v=later-video');
      document.querySelector('video').dataset.stream = 'later-clip';
      document.dispatchEvent(new Event('yt-navigate-finish'));
    });
    await fixture.locator('#talon-youtube-ad-feedback').waitFor({state:'detached'});
    await sleep(3500);
    await fixture.evaluate(() => {
      const player = document.getElementById('movie_player');
      player.insertAdjacentHTML('beforeend', '<span class="ytp-ad-badge">Ad</span>');
      player.classList.add('ad-showing');
    });
    const offer = fixture.locator('#talon-youtube-ad-feedback[data-daily="ready"]');
    await offer.waitFor({state:'visible',timeout:5000});
    assert(await offer.evaluate(root => {
      const video = document.querySelector('video');
      return root.getAttribute('aria-label') === 'Talon Defender. Want to skip this YouTube ad?' &&
        root.querySelector('a')?.textContent === 'Skip Unlimited Ads' &&
        root.querySelector('.talon-daily-skip')?.textContent === 'Skip Ad for Free' &&
        !video.muted && video.playbackRate === 1.5;
    }), 'a late label changed the free banner or playback');
    await offer.locator('.talon-daily-close').click();
    await sleep(750);
    assert(!await fixture.locator('#talon-youtube-ad-feedback').count(), 'dismissed offer reopened on the same ad');
    await fixture.evaluate(url => {
      document.querySelector('.ytp-ad-badge').remove();
      document.querySelector('video').dataset.stream = 'new-break';
      history.replaceState({}, '', url);
      document.dispatchEvent(new Event('yt-navigate-finish'));
    }, watchAddress);
    await fixture.locator('#talon-youtube-ad-feedback').waitFor({state:'visible',timeout:5000});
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
    await armDailyVideo(fixture, control);
    await waitFor('YouTube expired feedback after navigation', () => fixture.evaluate(() =>
      document.getElementById('talon-youtube-ad-feedback')?.dataset.mode === 'expired'));
    await checkDailySkip(fixture, control);
    await writeEntitlementState(control, { local: entitlementBefore, sync: syncBefore });
    await waitFor('YouTube restored entitlement', async () =>
      (await sendRuntimeMessage(control, { what: 'getEntitlementStatus' }))?.status === 'trial');
    await waitFor('YouTube entitlement live restoration', () => fixture.evaluate(() =>
      window.TalonYoutubePlayerGuardController?.isActive?.() === true &&
      document.querySelector('video').playbackRate === 16 &&
      document.getElementById('talon-youtube-ad-feedback')?.dataset.mode === 'protected'));
    assert(await fixture.evaluate(() => document.querySelectorAll('#talon-youtube-ad-feedback').length === 1),
      'YouTube entitlement restoration left duplicate feedback');
    await checkYoutubeReview(fixture, control);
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
