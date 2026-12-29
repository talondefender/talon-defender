/*******************************************************************************

    uBlock Origin Lite - a comprehensive, MV3-compliant content blocker
    Copyright (C) 2022-present Raymond Hill

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see {http://www.gnu.org/licenses/}.

    Home: https://github.com/gorhill/uBlock
*/

import {
    broadcastMessage,
    hasBroadHostPermissions,
    hostnamesFromMatches,
    isDescendantHostnameOfIter,
    toBroaderHostname,
} from './utils.js';

import {
    browser,
    localRemove, localWrite,
    sessionWrite,
} from './ext.js';

import {
    rulesetConfig,
    saveRulesetConfig,
} from './config.js';

import { adminReadEx } from './admin.js';
import { isListedPublicSuffix } from './site-key.js';
import { filteringModesToDNR } from './ruleset-manager.js';

const FILTERING_MODE_DETAILS_KEY = 'filteringModeDetails';
export const FILTERING_MODE_DNR_DIRTY_KEY = 'filteringModeDnrDirtyV1';

const strictStorageRead = async (areaName, key, { optional = false } = {}) => {
    const area = browser.storage?.[areaName];
    if ( typeof area?.get !== 'function' ) {
        if ( optional ) { return; }
        throw new Error(`${areaName} storage API unavailable`);
    }
    const bin = await area.get(key);
    if ( bin === null || typeof bin !== 'object' || Array.isArray(bin) ) {
        throw new Error(`invalid ${areaName} storage response for ${key}`);
    }
    return bin[key];
};

const writeLocalModeIntent = async data => {
    const area = browser.storage?.local;
    if ( typeof area?.set !== 'function' ) {
        throw new Error('local storage API unavailable');
    }
    await area.set({
        [FILTERING_MODE_DETAILS_KEY]: data,
        [FILTERING_MODE_DNR_DIRTY_KEY]: true,
    });
};

const markFilteringModeDnrDirty = async () => {
    const area = browser.storage?.local;
    if ( typeof area?.set !== 'function' ) {
        throw new Error('local storage API unavailable');
    }
    await area.set({ [FILTERING_MODE_DNR_DIRTY_KEY]: true });
};

const clearFilteringModeDnrDirty = async () => {
    const area = browser.storage?.local;
    if ( typeof area?.remove !== 'function' ) {
        throw new Error('local storage API unavailable');
    }
    await area.remove(FILTERING_MODE_DNR_DIRTY_KEY);
};

/******************************************************************************/

// 0:       no filtering
// 1:    basic filtering
// 2:  optimal filtering
// 3: complete filtering

export const     MODE_NONE = 0;
export const    MODE_BASIC = 1;
export const  MODE_OPTIMAL = 2;
export const MODE_COMPLETE = 3;

export const defaultFilteringModes = {
    none: [],
    basic: [],
    optimal: [ 'all-urls' ],
    complete: [],
};

let filteringModeRevision = 0;
let pendingFilteringModeOperation = Promise.resolve();

const enqueueFilteringModeOperation = operation => {
    const result = pendingFilteringModeOperation.then(operation, operation);
    pendingFilteringModeOperation = result.catch(() => {});
    return result;
};

/******************************************************************************/

const pruneDescendantHostnamesFromSet = (hostname, hnSet) => {
    for ( const hn of hnSet ) {
        if ( hn.endsWith(hostname) === false ) { continue; }
        if ( hn === hostname ) { continue; }
        if ( hn.at(-hostname.length-1) !== '.' ) { continue; }
        hnSet.delete(hn);
    }
};

const pruneHostnameFromSet = (hostname, hnSet) => {
    let hn = hostname;
    for (;;) {
        hnSet.delete(hn);
        hn = toBroaderHostname(hn);
        if ( hn === '*' ) { break; }
    }
};

/******************************************************************************/

const serializeModeDetails = (details, revision = filteringModeRevision) => {
    return {
        configRevision: revision,
        none: Array.from(details.none),
        basic: Array.from(details.basic),
        optimal: Array.from(details.optimal),
        complete: Array.from(details.complete),
    };
};

const modeHostname = hn => {
    if (hn.endsWith('..')) { return ''; }
    const site = hn.replace(/\.$/, '');
    return site === 'all-urls' && hn !== site ? '' : site;
};

const unserializeModeDetails = details => {
    const fallback = defaultFilteringModes;
    const hosts = entries => new Set(Array.from(entries, modeHostname).filter(Boolean));
    return {
        none: hosts(details?.none ?? fallback.none),
        basic: hosts(details?.basic ?? details?.network ?? fallback.basic),
        optimal: hosts(
            details?.optimal ?? details?.extendedSpecific ?? fallback.optimal
        ),
        complete: hosts(
            details?.complete ?? details?.extendedGeneric ?? fallback.complete
        ),
    };
};

const modeRevisionFrom = details => {
    const revision = Number(details?.configRevision);
    return Number.isSafeInteger(revision) && revision >= 0 ? revision : 0;
};

const isStoredModeDetails = details =>
    details instanceof Object && Array.isArray(details) === false;

const validateStoredModeDetailsRecord = (details, areaName) => {
    if ( details === undefined ) { return false; }
    if ( isStoredModeDetails(details) === false ) {
        throw new Error(`invalid ${areaName} filteringModeDetails record`);
    }
    if ( Object.hasOwn(details, 'none') === false ) {
        throw new Error(`invalid ${areaName} filteringModeDetails record`);
    }
    for ( const aliases of [
        [ 'basic', 'network' ],
        [ 'optimal', 'extendedSpecific' ],
        [ 'complete', 'extendedGeneric' ],
    ] ) {
        if ( aliases.some(key => Object.hasOwn(details, key)) ) { continue; }
        throw new Error(`invalid ${areaName} filteringModeDetails record`);
    }
    if (
        Object.hasOwn(details, 'configRevision') &&
        (
            Number.isSafeInteger(details.configRevision) === false ||
            details.configRevision < 0
        )
    ) {
        throw new Error(
            `invalid ${areaName} filteringModeDetails configRevision`
        );
    }
    for ( const key of [
        'none',
        'basic',
        'optimal',
        'complete',
        'network',
        'extendedSpecific',
        'extendedGeneric',
    ] ) {
        if ( Object.hasOwn(details, key) === false ) { continue; }
        const values = details[key];
        if (
            Array.isArray(values) &&
            values.every(hostname => typeof hostname === 'string')
        ) {
            continue;
        }
        throw new Error(`invalid ${areaName} filteringModeDetails ${key}`);
    }
    return true;
};

const sameStoredModeDetails = (before, after) => {
    if ( isStoredModeDetails(before) === false ) { return false; }
    try {
        return JSON.stringify(before) === JSON.stringify(after);
    } catch {
    }
    return false;
};

const cloneModeDetails = details => unserializeModeDetails(
    serializeModeDetails(details)
);

const invalidateFilteringModeCache = () => {
    readFilteringModeDetails.userCache = undefined;
    readFilteringModeDetails.cache = undefined;
};

const modeDetailsKey = details => JSON.stringify({
    none: Array.from(details.none).sort(),
    basic: Array.from(details.basic).sort(),
    optimal: Array.from(details.optimal).sort(),
    complete: Array.from(details.complete).sort(),
});

const modeDetailsEqual = (before, after) =>
    modeDetailsKey(before) === modeDetailsKey(after);

export const applyManagedFilteringModes = (
    userModes,
    adminDefaultFiltering,
    adminNoFiltering,
) => {
    const effectiveModes = cloneModeDetails(userModes);
    if ( adminDefaultFiltering !== undefined ) {
        const modefromName = {
            none: MODE_NONE,
            basic: MODE_BASIC,
            optimal: MODE_OPTIMAL,
            complete: MODE_COMPLETE,
        };
        const adminDefaultFilteringMode = modefromName[adminDefaultFiltering];
        if ( adminDefaultFilteringMode !== undefined ) {
            applyFilteringMode(
                effectiveModes,
                'all-urls',
                adminDefaultFilteringMode
            );
        }
    }
    if ( Array.isArray(adminNoFiltering) && adminNoFiltering.length !== 0 ) {
        if ( adminNoFiltering.includes('-*') ) {
            effectiveModes.none.clear();
        }
        for ( const hn of adminNoFiltering ) {
            if ( typeof hn !== 'string' ) { continue; }
            if ( hn.charAt(0) === '-' ) {
                effectiveModes.none.delete(hn.slice(1));
            } else {
                applyFilteringMode(effectiveModes, hn, MODE_NONE);
                // Managed exclusions must also prune explicit descendant
                // grants when a user parent exclusion already existed. Keep
                // raw user choices intact so removing policy restores them.
                effectiveModes.none.add(hn);
                for ( const set of [ effectiveModes.basic,
                    effectiveModes.optimal, effectiveModes.complete ] ) {
                    set.delete(hn);
                    pruneDescendantHostnamesFromSet(hn, set);
                }
            }
        }
    }
    return effectiveModes;
};

/******************************************************************************/

function lookupFilteringMode(filteringModes, hostname) {
    hostname = modeHostname(hostname);
    const { none, basic, optimal, complete } = filteringModes;
    if ( hostname === 'all-urls' ) {
        if ( filteringModes.none.has('all-urls') ) { return MODE_NONE; }
        if ( filteringModes.basic.has('all-urls') ) { return MODE_BASIC; }
        if ( filteringModes.optimal.has('all-urls') ) { return MODE_OPTIMAL; }
        if ( filteringModes.complete.has('all-urls') ) { return MODE_COMPLETE; }
        return MODE_BASIC;
    }
    if ( none.has(hostname) ) { return MODE_NONE; }
    if ( none.has('all-urls') === false ) {
        if ( isDescendantHostnameOfIter(hostname, none) ) { return MODE_NONE; }
    }
    if ( basic.has(hostname) ) { return MODE_BASIC; }
    if ( basic.has('all-urls') === false ) {
        if ( isDescendantHostnameOfIter(hostname, basic) ) { return MODE_BASIC; }
    }
    if ( optimal.has(hostname) ) { return MODE_OPTIMAL; }
    if ( optimal.has('all-urls') === false ) {
        if ( isDescendantHostnameOfIter(hostname, optimal) ) { return MODE_OPTIMAL; }
    }
    if ( complete.has(hostname) ) { return MODE_COMPLETE; }
    if ( complete.has('all-urls') === false ) {
        if ( isDescendantHostnameOfIter(hostname, complete) ) { return MODE_COMPLETE; }
    }
    return lookupFilteringMode(filteringModes, 'all-urls');
}

/******************************************************************************/

function applyFilteringMode(filteringModes, hostname, afterLevel) {
    const defaultLevel = lookupFilteringMode(filteringModes, 'all-urls');
    if ( hostname === 'all-urls' ) {
        if ( afterLevel === defaultLevel ) { return afterLevel; }
        switch ( afterLevel ) {
        case MODE_NONE:
            filteringModes.none.clear();
            filteringModes.none.add('all-urls');
            break;
        case MODE_BASIC:
            filteringModes.basic.clear();
            filteringModes.basic.add('all-urls');
            break;
        case MODE_OPTIMAL:
            filteringModes.optimal.clear();
            filteringModes.optimal.add('all-urls');
            break;
        case MODE_COMPLETE:
            filteringModes.complete.clear();
            filteringModes.complete.add('all-urls');
            break;
        }
        switch ( defaultLevel ) {
        case MODE_NONE:
            filteringModes.none.delete('all-urls');
            break;
        case MODE_BASIC:
            filteringModes.basic.delete('all-urls');
            break;
        case MODE_OPTIMAL:
            filteringModes.optimal.delete('all-urls');
            break;
        case MODE_COMPLETE:
            filteringModes.complete.delete('all-urls');
            break;
        }
        return lookupFilteringMode(filteringModes, 'all-urls');
    }
    const beforeLevel = lookupFilteringMode(filteringModes, hostname);
    if ( afterLevel === beforeLevel ) { return afterLevel; }
    const { none, basic, optimal, complete } = filteringModes;
    switch ( beforeLevel ) {
    case MODE_NONE:
        pruneHostnameFromSet(hostname, none);
        break;
    case MODE_BASIC:
        pruneHostnameFromSet(hostname, basic);
        break;
    case MODE_OPTIMAL:
        pruneHostnameFromSet(hostname, optimal);
        break;
    case MODE_COMPLETE:
        pruneHostnameFromSet(hostname, complete);
        break;
    }
    if ( afterLevel !== defaultLevel ) {
        switch ( afterLevel ) {
        case MODE_NONE:
            if ( isDescendantHostnameOfIter(hostname, none) === false ) {
                filteringModes.none.add(hostname);
                pruneDescendantHostnamesFromSet(hostname, none);
            }
            break;
        case MODE_BASIC:
            if ( isDescendantHostnameOfIter(hostname, basic) === false ) {
                filteringModes.basic.add(hostname);
                pruneDescendantHostnamesFromSet(hostname, basic);
            }
            break;
        case MODE_OPTIMAL:
            if ( isDescendantHostnameOfIter(hostname, optimal) === false ) {
                filteringModes.optimal.add(hostname);
                pruneDescendantHostnamesFromSet(hostname, optimal);
            }
            break;
        case MODE_COMPLETE:
            if ( isDescendantHostnameOfIter(hostname, complete) === false ) {
                filteringModes.complete.add(hostname);
                pruneDescendantHostnamesFromSet(hostname, complete);
            }
            break;
        }
    }
    return lookupFilteringMode(filteringModes, hostname);
}

/******************************************************************************/

export function reconcileGranularPermissionModes({
    filteringModes,
    beforeAllowedHostnames,
    afterAllowedHostnames,
    fallbackMode,
}) {
    if ( afterAllowedHostnames.has('all-urls') ) { return false; }
    const { none, basic, optimal, complete } = filteringModes;
    let modified = false;
    for ( const hn of new Set([ ...optimal, ...complete ]) ) {
        if ( afterAllowedHostnames.has(hn) ) { continue; }
        if ( isDescendantHostnameOfIter(hn, afterAllowedHostnames) ) { continue; }
        applyFilteringMode(filteringModes, hn, fallbackMode);
        modified = true;
    }
    for ( const hn of afterAllowedHostnames ) {
        if ( beforeAllowedHostnames.has(hn) ) { continue; }
        if ( optimal.has(hn) || complete.has(hn) ) { continue; }
        if ( basic.has(hn) || none.has(hn) ) { continue; }
        applyFilteringMode(filteringModes, hn, MODE_OPTIMAL);
        modified = true;
    }
    return modified;
}

/******************************************************************************/

export const applyEffectiveModeDeltaToUser = (
    userModes,
    beforeEffectiveModes,
    afterEffectiveModes,
) => {
    // A bulk edit describes explicit entries. During global pause every site
    // is effectively off, including exceptions that must be restored later.
    // Apply only changed entries so unchanged managed settings stay separate.
    const keys = [ 'none', 'basic', 'optimal', 'complete' ];
    for ( const key of keys ) {
        const before = beforeEffectiveModes[key];
        const after = afterEffectiveModes[key];
        for ( const hostname of before ) {
            if ( !after.has(hostname) ) { userModes[key].delete(hostname); }
        }
        for ( const hostname of after ) {
            if ( before.has(hostname) ) { continue; }
            for ( const other of keys ) {
                if ( other !== key ) { userModes[other].delete(hostname); }
            }
            userModes[key].add(hostname);
        }
    }
};

/******************************************************************************/

export async function readFilteringModeDetails(bypassCache = false) {
    if ( bypassCache === false && readFilteringModeDetails.cache ) {
        return readFilteringModeDetails.cache;
    }
    let [
        localModes,
        sessionModes,
        dnrDirtyValue,
        adminDefaultFiltering,
        adminNoFiltering,
    ] = await Promise.all([
        strictStorageRead('local', FILTERING_MODE_DETAILS_KEY),
        strictStorageRead('session', FILTERING_MODE_DETAILS_KEY, { optional: true }),
        strictStorageRead('local', FILTERING_MODE_DNR_DIRTY_KEY),
        adminReadEx('defaultFiltering'),
        adminReadEx('noFiltering'),
    ]);
    const hasLocal = validateStoredModeDetailsRecord(localModes, 'local');
    const hasSession = validateStoredModeDetailsRecord(sessionModes, 'session');
    const dnrDirty = dnrDirtyValue !== undefined && dnrDirtyValue !== false;
    if ( dnrDirty && hasLocal === false && hasSession === false ) {
        throw new Error('filtering mode DNR intent has no desired mode record');
    }
    let storedUserModes;
    if ( hasLocal && hasSession ) {
        storedUserModes = modeRevisionFrom(sessionModes) > modeRevisionFrom(localModes)
            ? sessionModes
            : localModes;
    } else if ( hasLocal ) {
        storedUserModes = localModes;
    } else if ( hasSession ) {
        storedUserModes = sessionModes;
    } else {
        storedUserModes = structuredClone(defaultFilteringModes);
    }
    const sessionReconciliationRequired = hasSession === false;
    filteringModeRevision = modeRevisionFrom(storedUserModes);
    const userModes = unserializeModeDetails(storedUserModes);
    const durableUserData = serializeModeDetails(userModes);
    if ( sessionReconciliationRequired && dnrDirty === false ) {
        // chrome.storage.session and session DNR rules are both cleared when
        // the browser exits. Atomically persist the desired record and retry
        // marker before rebuilding the paired allow-all session rule. This is
        // also safe on a pristine profile: interruption can never leave a
        // dirty marker without the desired mode data needed for recovery.
        await writeLocalModeIntent(durableUserData);
        localModes = durableUserData;
    }
    if ( sameStoredModeDetails(localModes, durableUserData) === false ) {
        await localWrite(FILTERING_MODE_DETAILS_KEY, durableUserData);
    }
    if ( sameStoredModeDetails(sessionModes, durableUserData) === false ) {
        await sessionWrite(FILTERING_MODE_DETAILS_KEY, durableUserData);
    }
    const effectiveModes = applyManagedFilteringModes(
        userModes,
        adminDefaultFiltering,
        adminNoFiltering
    );
    if ( dnrDirty || sessionReconciliationRequired ) {
        invalidateFilteringModeCache();
        await filteringModesToDNR(effectiveModes);
        await clearFilteringModeDnrDirty();
    }
    readFilteringModeDetails.userCache = userModes;
    readFilteringModeDetails.cache = effectiveModes;
    return effectiveModes;
}

/******************************************************************************/

export function reconcileFilteringModeDetails() {
    return enqueueFilteringModeOperation(async () => {
        const details = await readFilteringModeDetails(true);
        const userDetails = cloneModeDetails(
            readFilteringModeDetails.userCache ||
            unserializeModeDetails(defaultFilteringModes)
        );
        await markFilteringModeDnrDirty();
        try {
            await filteringModesToDNR(details);
            await clearFilteringModeDnrDirty();
        } catch (reason) {
            invalidateFilteringModeCache();
            throw reason;
        }
        readFilteringModeDetails.userCache = userDetails;
        readFilteringModeDetails.cache = details;
        const [ defaultFilteringMode, hasOmnipotence ] = await Promise.all([
            getDefaultFilteringMode(),
            hasBroadHostPermissions(),
        ]);
        broadcastMessage({
            defaultFilteringMode,
            hasOmnipotence,
            filteringModeDetails: details,
        });
        return details;
    });
}

/**/

async function writeFilteringModeDetailsNow(userDetails) {
    const [ adminDefaultFiltering, adminNoFiltering ] = await Promise.all([
        adminReadEx('defaultFiltering'),
        adminReadEx('noFiltering'),
    ]);
    const effectiveDetails = applyManagedFilteringModes(
        userDetails,
        adminDefaultFiltering,
        adminNoFiltering
    );
    const nextRevision = filteringModeRevision < Number.MAX_SAFE_INTEGER
        ? filteringModeRevision + 1
        : 1;
    const data = serializeModeDetails(userDetails, nextRevision);
    await writeLocalModeIntent(data);
    filteringModeRevision = nextRevision;
    invalidateFilteringModeCache();
    await sessionWrite(FILTERING_MODE_DETAILS_KEY, data);
    try {
        await filteringModesToDNR(effectiveDetails);
        await clearFilteringModeDnrDirty();
    } catch (reason) {
        invalidateFilteringModeCache();
        throw reason;
    }
    readFilteringModeDetails.userCache = cloneModeDetails(userDetails);
    readFilteringModeDetails.cache = effectiveDetails;
    const results = await Promise.all([
        getDefaultFilteringMode(),
        hasBroadHostPermissions(),
    ]);
    broadcastMessage({
        defaultFilteringMode: results[0],
        hasOmnipotence: results[1],
        filteringModeDetails: effectiveDetails,
    });
    return effectiveDetails;
}

function writeFilteringModeDetails(afterDetails) {
    return setFilteringModeDetails(afterDetails);
}

/******************************************************************************/

export async function getFilteringModeDetails(serializable = false) {
    const actualDetails = await readFilteringModeDetails();
    const out = {
        none: new Set(actualDetails.none),
        basic: new Set(actualDetails.basic),
        optimal: new Set(actualDetails.optimal),
        complete: new Set(actualDetails.complete),
    };
    return serializable ? serializeModeDetails(out) : out;
}

// A legacy exclusion can still be removed or restored after a global pause.
// A new site choice must never cover an entire public suffix.
function rejectPublicSuffix() {
    const error = new Error('A site hostname is required');
    error.code = 'invalid_site_suffix';
    throw error;
}

export function setFilteringModeDetails(details, expectedRevision) {
    const desiredEffectiveModes = cloneModeDetails(details);
    if (
        expectedRevision !== undefined &&
        (Number.isSafeInteger(expectedRevision) === false || expectedRevision < 0)
    ) {
        const error = new TypeError('expectedRevision must be a non-negative safe integer');
        error.code = 'invalid_filtering_mode_revision';
        return Promise.reject(error);
    }
    return enqueueFilteringModeOperation(async () => {
        const beforeEffectiveModes = await readFilteringModeDetails();
        if (
            expectedRevision !== undefined &&
            expectedRevision !== filteringModeRevision
        ) {
            const error = new Error('filtering mode details changed before mutation');
            error.code = 'stale_filtering_mode_revision';
            error.currentDetails = serializeModeDetails(beforeEffectiveModes);
            throw error;
        }
        if ( modeDetailsEqual(beforeEffectiveModes, desiredEffectiveModes) ) {
            return beforeEffectiveModes;
        }
        const additions = [...desiredEffectiveModes.none].filter(hn =>
            hn !== 'all-urls' && !beforeEffectiveModes.none.has(hn) && isListedPublicSuffix(hn));
        if ( additions.length ) {
            if ( !beforeEffectiveModes.none.has('all-urls') ) rejectPublicSuffix();
            const saved = await strictStorageRead('local', 'globalPauseFilteringModesSnapshot');
            const previous = saved?.modes?.none ?? saved?.none;
            const legacy = new Set(Array.isArray(previous)
                ? previous.filter(hn => typeof hn === 'string').map(modeHostname) : []);
            if ( additions.some(hn => !legacy.has(hn)) ) {
                rejectPublicSuffix();
            }
        }
        const beforeUserModes = readFilteringModeDetails.userCache ||
            unserializeModeDetails(defaultFilteringModes);
        const afterUserModes = cloneModeDetails(beforeUserModes);
        applyEffectiveModeDeltaToUser(
            afterUserModes,
            beforeEffectiveModes,
            desiredEffectiveModes
        );
        if ( modeDetailsEqual(beforeUserModes, afterUserModes) ) {
            return beforeEffectiveModes;
        }
        return writeFilteringModeDetailsNow(afterUserModes);
    });
}

/******************************************************************************/

export async function getFilteringMode(hostname) {
    const filteringModes = await getFilteringModeDetails();
    return lookupFilteringMode(filteringModes, hostname);
}

export function setFilteringMode(hostname, afterLevel, expectedRevision) {
    hostname = modeHostname(hostname);
    return enqueueFilteringModeOperation(async () => {
        const beforeEffectiveModes = await readFilteringModeDetails();
        if ( expectedRevision !== undefined && expectedRevision !== filteringModeRevision ) {
            const error = new Error('filtering mode changed during site selection');
            error.code = 'stale_filtering_mode_revision';
            throw error;
        }
        const beforeLevel = lookupFilteringMode(beforeEffectiveModes, hostname);
        if ( beforeLevel === afterLevel ) { return beforeLevel; }
        if ( !hostname || (afterLevel === MODE_NONE && hostname !== 'all-urls' && isListedPublicSuffix(hostname)) ) {
            rejectPublicSuffix();
        }
        const beforeUserModes = readFilteringModeDetails.userCache ||
            unserializeModeDetails(defaultFilteringModes);
        const afterUserModes = cloneModeDetails(beforeUserModes);
        const pausedSiteChoice = expectedRevision !== undefined &&
            hostname !== 'all-urls' && beforeUserModes.none.has('all-urls');
        if ( pausedSiteChoice && afterLevel !== MODE_NONE && beforeLevel === MODE_NONE ) {
            // Resume merges explicit changes by hostname. Keep both choices
            // when a parent and a child are enabled during the same pause.
            // Otherwise a saved child exception can silently reappear.
            const target = afterLevel === MODE_BASIC ? afterUserModes.basic :
                afterLevel === MODE_OPTIMAL ? afterUserModes.optimal :
                afterLevel === MODE_COMPLETE ? afterUserModes.complete : undefined;
            if ( !target ) { return beforeLevel; }
            for ( const hosts of Object.values(afterUserModes) ) hosts.delete(hostname);
            target.add(hostname);
        } else if ( pausedSiteChoice && afterLevel === MODE_NONE ) {
            // A popup choice during global pause must survive the resume
            // merge, even though the requested level equals the default.
            // Only an explicitly selected parent can remove its protection.
            for ( const enabled of [afterUserModes.basic, afterUserModes.optimal, afterUserModes.complete] ) {
                if ( isDescendantHostnameOfIter(hostname, enabled) ) {
                    const error = new Error('Confirm the protected parent domain first');
                    error.code = 'site_scope_confirmation_required';
                    throw error;
                }
                enabled.delete(hostname);
                pruneDescendantHostnamesFromSet(hostname, enabled);
            }
            afterUserModes.none.add(hostname);
        } else {
            applyFilteringMode(afterUserModes, hostname, afterLevel);
        }
        if ( modeDetailsEqual(beforeUserModes, afterUserModes) ) {
            return beforeLevel;
        }
        const afterEffectiveModes = await writeFilteringModeDetailsNow(
            afterUserModes
        );
        return lookupFilteringMode(afterEffectiveModes, hostname);
    });
}

/******************************************************************************/

export function getDefaultFilteringMode() {
    return getFilteringMode('all-urls');
}

export function setDefaultFilteringMode(afterLevel) {
    return setFilteringMode('all-urls', afterLevel);
}

/******************************************************************************/

export async function persistHostPermissions(iter) {
    if ( iter === undefined ) {
        const permissions = await browser.permissions.getAll();
        iter = hostnamesFromMatches(permissions.origins || []);
    }
    const hostnames = Array.from(iter || []);
    return hostnames.length !== 0
        ? localWrite('permissions.hostnames', hostnames)
        : localRemove('permissions.hostnames');
}

/******************************************************************************/

export async function syncWithBrowserPermissions() {
    const [
        beforePermissions,
        afterPermissions,
        beforeMode,
    ] = await Promise.all([
        strictStorageRead('local', 'permissions.hostnames'),
        browser.permissions.getAll(),
        getDefaultFilteringMode(),
    ]);
    const beforeAllowedHostnames = new Set(
        Array.isArray(beforePermissions) ? beforePermissions : []
    );
    const afterAllowedHostnames = new Set(
        hostnamesFromMatches(afterPermissions.origins || [])
    );
    const hasBroadHostPermissions = afterAllowedHostnames.has('all-urls');
    const broadHostPermissionsToggled =
        hasBroadHostPermissions !== rulesetConfig.hasBroadHostPermissions;
    let modified = false;
    if ( beforeMode > MODE_BASIC && hasBroadHostPermissions === false ) {
        await setDefaultFilteringMode(MODE_BASIC);
        modified = true;
    } else if ( beforeMode === MODE_BASIC && hasBroadHostPermissions && broadHostPermissionsToggled ) {
        await setDefaultFilteringMode(MODE_OPTIMAL);
        modified = true;
    }
    if ( broadHostPermissionsToggled ) {
        rulesetConfig.hasBroadHostPermissions = hasBroadHostPermissions;
        await saveRulesetConfig();
    }
    const afterMode = await getDefaultFilteringMode();
    let granularModified = false;
    if ( afterMode <= MODE_BASIC ) {
        const filteringModes = await getFilteringModeDetails();
        granularModified = reconcileGranularPermissionModes({
            filteringModes,
            beforeAllowedHostnames,
            afterAllowedHostnames,
            fallbackMode: afterMode,
        });
        if ( granularModified ) {
            await writeFilteringModeDetails(filteringModes);
        }
    }
    await persistHostPermissions(afterAllowedHostnames);
    return modified || granularModified;
}

/******************************************************************************/
