/******************************************************************************/
// Important!
// Isolate from global scope
(function uBOL_breakageGuard() {

if ( self.TalonBreakageGuard ) {
    self.TalonBreakageGuard.refresh?.();
    return;
}

const runtime = self.browser?.runtime || self.chrome?.runtime;
const storage = self.browser?.storage?.local || self.chrome?.storage?.local;
const siteKeyResolver = self.TalonSiteKeyResolver;
const SUBSYSTEM_BACKOFFS_KEY = 'autoBackoffSubsystemsV1';
const PROTECTION_CHANGED_EVENT = 'talon-protection-changed';

const RISK_TIERS = Object.freeze({
    low: 1,
    medium: 2,
    high: 3,
});

const BREAKAGE_AUDIT_OVERRIDES_KEY = 'breakageAuditOverridesV1';
const AUDITABLE_SUBSYSTEMS = new Set([
    'adShellStyles',
    'nativeHeuristics',
    'automation',
    'remoteCosmetics',
    'postHideCleanup',
    'youtubeAdSkip',
]);

// Keep explicit protected-host rules aligned with automation/protected-domains.json.
const PROTECTED_HOST_RULES = [
    { pattern: 'accounts.google.com', category: 'auth/account', allowedRiskTier: RISK_TIERS.low },
    { pattern: 'myaccount.google.com', category: 'auth/account', allowedRiskTier: RISK_TIERS.low },
    { pattern: 'account.microsoft.com', category: 'auth/account', allowedRiskTier: RISK_TIERS.low },
    { pattern: 'login.microsoftonline.com', category: 'auth/account', allowedRiskTier: RISK_TIERS.low },
    { pattern: 'appleid.apple.com', category: 'auth/account', allowedRiskTier: RISK_TIERS.low },
    { pattern: 'signin.ebay.com', category: 'auth/account', allowedRiskTier: RISK_TIERS.low },
    { pattern: 'checkout.shopify.com', category: 'checkout/payment', allowedRiskTier: RISK_TIERS.low },
    { pattern: '*.stripe.com', category: 'checkout/payment', allowedRiskTier: RISK_TIERS.low },
    { pattern: '*.paypal.com', category: 'checkout/payment', allowedRiskTier: RISK_TIERS.low },
    { pattern: 'docs.google.com', category: 'docs/productivity', allowedRiskTier: RISK_TIERS.low },
    { pattern: 'drive.google.com', category: 'docs/productivity', allowedRiskTier: RISK_TIERS.low },
    { pattern: '*.office.com', category: 'docs/productivity', allowedRiskTier: RISK_TIERS.low },
    { pattern: '*.notion.so', category: 'docs/productivity', allowedRiskTier: RISK_TIERS.low },
    { pattern: '*.gov', category: 'government/education/health', allowedRiskTier: RISK_TIERS.low },
    { pattern: '*.edu', category: 'government/education/health', allowedRiskTier: RISK_TIERS.low },
    { pattern: '*.ac.uk', category: 'government/education/health', allowedRiskTier: RISK_TIERS.low },
    { pattern: '*.nhs.uk', category: 'government/education/health', allowedRiskTier: RISK_TIERS.low },
];

const CONSENT_SELECTOR_RE = /\b(cookie|consent|gdpr|cmp|onetrust|didomi|quantcast|trustarc|truste|sourcepoint|cookiebot|iubenda|sp_message|cky)\b/i;
const NUISANCE_SELECTOR_RE = /\b(ad|ads|advert|sponsor|promo|overlay|popup|modal|interstitial|banner|newsletter|subscribe|teaser|cookie|consent|gdpr|cmp|paywall)\b/i;
const DANGEROUS_SELECTOR_RE = /\b(html|body|main|article|form)\b|#(?:root|app|__next|__nuxt)\b|\[role\s*=\s*["']?main["']?\]/i;
const GENERIC_CONTAINER_RE = /\b(container|content|wrapper|layout|page|shell|grid|column|col-|main|article|story|post)\b/i;
const GENERIC_TAG_ONLY_RE = /^\s*(?:div|section|aside|main|article|form|span|p|ul|ol|li)(?:\s*[>+~:]|\s*$)/i;
const SHELL_SELECTOR = 'html,body,main,article,form,[role="main"],#root,#app,#__next,#__nuxt,[data-reactroot]';
const PRIMARY_CANDIDATE_SELECTOR = 'main,[role="main"],article,form,#main,#content,.article-body,.entry-content,.post-content';
const CHECKOUT_HINT_SELECTOR = [
    'form[action*="checkout" i]',
    'input[autocomplete="cc-number"]',
    'input[name*="cardnumber" i]',
    'input[name*="card-number" i]',
    'input[name*="cc-number" i]',
    'input[name*="cvc" i]',
    'input[name*="cvv" i]',
    'input[name*="expiry" i]',
    'input[name*="exp-month" i]',
    'input[name*="exp-year" i]',
    '[data-stripe]',
    '[data-braintree]',
    '[data-paypal-checkout]',
].join(',');
const MAX_MUTATION_AUDIT_PER_PAGE = 6;
const MAX_PRIMARY_SCAN_NODES = 512;
const MAX_PRIMARY_TEXT_LENGTH = 4096;
const MAX_PRIMARY_TEXT_NODE_SAMPLE = 2048;

const normalizeHostnameCandidate = value => {
    if ( typeof value !== 'string' ) { return ''; }
    return value.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
};

const normalizeScopedHostPattern = value => {
    if ( typeof value !== 'string' ) { return ''; }
    const trimmed = value.trim().toLowerCase();
    if ( trimmed === '' ) { return ''; }
    if ( trimmed.includes('://') || trimmed.includes('/') ) { return ''; }
    if ( trimmed === '*' || trimmed === 'all-urls' ) { return trimmed; }

    const normalizeBareHostname = candidate => {
        const normalized = normalizeHostnameCandidate(candidate);
        if ( normalized === '' ) { return ''; }
        if ( normalized.includes('*') || normalized === 'all-urls' ) { return ''; }
        return normalized;
    };

    if ( trimmed.startsWith('=') ) {
        const bare = normalizeBareHostname(trimmed.slice(1));
        return bare === '' ? '' : `=${bare}`;
    }
    if ( trimmed.startsWith('*.') ) {
        const bare = normalizeBareHostname(trimmed.slice(2));
        return bare === '' ? '' : `*.${bare}`;
    }
    if ( trimmed.endsWith('.*') ) {
        const bare = normalizeBareHostname(trimmed.slice(0, -2));
        return bare === '' ? '' : `${bare}.*`;
    }
    return normalizeBareHostname(trimmed);
};

const isExactHostPattern = value => normalizeScopedHostPattern(value).startsWith('=');

const patternMatchesHostname = (pattern, hostname) => {
    const p = normalizeScopedHostPattern(pattern);
    const hn = normalizeHostnameCandidate(hostname);
    if ( p === '' || hn === '' ) { return false; }
    if ( p === '*' || p === 'all-urls' ) { return true; }
    if ( p.startsWith('=') ) {
        return hn === p.slice(1);
    }
    if ( p.startsWith('*.') ) {
        const bare = p.slice(2);
        return hn === bare || hn.endsWith(`.${bare}`);
    }
    if ( p.endsWith('.*') ) {
        const bare = p.slice(0, -2);
        return hn === bare || hn.startsWith(`${bare}.`);
    }
    return hn === p || hn.endsWith(`.${p}`);
};

const hostname = (self.location?.hostname || '').toLowerCase();
const registrableDomain = hostname => {
    const resolved = siteKeyResolver?.getRegistrableDomain?.(hostname);
    if ( typeof resolved === 'string' && resolved !== '' ) { return resolved; }
    if ( typeof hostname !== 'string' ) { return ''; }
    return hostname.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
};

const classifyProtection = () => {
    const pathname = (self.location?.pathname || '').toLowerCase();
    for ( const rule of PROTECTED_HOST_RULES ) {
        if ( patternMatchesHostname(rule.pattern, hostname) ) {
            return {
                category: rule.category,
                allowedRiskTier: rule.allowedRiskTier,
                matchedBy: rule.pattern,
            };
        }
    }

    if ( /\/(checkout|cart|billing|payment|pay|wallet)(?:\/|$)/.test(pathname) ) {
        return { category: 'checkout/payment', allowedRiskTier: RISK_TIERS.low, matchedBy: 'path-hint' };
    }
    if ( /\/(login|signin|sign-in|account|auth|password|verify)(?:\/|$)/.test(pathname) ) {
        return { category: 'auth/account', allowedRiskTier: RISK_TIERS.low, matchedBy: 'path-hint' };
    }
    if ( /\/search(?:\/|$|\?)/.test(pathname) ) {
        return { category: 'site-search', allowedRiskTier: RISK_TIERS.medium, matchedBy: 'path-hint' };
    }
    if ( hostname.endsWith('.gov') ||
        hostname.endsWith('.edu') ||
        hostname.endsWith('.ac.uk') ||
        hostname.endsWith('.nhs.uk') ) {
        return { category: 'government/education/health', allowedRiskTier: RISK_TIERS.low, matchedBy: 'tld' };
    }

    if ( document.querySelector('input[type="password"], form[action*="login" i], form[action*="signin" i]') ) {
        return { category: 'auth/account', allowedRiskTier: RISK_TIERS.low, matchedBy: 'dom-auth' };
    }
    if ( document.querySelector(CHECKOUT_HINT_SELECTOR) ) {
        return { category: 'checkout/payment', allowedRiskTier: RISK_TIERS.low, matchedBy: 'dom-checkout' };
    }
    if ( document.querySelector('input[type="search"], form[role="search"]') && pathname.includes('/search') ) {
        return { category: 'site-search', allowedRiskTier: RISK_TIERS.medium, matchedBy: 'dom-search' };
    }
    if ( document.querySelector('article,[property="article:published_time"],meta[property="og:type"][content="article"]') ) {
        return { category: 'news/article', allowedRiskTier: RISK_TIERS.medium, matchedBy: 'dom-article' };
    }

    return { category: '', allowedRiskTier: RISK_TIERS.high, matchedBy: '' };
};

let protection = classifyProtection();
let auditOverrides = { global: {}, hosts: {} };
let subsystemBackoffs = {};
let readyPromise;
let lastRefreshAt = 0;
let resolveClassificationReady;
const classificationReadyPromise = document.readyState === 'loading'
    ? new Promise(resolve => { resolveClassificationReady = resolve; })
    : Promise.resolve();

const readLocalValue = key => {
    if ( storage?.get === undefined ) { return Promise.resolve(undefined); }
    try {
        const maybePromise = storage.get(key);
        if ( maybePromise?.then ) {
            return maybePromise.then(bin => bin?.[key]);
        }
    } catch {
    }
    return new Promise(resolve => {
        try {
            storage.get(key, bin => resolve(bin?.[key]));
        } catch {
            resolve(undefined);
        }
    });
};

const loadOverrides = async () => {
    const stored = await readLocalValue(BREAKAGE_AUDIT_OVERRIDES_KEY);
    auditOverrides = stored instanceof Object ? stored : { global: {}, hosts: {} };
};

const loadSubsystemBackoffs = async () => {
    const stored = await readLocalValue(SUBSYSTEM_BACKOFFS_KEY);
    subsystemBackoffs = stored instanceof Object ? stored : {};
};

const whenReady = () => {
    if ( readyPromise !== undefined ) { return readyPromise; }
    lastRefreshAt = Date.now();
    readyPromise = Promise.all([
        loadOverrides(),
        loadSubsystemBackoffs(),
        classificationReadyPromise,
    ]).catch(() => { });
    return readyPromise;
};

const refresh = () => {
    const currentTime = Date.now();
    if ( readyPromise !== undefined && (currentTime - lastRefreshAt) < 250 ) {
        return readyPromise;
    }
    lastRefreshAt = currentTime;
    reclassifyProtection();
    readyPromise = Promise.all([
        loadOverrides(),
        loadSubsystemBackoffs(),
        classificationReadyPromise,
    ]).catch(() => { });
    return readyPromise;
};

const resolveAuditOverride = subsystemId => {
    if ( AUDITABLE_SUBSYSTEMS.has(subsystemId) === false ) { return undefined; }
    if ( auditOverrides?.hosts instanceof Object ) {
        for ( const [pattern, config] of Object.entries(auditOverrides.hosts) ) {
            if ( patternMatchesHostname(pattern, hostname) === false ) { continue; }
            if ( typeof config?.[subsystemId] === 'boolean' ) {
                return config[subsystemId];
            }
        }
    }
    if ( typeof auditOverrides?.global?.[subsystemId] === 'boolean' ) {
        return auditOverrides.global[subsystemId];
    }
    return undefined;
};

const isSubsystemSuppressed = subsystemId => {
    if ( typeof subsystemId !== 'string' || subsystemId === '' ) { return false; }
    const byHost = subsystemBackoffs instanceof Object
        ? subsystemBackoffs[hostname]
        : undefined;
    const entry = byHost instanceof Object ? byHost[subsystemId] : undefined;
    const expiresAt = Number(entry?.expiresAt) || 0;
    return expiresAt > Date.now();
};

const isVisible = (el, knownRect) => {
    if ( el instanceof Element === false ) { return false; }
    try {
        const style = self.getComputedStyle(el);
        if ( style.display === 'none' ) { return false; }
        if ( style.visibility === 'hidden' ) { return false; }
        if ( Number(style.opacity) === 0 ) { return false; }
        const rect = knownRect || el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    } catch {
    }
    return false;
};

const selectorLooksLikeShell = selector => {
    if ( typeof selector !== 'string' ) { return true; }
    const s = selector.trim();
    if ( s === '' ) { return true; }
    if ( DANGEROUS_SELECTOR_RE.test(s) ) { return true; }
    if ( GENERIC_TAG_ONLY_RE.test(s) ) { return true; }
    if ( /(^|[\s>+~,(])\*/.test(s) ) { return true; }
    if ( GENERIC_CONTAINER_RE.test(s) && NUISANCE_SELECTOR_RE.test(s) === false ) {
        return true;
    }
    return false;
};

const isKnownConsentRootSelector = selector => {
    if ( typeof selector !== 'string' ) { return false; }
    if ( CONSENT_SELECTOR_RE.test(selector) === false ) { return false; }
    return /(#|\.)|(\[id)|(\[class)|(?:dialog|div|section)/i.test(selector);
};

const isSafeMutationSelector = (selector, options = {}) => {
    if ( typeof selector !== 'string' ) { return false; }
    const { allowGlobal = false, requireKnownConsent = false } = options;
    const s = selector.trim();
    if ( s === '' || s.length > 256 ) { return false; }
    if ( /[\u0000-\u001F\u007F{};@]/.test(s) ) { return false; }
    if ( /:(?:visited|target|focus(?:-within|-visible)?|checked|valid|invalid|user-valid|user-invalid)\b/i.test(s) ) {
        return false;
    }
    const combinatorCount = (s.match(/[>+~]|\s+(?=[.#[:*a-z])/gi) || []).length;
    const pseudoCount = (s.match(/:{1,2}[a-z-]+/gi) || []).length;
    const attributeCount = (s.match(/\[/g) || []).length;
    if ( combinatorCount > 8 || pseudoCount > 8 || attributeCount > 12 ) {
        return false;
    }
    try {
        document.documentElement?.matches?.(s);
    } catch {
        return false;
    }
    if ( allowGlobal === false && (s === '*' || s === 'html' || s === 'body') ) {
        return false;
    }
    if ( selectorLooksLikeShell(s) ) { return false; }
    if ( requireKnownConsent && isKnownConsentRootSelector(s) === false ) {
        return false;
    }
    return true;
};

const primarySignalsAreStrong = signals =>
    signals.forms >= 4 ||
    (signals.paragraphs >= 3 && signals.textLength >= 400) ||
    (signals.headings >= 2 && signals.textLength >= 350);

const scanPrimarySignals = (el, { stopWhenPrimary = false } = {}) => {
    const signals = {
        paragraphs: el?.tagName === 'P' ? 1 : 0,
        headings: /^H[1-3]$/.test(el?.tagName || '') ? 1 : 0,
        forms: /^(?:FORM|INPUT|TEXTAREA|SELECT|BUTTON)$/.test(el?.tagName || '') ? 1 : 0,
        textLength: 0,
        overflowed: false,
    };
    if ( el instanceof Element === false ) { return signals; }

    let walker;
    try {
        // Numeric flags keep this helper usable in isolated test/fallback realms
        // where NodeFilter is not exposed, while matching SHOW_ELEMENT | SHOW_TEXT.
        walker = document.createTreeWalker(el, 1 | 4);
    } catch {
        signals.overflowed = true;
        return signals;
    }

    let scanned = 0;
    let node;
    while ( (node = walker.nextNode()) ) {
        scanned += 1;
        if ( scanned > MAX_PRIMARY_SCAN_NODES ) {
            signals.overflowed = true;
            break;
        }

        if ( node.nodeType === 1 ) {
            const tagName = node.tagName || '';
            if ( tagName === 'P' ) {
                signals.paragraphs += 1;
            } else if ( /^H[1-3]$/.test(tagName) ) {
                signals.headings += 1;
            } else if ( /^(?:FORM|INPUT|TEXTAREA|SELECT|BUTTON)$/.test(tagName) ) {
                signals.forms += 1;
            }
        } else if ( node.nodeType === 3 ) {
            const parentTag = node.parentElement?.tagName || '';
            if ( /^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parentTag) ) { continue; }
            const raw = typeof node.nodeValue === 'string' ? node.nodeValue : '';
            if ( raw.length > MAX_PRIMARY_TEXT_NODE_SAMPLE ) {
                // A huge text node is itself a strong signal that this is not a
                // disposable ad shell. Avoid normalizing the entire string.
                signals.textLength = MAX_PRIMARY_TEXT_LENGTH;
                signals.overflowed = true;
            } else if ( raw !== '' && signals.textLength < MAX_PRIMARY_TEXT_LENGTH ) {
                const normalizedLength = raw.trim().replace(/\s+/g, ' ').length;
                signals.textLength = Math.min(
                    MAX_PRIMARY_TEXT_LENGTH,
                    signals.textLength + normalizedLength
                );
            }
        }

        if ( stopWhenPrimary && primarySignalsAreStrong(signals) ) { break; }
        if ( signals.overflowed ) { break; }
    }
    return signals;
};

const textWeight = el => scanPrimarySignals(el).textLength;

const isShellElement = el => {
    if ( el instanceof Element === false ) { return false; }
    try {
        if ( el.matches(SHELL_SELECTOR) ) { return true; }
    } catch {
    }

    const idAndClass = `${el.id || ''} ${el.className || ''}`;
    if ( /\b(root|app|page|layout|shell|content|article|story|main)\b/i.test(idAndClass) ) {
        const rect = el.getBoundingClientRect();
        if ( rect.width >= self.innerWidth * 0.6 && rect.height >= self.innerHeight * 0.4 ) {
            return true;
        }
    }
    return false;
};

const isLikelyPrimaryContent = el => {
    if ( el instanceof Element === false ) { return false; }
    if ( isShellElement(el) ) { return true; }
    // A small player may have only a video and a sponsored label while the
    // controls load. Keep the video and its ancestors available throughout.
    if ( /(^|\.)youtube(?:-nocookie)?\.com$/i.test(self.location?.hostname || '') ) {
        const player = document.getElementById?.('movie_player');
        if ( player ) {
            if ( el === player || el.contains?.(player) ) { return true; }
            if ( player.contains?.(el) ) {
                if ( el.matches('video.html5-main-video') ||
                    el.querySelector?.('video.html5-main-video') ) { return true; }
            }
        }
    }
    try {
        if ( el.matches('main,article,[role="main"],form') ) { return true; }
    } catch {
    }

    const rect = el.getBoundingClientRect();
    if ( rect.width <= 0 || rect.height <= 0 ) { return false; }
    if ( rect.width < self.innerWidth * 0.45 || rect.height < self.innerHeight * 0.25 ) {
        return false;
    }

    const signals = scanPrimarySignals(el, { stopWhenPrimary: true });
    // If the bounded scan cannot classify the entire subtree, fail closed: a
    // very large container is more likely page content than an ad shell.
    return signals.overflowed || primarySignalsAreStrong(signals);
};

const reportBreakageSignal = (signal, details = {}) => {
    if ( runtime?.sendMessage === undefined ) { return; }
    const normalizedDetails = details instanceof Object ? { ...details } : {};
    if ( typeof normalizedDetails.subsystem !== 'string' || normalizedDetails.subsystem === '' ) {
        const source = typeof normalizedDetails.source === 'string'
            ? normalizedDetails.source
            : '';
        if ( source.startsWith('native-heuristics') ) {
            normalizedDetails.subsystem = 'nativeHeuristics';
        } else if ( source.startsWith('automation') ) {
            normalizedDetails.subsystem = 'automation';
        } else if ( source.startsWith('remote-cosmetics') ) {
            normalizedDetails.subsystem = 'remoteCosmetics';
        } else if ( source.startsWith('post-hide-cleanup') ) {
            normalizedDetails.subsystem = 'postHideCleanup';
        } else if ( source.startsWith('ad-shell-styles') ) {
            normalizedDetails.subsystem = 'adShellStyles';
        }
    }
    const signalKey = `${signal}:${details.reason || ''}:${details.selector || ''}`;
    if ( reportBreakageSignal.seen.has(signalKey) ) { return; }
    reportBreakageSignal.seen.add(signalKey);
    try {
        runtime.sendMessage({
            what: 'reportBreakageSignal',
            hostname,
            signal,
            subsystem: normalizedDetails.subsystem || '',
            details: normalizedDetails,
        }).catch(() => {});
    } catch {
    }
};
reportBreakageSignal.seen = new Set();

const canMutateElement = (el, options = {}) => {
    if ( el instanceof Element === false ) {
        return { allowed: false, reason: 'not-element' };
    }
    const riskTier = Number(options.riskTier) || RISK_TIERS.medium;
    if ( riskTier > protection.allowedRiskTier ) {
        return {
            allowed: false,
            reason: 'protected-surface',
            category: protection.category,
        };
    }
    if ( el === document.documentElement || el === document.body ) {
        reportBreakageSignal('page-shell-hidden', {
            category: protection.category,
            reason: 'body-or-html-target',
            source: options.source || '',
        });
        return { allowed: false, reason: 'root-target' };
    }
    if ( isShellElement(el) || isLikelyPrimaryContent(el) ) {
        reportBreakageSignal('page-shell-hidden', {
            category: protection.category,
            reason: 'shell-target',
            source: options.source || '',
        });
        return { allowed: false, reason: 'shell-target' };
    }
    const rect = el.getBoundingClientRect();
    if ( rect.width >= self.innerWidth * 0.8 && rect.height >= self.innerHeight * 0.6 ) {
        reportBreakageSignal('page-shell-hidden', {
            category: protection.category,
            reason: 'large-target',
            source: options.source || '',
        });
        return { allowed: false, reason: 'large-target' };
    }
    // Capture safety evidence before the first permitted mutation, not on
    // every ordinary document which never needs a Talon DOM modification.
    ensureBaseline();
    return { allowed: true, reason: '' };
};

const filterSelectors = (selectors, options = {}) => {
    if ( Array.isArray(selectors) === false ) { return []; }
    const out = [];
    const seen = new Set();
    for ( const selector of selectors ) {
        if ( typeof selector !== 'string' ) { continue; }
        const normalized = selector.trim();
        if ( normalized === '' || seen.has(normalized) ) { continue; }
        if ( isSafeMutationSelector(normalized, options) === false ) { continue; }
        seen.add(normalized);
        out.push(normalized);
    }
    return out;
};

const shouldAllowDirective = directive => {
    if ( directive instanceof Object === false ) { return false; }
    const action = typeof directive.action === 'string' ? directive.action.trim() : '';
    const category = typeof directive.category === 'string' ? directive.category.trim() : '';
    const selectors = filterSelectors(directive.selectors, {
        requireKnownConsent: protection.allowedRiskTier < RISK_TIERS.high && category === 'consent',
    });
    if ( selectors.length === 0 ) { return false; }

    const hosts = Array.isArray(directive.hosts) ? directive.hosts : [];
    const matchingHosts = hosts.filter(h => patternMatchesHostname(h, hostname));
    const hasWildcardHost = hosts.some(h => {
        const normalized = normalizeScopedHostPattern(h);
        return normalized === '*' || normalized === 'all-urls';
    });
    if ( protection.allowedRiskTier < RISK_TIERS.high ) {
        if ( action !== 'hide' ) { return false; }
        if ( matchingHosts.length === 0 ) { return false; }
        if ( matchingHosts.some(host => isExactHostPattern(host) === false) ) {
            return false;
        }
        if ( directive.fallbackAction && directive.fallbackAction !== 'hide' ) { return false; }
        if ( directive.fallbackAction === 'hide' ) {
            const fallback = filterSelectors(directive.fallbackSelectors, {
                requireKnownConsent: category === 'consent',
            });
            if ( fallback.length === 0 ) { return false; }
        }
    } else if ( action === 'remove' && hasWildcardHost ) {
        return false;
    }

    directive.selectors = selectors;
    if ( Array.isArray(directive.fallbackSelectors) ) {
        directive.fallbackSelectors = filterSelectors(directive.fallbackSelectors, {
            requireKnownConsent: protection.allowedRiskTier < RISK_TIERS.high,
        });
    }
    return true;
};

const shouldAllowRemoteCosmeticSelector = (selector, options = {}) => {
    if ( isSafeMutationSelector(selector) === false ) { return false; }
    if ( protection.allowedRiskTier < RISK_TIERS.high && options.hostSpecific !== true ) {
        return false;
    }
    return true;
};

const primarySnapshotFor = el => {
    if ( el instanceof Element === false ) { return null; }
    const rect = el.getBoundingClientRect();
    return {
        visible: isVisible(el, rect),
        height: Math.round(rect.height),
        width: Math.round(rect.width),
        textLength: textWeight(el),
        tag: el.tagName.toLowerCase(),
    };
};

const pickPrimaryElement = () => {
    let candidates = [];
    try {
        candidates = Array.from(document.querySelectorAll(PRIMARY_CANDIDATE_SELECTOR));
    } catch {
        candidates = [];
    }
    for ( const candidate of candidates ) {
        if ( isVisible(candidate) === false ) { continue; }
        if ( isLikelyPrimaryContent(candidate) ) { return candidate; }
    }
    return null;
};

let baselinePrimary = null;
let mutationAuditCount = 0;
let mutationAuditTimer;

const ensureBaseline = () => {
    if (
        baselinePrimary?.element instanceof Element &&
        baselinePrimary.element.isConnected === false
    ) {
        baselinePrimary = null;
    }
    if ( baselinePrimary !== null ) { return; }
    const el = pickPrimaryElement();
    if ( el === null ) { return; }
    baselinePrimary = {
        element: el,
        snapshot: primarySnapshotFor(el),
    };
};

const routeKey = ( ) =>
    `${self.location?.pathname || ''}${self.location?.search || ''}${self.location?.hash || ''}`;
let lastRouteKey = routeKey();
let routeReclassifyTimer;

function reclassifyProtection({ resetBaseline = false } = {}) {
    const nextRouteKey = routeKey();
    const routeChanged = nextRouteKey !== lastRouteKey;
    if ( routeChanged ) { lastRouteKey = nextRouteKey; }
    const previous = protection;
    protection = classifyProtection();
    if ( self.TalonBreakageGuard instanceof Object ) {
        self.TalonBreakageGuard.protection = protection;
    }
    if ( resetBaseline || routeChanged ) {
        baselinePrimary = null;
        mutationAuditCount = 0;
        reportBreakageSignal.seen.clear();
        if ( mutationAuditTimer !== undefined ) {
            self.clearTimeout(mutationAuditTimer);
            mutationAuditTimer = undefined;
        }
    }
    if (
        previous?.category !== protection.category ||
        previous?.allowedRiskTier !== protection.allowedRiskTier ||
        previous?.matchedBy !== protection.matchedBy
    ) {
        const detail = { protection: { ...protection } };
        try {
            if ( typeof self.CustomEvent === 'function' ) {
                self.dispatchEvent?.(new self.CustomEvent(PROTECTION_CHANGED_EVENT, { detail }));
            } else {
                self.dispatchEvent?.({ type: PROTECTION_CHANGED_EVENT, detail });
            }
        } catch {
        }
    }
    return protection;
}

const scheduleRouteReclassification = ( ) => {
    reclassifyProtection({ resetBaseline: true });
    if ( routeReclassifyTimer !== undefined ) {
        self.clearTimeout(routeReclassifyTimer);
    }
    routeReclassifyTimer = self.setTimeout(() => {
        routeReclassifyTimer = undefined;
        reclassifyProtection();
    }, 250);
};

const auditAfterMutation = reason => {
    if ( mutationAuditCount >= MAX_MUTATION_AUDIT_PER_PAGE ) { return; }
    if ( mutationAuditTimer !== undefined ) { return; }
    mutationAuditTimer = self.setTimeout(() => {
        mutationAuditTimer = undefined;
        const html = document.documentElement;
        const body = document.body;
        try {
            if ( html && self.getComputedStyle(html).overflow === 'hidden' ) {
                reportBreakageSignal('scroll-lock-persisted', {
                    category: protection.category,
                    reason,
                    source: 'post-mutation-audit',
                });
            }
        } catch {
        }
        try {
            if ( body ) {
                const style = self.getComputedStyle(body);
                if ( style.overflow === 'hidden' || style.position === 'fixed' ) {
                    reportBreakageSignal('scroll-lock-persisted', {
                        category: protection.category,
                        reason,
                        source: 'post-mutation-audit',
                    });
                }
            }
        } catch {
        }

        const form = document.querySelector('form');
        if ( protection.category === 'auth/account' || protection.category === 'checkout/payment' ) {
            if ( form instanceof Element && isVisible(form) === false ) {
                reportBreakageSignal('required-form-hidden', {
                    category: protection.category,
                    reason,
                    source: 'post-mutation-audit',
                });
            }
        }

        if ( baselinePrimary?.element instanceof Element ) {
            const current = primarySnapshotFor(baselinePrimary.element);
            const before = baselinePrimary.snapshot;
            if ( current && before ) {
                if ( current.visible === false ) {
                    reportBreakageSignal('primary-content-hidden', {
                        category: protection.category,
                        reason,
                        source: 'post-mutation-audit',
                    });
                } else if (
                    before.height > 0 &&
                    before.textLength > 0 &&
                    current.height < before.height * 0.6 &&
                    current.textLength < before.textLength * 0.6
                ) {
                    reportBreakageSignal('primary-content-collapsed', {
                        category: protection.category,
                        reason,
                        source: 'post-mutation-audit',
                        beforeHeight: before.height,
                        afterHeight: current.height,
                        beforeText: before.textLength,
                        afterText: current.textLength,
                    });
                }
            }
        }

        mutationAuditCount += 1;
    }, 180);
};

if ( document.readyState === 'loading' ) {
    document.addEventListener('DOMContentLoaded', () => {
        reclassifyProtection();
        resolveClassificationReady?.();
        resolveClassificationReady = undefined;
    }, { once: true });
}

self.addEventListener?.('popstate', scheduleRouteReclassification);
self.addEventListener?.('hashchange', scheduleRouteReclassification);
self.navigation?.addEventListener?.('navigatesuccess', scheduleRouteReclassification);

self.TalonBreakageGuard = {
    RISK_TIERS,
    PROTECTION_CHANGED_EVENT,
    protection,
    registrableDomain,
    getSiteKey: registrableDomain,
    whenReady,
    refresh,
    shouldRunSubsystem(subsystemId) {
        const override = resolveAuditOverride(subsystemId);
        if ( override === false ) { return false; }
        return isSubsystemSuppressed(subsystemId) === false;
    },
    isProtectedSurface() {
        return protection.allowedRiskTier < RISK_TIERS.high;
    },
    getProtection() {
        return protection;
    },
    isKnownConsentRootSelector,
    isSafeMutationSelector,
    isLikelyPrimaryContent,
    selectorLooksLikeShell,
    canMutateElement,
    filterSelectors,
    shouldAllowDirective,
    shouldAllowRemoteCosmeticSelector,
    isSubsystemSuppressed,
    auditAfterMutation,
    reclassifyProtection,
    reportBreakageSignal,
    hostPatternMatches: patternMatchesHostname,
    isExactHostPattern,
};

})();

void 0;
