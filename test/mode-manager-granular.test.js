import test from 'node:test';
import assert from 'node:assert/strict';

const clone = value => value === undefined ? undefined : structuredClone(value);

const createStorageArea = data => ({
  async get(keys) {
    if (keys === null) return clone(data);
    if (Array.isArray(keys)) {
      return Object.fromEntries(keys
        .filter(key => Object.hasOwn(data, key))
        .map(key => [key, clone(data[key])]));
    }
    return Object.hasOwn(data, keys) ? { [keys]: clone(data[keys]) } : {};
  },
  async set(values) {
    Object.assign(data, clone(values));
  },
  async remove(keys) {
    for (const key of Array.isArray(keys) ? keys : [keys]) delete data[key];
  },
});

test('granular permission reconciliation preserves Complete sites covered by exact or parent grants', async () => {
  const initialModes = {
    configRevision: 0,
    none: [],
    basic: [],
    optimal: ['all-urls'],
    complete: [],
  };
  const localData = { filteringModeDetails: clone(initialModes) };
  const sessionData = { filteringModeDetails: clone(initialModes) };
  const updateRules = (rules, {removeRuleIds = [], addRules = []}) => [
    ...rules.filter(rule => !removeRuleIds.includes(rule.id)),
    ...clone(addRules),
  ];
  let dynamicRules = [];
  let sessionRules = [];
  const browserStub = {
    declarativeNetRequest: {
      MAX_NUMBER_OF_DYNAMIC_RULES: 5000,
      MAX_NUMBER_OF_REGEX_RULES: 1000,
      RuleConditionKeys: {},
      async getDynamicRules() { return clone(dynamicRules); },
      async getSessionRules() { return clone(sessionRules); },
      async updateDynamicRules(delta) { dynamicRules = updateRules(dynamicRules, delta); },
      async updateSessionRules(delta) { sessionRules = updateRules(sessionRules, delta); },
    },
    permissions: {
      async getAll() { return { origins: [] }; },
    },
    runtime: {
      id: 'talon-mode-manager-granular-test',
      getManifest() {
        return { permissions: [], declarative_net_request: { rule_resources: [] } };
      },
      getURL(path = '') {
        return new URL(
          path,
          'chrome-extension://talon-mode-manager-granular-test/'
        ).toString();
      },
    },
    storage: {
      local: createStorageArea(localData),
      session: createStorageArea(sessionData),
      managed: { async get() { return {}; } },
    },
    tabs: { TAB_ID_NONE: -1 },
  };
  globalThis.self = globalThis;
  globalThis.browser = browserStub;
  globalThis.chrome = browserStub;
  globalThis.BroadcastChannel = class { postMessage() {} };

  const {
    MODE_BASIC,
    MODE_OPTIMAL,
    applyEffectiveModeDeltaToUser,
    applyManagedFilteringModes,
    reconcileGranularPermissionModes,
    setFilteringModeDetails,
  } = await import('../js/mode-manager.js');
  const filteringModes = {
    none: new Set(),
    basic: new Set(['all-urls']),
    optimal: new Set(),
    complete: new Set([
      'exact.example',
      'child.parent.example',
      'revoked.example',
    ]),
  };
  const modified = reconcileGranularPermissionModes({
    filteringModes,
    beforeAllowedHostnames: new Set([
      'exact.example',
      'parent.example',
      'revoked.example',
    ]),
    afterAllowedHostnames: new Set([
      'exact.example',
      'parent.example',
      'new.example',
    ]),
    fallbackMode: MODE_BASIC,
  });

  assert.equal(modified, true);
  assert.equal(filteringModes.complete.has('exact.example'), true);
  assert.equal(filteringModes.complete.has('child.parent.example'), true);
  assert.equal(filteringModes.complete.has('revoked.example'), false);
  assert.equal(filteringModes.optimal.has('new.example'), true);
  assert.equal(MODE_OPTIMAL, 2);

  assert.equal(reconcileGranularPermissionModes({
    filteringModes,
    beforeAllowedHostnames: new Set([
      'exact.example',
      'parent.example',
      'new.example',
    ]),
    afterAllowedHostnames: new Set([
      'exact.example',
      'parent.example',
      'new.example',
    ]),
    fallbackMode: MODE_BASIC,
  }), false);

  const rawUserModes = {
    none: new Set(),
    basic: new Set(),
    optimal: new Set(['all-urls']),
    complete: new Set(['user-complete.example']),
  };
  const managedEffectiveModes = applyManagedFilteringModes(
    rawUserModes,
    'complete',
    ['managed-none.example']
  );
  const desiredEffectiveModes = {
    none: new Set(managedEffectiveModes.none),
    basic: new Set(managedEffectiveModes.basic),
    optimal: new Set(managedEffectiveModes.optimal),
    complete: new Set(managedEffectiveModes.complete),
  };
  desiredEffectiveModes.basic.add('user-basic.example');
  const updatedRawUserModes = {
    none: new Set(rawUserModes.none),
    basic: new Set(rawUserModes.basic),
    optimal: new Set(rawUserModes.optimal),
    complete: new Set(rawUserModes.complete),
  };
  applyEffectiveModeDeltaToUser(
    updatedRawUserModes,
    managedEffectiveModes,
    desiredEffectiveModes
  );

  assert.equal(updatedRawUserModes.optimal.has('all-urls'), true);
  assert.equal(updatedRawUserModes.complete.has('all-urls'), false);
  assert.equal(updatedRawUserModes.none.has('managed-none.example'), false);
  assert.equal(updatedRawUserModes.basic.has('user-basic.example'), true);
  const reappliedEffectiveModes = applyManagedFilteringModes(
    updatedRawUserModes,
    'complete',
    ['managed-none.example']
  );
  assert.equal(reappliedEffectiveModes.complete.has('all-urls'), true);
  assert.equal(reappliedEffectiveModes.none.has('managed-none.example'), true);

  const userWithParentException = {
    none: new Set(['parent.example']), basic: new Set(['all-urls']),
    optimal: new Set(['child.parent.example']), complete: new Set(),
  };
  const managedParentException = applyManagedFilteringModes(
    userWithParentException, undefined, ['parent.example']
  );
  assert.equal(managedParentException.optimal.has('child.parent.example'), false);
  assert.equal(userWithParentException.optimal.has('child.parent.example'), true);
  const policyRemoved = applyManagedFilteringModes(userWithParentException, undefined, []);
  assert.equal(policyRemoved.optimal.has('child.parent.example'), true);

  const { setFilteringMode } = await import('../js/mode-manager.js');
  for (const hostname of ['com', 'co.uk.', 'org']) {
    await assert.rejects(setFilteringMode(hostname, 0), {code:'invalid_site_suffix'});
    await assert.rejects(setFilteringModeDetails({...rawUserModes, none:[hostname]}),
      {code:'invalid_site_suffix'});
  }
  let staleError;
  try {
    await setFilteringModeDetails(rawUserModes, 999);
  } catch (error) {
    staleError = error;
  }
  assert.equal(staleError?.code, 'stale_filtering_mode_revision');
  assert.equal(staleError?.currentDetails?.configRevision, 0);
  assert.deepEqual(staleError?.currentDetails?.optimal, ['all-urls']);
  const storedAfterConflict = await browserStub.storage.local.get(
    'filteringModeDetails'
  );
  assert.equal(storedAfterConflict.filteringModeDetails.configRevision, 0);
});

test('pause and resume round-trip explicit exceptions even when both effective levels are off', async () => {
  const { applyEffectiveModeDeltaToUser } = await import('../js/mode-manager.js');
  const paused = { none: new Set(['all-urls']), basic: new Set(), optimal: new Set(), complete: new Set() };
  const saved = {
    none: new Set(['example.org', 'www.youtube.com']),
    basic: new Set(['basic.example']), optimal: new Set(['all-urls']), complete: new Set(['full.example']),
  };
  const user = structuredClone(saved);
  applyEffectiveModeDeltaToUser(user, saved, paused);
  assert.deepEqual(user, paused);
  applyEffectiveModeDeltaToUser(user, paused, saved);
  assert.deepEqual(user, saved);
  const edited = structuredClone(paused);
  edited.optimal.add('example.org');
  const merged = structuredClone(saved);
  merged.none.delete('example.org');
  merged.optimal.add('example.org');
  const afterEdit = structuredClone(edited);
  applyEffectiveModeDeltaToUser(afterEdit, edited, merged);
  assert.deepEqual(afterEdit, merged);
});

test('a stale site confirmation cannot remove a newer parent exception', async () => {
  const { setFilteringMode } = await import('../js/mode-manager.js');
  await assert.rejects(setFilteringMode('shop.example.org', 2, 999), {code:'stale_filtering_mode_revision'});
});

test('IPv6 exceptions use exact authorities and ordinary domain patterns keep their scope', async () => {
  const { matchesFromHostnames, hostnamesFromMatches } = await import('../js/utils.js');
  const hosts = ['[::1]', '[2001:db8::9]', 'example.org', 'all-urls'];
  const patterns = matchesFromHostnames(hosts);
  assert.deepEqual(patterns, ['*://[::1]/*', '*://[2001:db8::9]/*', '*://*.example.org/*', '<all_urls>']);
  assert.deepEqual(hostnamesFromMatches(patterns), hosts);
});

test('nested paused exceptions match the exact site and disappear on resume', async () => {
  const { setFilteringModeDetails, getFilteringMode } = await import('../js/mode-manager.js');
  const dnr = globalThis.chrome.declarativeNetRequest;
  const extraRules = async () => (await dnr.getDynamicRules()).filter(r => r.id >= 8100000 && r.id < 8200000);
  const modes = {
    none:['all-urls','www.example.org','elsewhere.example'],
    basic:[], optimal:['example.org'], complete:[],
  };
  await setFilteringModeDetails(modes);
  const paused = await extraRules();
  const origins = ['http://www.example.org', 'https://www.example.org'];
  assert.deepEqual(paused.map(r => r.condition.urlFilter).sort(),
    origins.flatMap(origin => ['|' + origin + '.^', '|' + origin + '^']));
  for (const rule of paused) {
    assert.equal(rule.action.type, 'allowAllRequests');
    assert.deepEqual(rule.condition.requestDomains, ['www.example.org']);
    assert.deepEqual(rule.condition.resourceTypes, ['main_frame']);
  }
  assert.equal(await getFilteringMode('www.example.org'), 0);
  assert.equal(await getFilteringMode('example.org'), 2);
  assert.equal(await getFilteringMode('news.www.example.org'), 2);
  await setFilteringModeDetails({...modes, none:['www.example.org'], optimal:['all-urls']});
  assert.deepEqual(await extraRules(), []);
  assert.equal(await getFilteringMode('www.example.org'), 0);
  assert.equal(await getFilteringMode('news.www.example.org'), 0);
});

test('paused protection choices survive parent selection and resume without removing other exceptions', async () => {
  const { setFilteringModeDetails, getFilteringModeDetails, setFilteringMode, getFilteringMode } =
    await import('../js/mode-manager.js');
  const { mergeFilteringModeChanges } = await import('../options/ruleset-toggle-state.js');
  const paused = { none: ['all-urls'], basic: [], optimal: [], complete: [] };
  const saved = { none: ['shop.example.org', 'other.example.net'], basic: [], optimal: ['all-urls'], complete: [] };
  const read = () => getFilteringModeDetails(true);
  const select = async (host, level) => {
    assert.equal(await setFilteringMode(host, level, (await read()).configRevision), level);
  };
  for (const reselect of [false, true]) {
    await setFilteringModeDetails(paused);
    await select('shop.example.org', 2);
    if (reselect) await select('shop.example.org', 0);
    await select('example.org', 2);
    if (reselect) await select('shop.example.org', 2);
    const current = await read();
    const restored = mergeFilteringModeChanges(saved, paused, current);
    assert.deepEqual(restored.none, ['other.example.net']);
    await setFilteringModeDetails(restored, current.configRevision);
    assert.equal(await getFilteringMode('shop.example.org'), 2);
    assert.equal(await getFilteringMode('mail.example.org'), 2);
    assert.equal(await getFilteringMode('other.example.net'), 0);
  }
});

test('a paused popup choice requires the protected parent and persists the chosen domain', async () => {
  const { setFilteringModeDetails, getFilteringModeDetails, setFilteringMode } =
    await import('../js/mode-manager.js');
  const read = () => getFilteringModeDetails(true);
  for (const level of ['basic', 'optimal', 'complete']) {
    const modes = { none: ['all-urls'], basic: [], optimal: [], complete: [] };
    modes[level] = ['example.org', 'other.example.net'];
    await setFilteringModeDetails(modes);
    const before = await read();
    await assert.rejects(setFilteringMode('shop.example.org', 0, before.configRevision),
      {code: 'site_scope_confirmation_required'});
    assert.deepEqual(await read(), before);
    assert.equal(await setFilteringMode('example.org', 0, before.configRevision), 0);
    const after = await read();
    assert.deepEqual(new Set(after.none), new Set(['all-urls', 'example.org']));
    assert.deepEqual(after[level], ['other.example.net']);
    await assert.rejects(setFilteringMode('other.example.net', 0, before.configRevision),
      {code: 'stale_filtering_mode_revision'});
    assert.deepEqual(await read(), after);
  }
});
