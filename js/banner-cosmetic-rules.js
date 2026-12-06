import { fetchJSON } from './fetch.js';

// Only simple class, ID or exact attribute rules naming an ad placement become
// manual targets. Procedural filters, page-wide styling and scriptlets stay
// in the automatic filtering engine.
function isBannerSelector(selector) {
    const name = /^[.#][a-zA-Z_][\w-]*$/.test(selector) ? selector.slice(1) :
        /^\[(?:data-[\w-]+|aria-label)="([\w -]+)"\]$/.exec(selector)?.[1];
    if (!name) return false;
    const words = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().split(/[ _-]+/);
    return words.some(w => /^(ads?|advertisements?|advertising|adunit|adslot|adcontainer|bigbox|leaderboard)$/.test(w)) &&
        !words.some(w => /^(choices|label|report|feedback|disclaimer|button|close|block|blocker|wallpaper)$/.test(w));
}

const indexes = new Map();
async function loadIndex(id) {
    const data = await fetchJSON('/rulesets/scripting/specific/' + id);
    if (!data) throw new Error('Missing bundled cosmetic data');
    const allowed = data.selectors.map(isBannerSelector);
    const lists = data.selectorLists.map(list => {
        const rules = [];
        for (const index of JSON.parse('[' + list + ']')) {
            const position = index < 0 ? ~index : index;
            if (allowed[position]) rules.push([data.selectors[position], index < 0]);
        }
        return rules;
    });
    const hosts = new Map();
    data.hostnames.forEach((host, i) => {
        const rules = lists[data.selectorListRefs[i]];
        if (rules.length) hosts.set(host, rules);
    });
    const patterns = [];
    for (let i = 0; i < data.regexes.length; i += 3) {
        const rules = lists[data.regexes[i + 2]];
        if (rules.length) patterns.push([data.regexes[i], new RegExp(data.regexes[i + 1]), rules]);
    }
    return {hosts, patterns};
}

export async function manualBannerSelectors(hostname, rulesetIds) {
    // Use the same top-frame suffix, wildcard and entity keys as isolatedAPI.
    const keys = new Set(['*']);
    const labels = hostname.split('.');
    for (let i = 0; i < labels.length; i++) {
        keys.add(labels.slice(i).join('.'));
        for (let end = labels.length - 1; end > i; end--) {
            keys.add(labels.slice(i, end).join('.') + '.*');
        }
    }
    const include = new Set(), exclude = new Set();
    const add = rules => {
        for (const [selector, except] of rules) (except ? exclude : include).add(selector);
    };
    await Promise.all(rulesetIds.map(async id => {
        if (!indexes.has(id)) indexes.set(id, loadIndex(id).catch(err => {
            indexes.delete(id);
            throw err;
        }));
        const {hosts, patterns} = await indexes.get(id);
        for (const key of keys) { if (hosts.has(key)) add(hosts.get(key)); }
        for (const [prefix, regex, rules] of patterns) {
            if (hostname.includes(prefix) && regex.test(hostname)) add(rules);
        }
    }));
    for (const selector of exclude) include.delete(selector);
    return [...include].sort();
}
