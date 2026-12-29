import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import {
  applyFilteringModeMutationWithRetry,
  applyRulesetToggleDelta,
  applyRulesetToggleChange,
  createRulesetToggleDelta,
  createSerializedActionQueue,
  filteringModesEqual,
  formatRulesetApplyError,
  getRulesetToggleState,
  mergeFilteringModeChanges,
  normalizeEnabledRulesets,
  normalizeFilteringModes,
  parsePauseSnapshotRecord,
  PAUSED_FILTERING_MODES,
} from '../options/ruleset-toggle-state.js';
import {
  planStaticRulesetQuotaChange,
} from '../js/default-rulesets.js';

test('normalizeEnabledRulesets removes duplicates and invalid ids', () => {
  assert.deepEqual(
    normalizeEnabledRulesets(['easylist', '', ' easylist ', null, 'easyprivacy']),
    ['easylist', 'easyprivacy']
  );
});

test('getRulesetToggleState reports full, partial, and disabled states intuitively', () => {
  assert.deepEqual(
    getRulesetToggleState(['ublock-filters', 'easylist'], ['ublock-filters', 'easylist']),
    { enabledCount: 2, allEnabled: true, anyEnabled: true, partial: false }
  );

  assert.deepEqual(
    getRulesetToggleState(['ublock-filters'], ['ublock-filters', 'easylist']),
    { enabledCount: 1, allEnabled: false, anyEnabled: true, partial: true }
  );

  assert.deepEqual(
    getRulesetToggleState([], ['ublock-filters', 'easylist']),
    { enabledCount: 0, allEnabled: false, anyEnabled: false, partial: false }
  );
});

test('applyRulesetToggleChange enables and disables only the targeted rulesets', () => {
  assert.deepEqual(
    applyRulesetToggleChange(
      ['easyprivacy'],
      ['ublock-filters', 'easylist'],
      true
    ).sort(),
    ['easylist', 'easyprivacy', 'ublock-filters']
  );

  assert.deepEqual(
    applyRulesetToggleChange(
      ['ublock-filters', 'easylist', 'easyprivacy'],
      ['ublock-filters', 'easylist'],
      false
    ),
    ['easyprivacy']
  );
});

test('ruleset deltas preserve unrelated rulesets', () => {
  const enableDelta = createRulesetToggleDelta(['annoyances-cookies'], true);
  const disableDelta = createRulesetToggleDelta(['annoyances-overlays'], false);

  assert.deepEqual(enableDelta, {
    enableRulesets: ['annoyances-cookies'],
    disableRulesets: [],
  });
  assert.deepEqual(
    applyRulesetToggleDelta(
      applyRulesetToggleDelta(
        ['easylist', 'annoyances-overlays'],
        enableDelta
      ),
      disableDelta
    ).sort(),
    ['annoyances-cookies', 'easylist']
  );
});

test('serialized action queue preserves rapid mutation order and survives a rejection', async () => {
  const queue = createSerializedActionQueue();
  const events = [];
  let releaseFirst;
  const firstGate = new Promise(resolve => {
    releaseFirst = resolve;
  });

  const first = queue.enqueue(async () => {
    events.push('first:start');
    await firstGate;
    events.push('first:end');
  });
  const failed = queue.enqueue(async () => {
    events.push('second');
    throw new Error('expected');
  });
  const third = queue.enqueue(async () => {
    events.push('third');
  });

  await Promise.resolve();
  assert.deepEqual(events, ['first:start']);
  assert.equal(queue.pendingCount, 3);
  releaseFirst();
  await first;
  await assert.rejects(failed, /expected/);
  await third;

  assert.deepEqual(events, ['first:start', 'first:end', 'second', 'third']);
  assert.equal(queue.pendingCount, 0);
});

test('global-pause resume merges changes made while protection was paused', () => {
  const saved = {
    none: ['allowed.example'],
    basic: [],
    optimal: ['all-urls', 'checkout.example'],
    complete: [],
  };
  const paused = {
    none: ['all-urls'],
    basic: [],
    optimal: [],
    complete: [],
  };
  const changedWhilePaused = {
    none: ['all-urls', 'newly-allowed.example'],
    basic: [],
    optimal: [],
    complete: ['checkout.example'],
  };

  const merged = mergeFilteringModeChanges(saved, paused, changedWhilePaused);
  assert.deepEqual(merged, {
    none: ['allowed.example', 'newly-allowed.example'],
    basic: [],
    optimal: ['all-urls'],
    complete: ['checkout.example'],
  });
  assert.equal(filteringModesEqual(merged, {
    complete: ['checkout.example'],
    optimal: ['all-urls'],
    basic: [],
    none: ['newly-allowed.example', 'allowed.example'],
  }), true);
  assert.equal(normalizeFilteringModes({
    none: ['duplicate.example'],
    basic: [],
    optimal: ['duplicate.example'],
    complete: [],
  }), null);
});

test('global-pause CAS re-merges a concurrent site change and retries once', async () => {
  const saved = {
    none: ['allowed.example'],
    basic: [],
    optimal: ['all-urls'],
    complete: [],
  };
  const paused = {
    none: ['all-urls'],
    basic: [],
    optimal: [],
    complete: [],
  };
  const requests = [];
  const result = await applyFilteringModeMutationWithRetry({
    initialState: { ...paused, configRevision: 4 },
    buildModes: currentModes =>
      mergeFilteringModeChanges(saved, paused, currentModes),
    apply: async request => {
      requests.push(request);
      if (requests.length === 1) {
        return {
          error: 'stale_filtering_mode_revision',
          configRevision: 5,
          none: ['all-urls', 'newly-allowed.example'],
          basic: [],
          optimal: [],
          complete: ['checkout.example'],
        };
      }
      return {
        ...request.modes,
        configRevision: 6,
      };
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.attempts, 2);
  assert.deepEqual(requests.map(request => request.expectedRevision), [4, 5]);
  assert.deepEqual(requests[1].modes, {
    none: ['allowed.example', 'newly-allowed.example'],
    basic: [],
    optimal: ['all-urls'],
    complete: ['checkout.example'],
  });
});

test('Pop-ups and Extra protection own disjoint rulesets', async () => {
  const source = await readFile(new URL('../options/options.js', import.meta.url), 'utf8');
  const extraProtectionBlock = source.match(
    /const EXTRA_PROTECTION_RULESETS = \[([\s\S]*?)\];/
  )?.[1] || '';
  assert.doesNotMatch(extraProtectionBlock, /annoyances-overlays/);
  assert.match(source, /rulesets: \["annoyances-overlays"\]/);
  assert.match(source, /enableRulesetIds: delta\.enableRulesets/);
  assert.match(source, /disableRulesetIds: delta\.disableRulesets/);
  assert.match(source, /request\.expectedRevision = rulesetConfigRevision/);
  assert.match(source, /result\?\.error === "stale_ruleset_revision"/);
  assert.doesNotMatch(source, /enabledRulesets: next/);
});

test('customer locales stay valid and internal hotfix refresh state stays out of customer UI', async () => {
  const localeExpectations = new Map([
    ['ja', ['追加保護', '一部有効']],
    ['ko', ['추가 보호', '일부 활성화']],
    ['fi', ['Lisäsuojaus', 'Osittain käytössä']],
    ['sv', ['Extra skydd', 'Delvis aktiv']],
  ]);
  for (const [locale, [label, partial]] of localeExpectations) {
    const raw = await readFile(
      new URL(`../_locales/${locale}/messages.json`, import.meta.url),
      'utf8'
    );
    const messages = JSON.parse(raw);
    assert.ok(messages.optionsAllowedSitesPaused.message.trim());
    assert.equal(messages.optionsFilterExtraProtectionLabel.message, label);
    assert.equal(messages.uiPartial.message, partial);
    assert.doesNotMatch(messages.optionsFilterExtraProtectionNote.message, /\?/);
    assert.equal(messages.popupRuntimeHotfixReloadNotice, undefined);
    assert.equal(messages.popupRuntimeReloadNotice, undefined);
    assert.equal(messages.popupRuntimeHotfixReloadButton, undefined);
  }

  for (const locale of ['da', 'de', 'en', 'es', 'fr', 'it', 'nb', 'nl', 'no']) {
    const raw = await readFile(
      new URL(`../_locales/${locale}/messages.json`, import.meta.url),
      'utf8'
    );
    const messages = JSON.parse(raw);
    assert.ok(messages.optionsAllowedSitesPaused.message.trim());
    assert.doesNotMatch(messages.optionsFilterExtraProtectionLabel.message, /\?/);
    assert.doesNotMatch(messages.optionsFilterExtraProtectionNote.message, /\?/);
    assert.equal(messages.popupRuntimeHotfixReloadNotice, undefined);
    assert.equal(messages.popupRuntimeReloadNotice, undefined);
    assert.equal(messages.popupRuntimeHotfixReloadButton, undefined);
  }

  const popupSource = await readFile(
    new URL('../popup/popup.js', import.meta.url),
    'utf8'
  );
  const popupHtml = await readFile(
    new URL('../popup/popup.html', import.meta.url),
    'utf8'
  );
  const popupCss = await readFile(
    new URL('../popup/popup.css', import.meta.url),
    'utf8'
  );
  const backgroundSource = await readFile(
    new URL('../js/background.js', import.meta.url),
    'utf8'
  );
  const badgeSyncStart = backgroundSource.indexOf(
    'const refreshReloadNeededBadgeForTab = async ('
  );
  const badgeSyncEnd = backgroundSource.indexOf(
    'const refreshReloadNeededBadges = async () =>',
    badgeSyncStart
  );
  assert.ok(badgeSyncStart >= 0 && badgeSyncEnd > badgeSyncStart);
  const badgeSyncSource = backgroundSource.slice(badgeSyncStart, badgeSyncEnd);

  assert.doesNotMatch(popupSource, /runtimeNotice|popupRuntimeHotfix|popupRuntimeReloadNotice/);
  assert.doesNotMatch(popupHtml, /runtimeNotice|Reload this tab to finish applying/);
  assert.doesNotMatch(popupCss, /\.runtime-notice/);
  assert.doesNotMatch(backgroundSource, /RUNTIME_RELOAD_ACTION_TITLE|HOTFIX_RELOAD_BADGE_COLOR/);
  assert.doesNotMatch(badgeSyncSource, /setActionBadgeBackgroundColor|setActionBadgeTextColor|text: '!'/);
  assert.match(badgeSyncSource, /setActionBadgeText\(\{ tabId, text: '' \}\)/);
  assert.match(badgeSyncSource, /setActionTitle\(\{ tabId, title: DEFAULT_ACTION_TITLE \}\)/);
});

test('planStaticRulesetQuotaChange preserves current state when Chrome static rule quota is too small', () => {
  const details = new Map([
    ['easylist', { rules: { plain: 3000 } }],
    ['regional', { rules: { plain: 5000 } }],
    ['disabled', { rules: { plain: 1000 } }],
  ]);

  assert.deepEqual(
    planStaticRulesetQuotaChange({
      beforeIds: new Set(['easylist', 'disabled']),
      enableRulesetIds: ['regional'],
      disableRulesetIds: ['disabled'],
      rulesetDetails: details,
      availableStaticRuleCount: 2500,
      maxEnabledStaticRulesets: 50,
    }),
    {
      ok: false,
      error: 'static_ruleset_quota_exceeded',
      requiredStaticRuleCount: 5000,
      availableStaticRuleCount: 2500,
      freedStaticRuleCount: 1000,
      projectedAvailableStaticRuleCount: 3500,
    }
  );
});

test('planStaticRulesetQuotaChange accepts requests that fit rule and ruleset limits', () => {
  const details = new Map([
    ['regional', { rules: { plain: 1200 } }],
  ]);
  const plan = planStaticRulesetQuotaChange({
    beforeIds: new Set(['easylist']),
    enableRulesetIds: ['regional'],
    disableRulesetIds: [],
    rulesetDetails: details,
    availableStaticRuleCount: 1500,
    maxEnabledStaticRulesets: 50,
  });

  assert.equal(plan.ok, true);
  assert.equal(plan.requiredStaticRuleCount, 1200);
  assert.equal(plan.projectedAvailableStaticRuleCount, 1500);
});

test('formatRulesetApplyError creates clear quota messages for the options UI', () => {
  assert.equal(
    formatRulesetApplyError({
      error: 'static_ruleset_quota_exceeded',
      staticRuleQuota: {
        requiredStaticRuleCount: 5000,
        projectedAvailableStaticRuleCount: 3500,
      },
    }),
    'Chrome rule limit: needs 5000, available 3500'
  );

  assert.equal(
    formatRulesetApplyError({
      error: 'static_ruleset_count_limit',
      staticRuleQuota: {
        enabledAfterCount: 51,
        maxEnabledStaticRulesets: 50,
      },
    }),
    'Chrome ruleset limit: 51/50'
  );
});

test('Settings shows the same paused exceptions the popup will restore', () => {
  const modes = {none:['shop.example.org'], basic:[], optimal:['all-urls'], complete:[]};
  const record = {schemaVersion:1, revision:'a', modes, pausedModes:PAUSED_FILTERING_MODES};
  for (const value of [record, modes]) {
    const parsed = parsePauseSnapshotRecord(value);
    const current = {...PAUSED_FILTERING_MODES, none:['all-urls', 'news.example.org']};
    const shown = mergeFilteringModeChanges(parsed.modes, parsed.pausedModes, current);
    assert.deepEqual(shown.none, ['shop.example.org', 'news.example.org']);
    assert.deepEqual(modes.none, ['shop.example.org']);
  }
  assert.equal(parsePauseSnapshotRecord({...record, revision:''}), null);
});

test('Allowed Sites rejects a malformed scheme before interpreting a host and port', async () => {
  const source = await readFile(new URL('../options/options.js', import.meta.url), 'utf8');
  const parse = new Function(source.slice(source.indexOf('function normalizeHostname(')) + '\nreturn normalizeHostname')();
  for (const value of ['https:/example.org', 'http:/example.org', 'file:/path', 'ftp:/host',
    'https:///example.org', 'https:\\example.org', 'http:/', 'https:example.org']) {
    assert.equal(parse(value), null, value);
  }
  for (const [value, host] of [['printer:8001/status','printer'],['localhost:80','localhost'],
    ['[::1]:3000','[::1]'],['HTTPS://example.org/path','example.org']]) {
    assert.equal(parse(value), host, value);
  }
});

test('Allowed Sites accepts one DNS root dot but rejects repeated terminal dots', async () => {
  const source = await readFile(new URL('../options/options.js', import.meta.url), 'utf8');
  const parse = new Function(source.slice(source.indexOf('function normalizeHostname(')) + '\nreturn normalizeHostname')();
  for (const value of ['example.org..', 'news.example.org.../story', 'bücher.de。.', 'example.org.%2E']) {
    assert.equal(parse(value), null, value);
    assert.equal(parse(value, true), null, value);
  }
  assert.equal(parse('news.example.org.:8090/a..'), 'news.example.org');
});

test('Allowed Sites detects a bare second site without rejecting files or nested redirects', async () => {
  const source = await readFile(new URL('../options/options.js', import.meta.url), 'utf8');
  const {isListedPublicSuffix} = await import('../js/site-key.js');
  const parse = new Function('isListedPublicSuffix',source.slice(source.indexOf('function normalizeHostname(')) +
    '\nreturn normalizeHostname')(isListedPublicSuffix);
  for (const tail of [' example.com', ',example.com', '; example.com:443/path',
    ' bücher.de', ' 127.0.0.1:8080', ',[::1]']) {
    assert.equal(parse('https://example.org/story'+tail),null,tail);
  }
  for (const path of ['item,backup.zip','item;movie.mov','view;item=summer.zip',
    'story?source=today example.com','story#today example.com']) {
    const value = 'https://example.org/' + path;
    assert.equal(parse(value), null, path);
    assert.equal(parse(value, true), 'example.org', path);
  }
  for (const bad of ['https://example.org/a https://example.com/', 'https://user@example.org/a,backup.zip',
    'all-urls/a,backup.zip', 'example.org,example.com']) {
    assert.equal(parse(bad, true), null, bad);
  }
  for (const path of ['story, summer.html','two words','path,chapter-2','story?redirect=https://example.com',
    'story?values=one,example.com','article#see,more','album,01.jpg']) {
    assert.equal(parse('https://example.org/'+path),'example.org',path);
  }
});

test('Allowed Sites rejects pasted URL lists while preserving single URL parameters', async () => {
  const source = await readFile(new URL('../options/options.js', import.meta.url), 'utf8');
  const parse = new Function(source.slice(source.indexOf('function normalizeHostname(')) + '\nreturn normalizeHostname')();
  for (const separator of [' ', ',', '; ', '\n', '\t', '']) {
    const value = 'https://example.org/story/' + separator + 'https://example.com/';
    assert.equal(parse(value), null, value);
  }
  for (const path of ['story,chapter-2', 'two words', 'story?next=https://example.com/a,b',
    'story#https://example.com', 'story?a=1,2']) {
    assert.equal(parse('https://example.org/' + path), 'example.org', path);
  }
});

test('Settings guards edits with the displayed revision and removes only the selected entry', async () => {
  const source = await readFile(new URL('../options/options.js', import.meta.url), 'utf8');
  const actions = source.slice(source.indexOf('async function handleAllowlistSubmit('));
  const modes = {none:['shop.example.org', 'example.org'], basic:[], optimal:['all-urls'], complete:[]};
  const state = {modes, configRevision:9, entries:modes.none};
  const { isListedPublicSuffix } = await import('../js/site-key.js');
  const { isInternalUnfilteredHostname } = await import('../js/breakage-policy.js');
  const input = {value:'https://www.example.com/watch?x=1',
    setCustomValidity(value) { this.message = value; }, reportValidity() {}};
  const sent = [];
  let reads = 0;
  const setup = new Function('allowlistState','allowlistInput','chrome','refreshAllowlist',
    'isListedPublicSuffix', 'isInternalUnfilteredHostname', `
    const MODE_NONE = 0;
    const runAllowlistMutation = fn => fn();
    const t = key => key;
    ${actions}
    return {handleAllowlistRemove, handleAllowlistSubmit, normalizeHostname};
  `);
  const view = setup(state, input, {runtime:{async sendMessage(data) {
    sent.push(data);
    return {error:'stale_filtering_mode_revision'};
  }}}, () => { reads++; }, isListedPublicSuffix, isInternalUnfilteredHostname);
  const submit = () => view.handleAllowlistSubmit({preventDefault() {}});
  await submit();
  assert.equal(sent[0].hostname, 'www.example.com');
  assert.equal(sent[0].expectedRevision, 9);
  assert.equal(input.value, 'https://www.example.com/watch?x=1');
  for (const site of ['com', 'co.uk.', 'org', 'help.talondefender.com', 'example..com']) {
    input.value = site;
    await submit();
    assert.equal(input.message, site.includes('talondefender') ? 'popupSiteExcluded' : 'optionsSiteRequired');
    assert.equal(sent.length, 1);
  }
  for (const local of ['printer', 'localhost', '127.0.0.1', '[::1]']) {
    assert.equal(isListedPublicSuffix(view.normalizeHostname(local)), false);
  }
  assert.equal(view.normalizeHostname('Example.ORG.'), 'example.org');
  assert.equal(view.normalizeHostname('printer:8001/status'), 'printer');
  assert.equal(view.normalizeHostname('http://example.org/status'), 'example.org');
  assert.equal(view.normalizeHostname('[::1]:7000'), '[::1]');
  assert.equal(view.normalizeHostname('https://example.org/page?a=1,2'), 'example.org');
  assert.equal(view.normalizeHostname('bücher.example'), 'xn--bcher-kva.example');
  assert.deepEqual(normalizeFilteringModes({...modes, none:['example.org.', 'example.org']}).none,
    ['example.org']);
  const button = {dataset:{revision:'9'}};
  await view.handleAllowlistRemove('shop.example.org', button);
  assert.deepEqual(sent[1], {what:'setFilteringModeDetails', expectedRevision:9,
    modes:{...modes, none:['example.org']}});
  assert.equal(reads, 2);
  await view.handleAllowlistRemove('shop.example.org', {dataset:{revision:'8'}});
  state.paused = true;
  await submit();
  await view.handleAllowlistRemove('shop.example.org', button);
  assert.equal(sent.length, 2);
  for (const value of ['*', 'all-urls', '*.example.org', '%2a', 'chrome://settings/privacy',
    'chrome-extension://sample/options/options.html', 'ftp://example.org/files',
    'a.example.org,b.example.org', 'a.example.org;b.example.org', 'user@example.org']) {
    assert.equal(view.normalizeHostname(value), null);
  }
});
