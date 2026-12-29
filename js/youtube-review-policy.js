import { CHROME_REVIEW_URL, EDGE_REVIEW_URL } from '../shared/links.js';
import { consumeDailyReview, isCurrentWatchPage, localDay } from './youtube-daily-skip.js';

// Retain existing keys across upgrades. An old impression with no deadline
// could be an explicit opt-out, so it must stay final.
const KEY = 'youtubeReviewV1';
const GRANT = 'youtubeReviewDocument';
const BANNERS = 'bannerManualHideOfferV1';
const CLAIM_MS = 10000;
const DAY = 86400000;

function progress(previous, today) {
    const first = previous?.firstDay ?? today;
    const count = Math.min(5, (previous?.count ?? 0) + 1);
    return { count, firstDay: first === today ? first : 0 };
}

const qualified = state => state?.count >= 5 && state.firstDay === 0;

// This queue also owns the existing every-third-hide activation counter.
// Review failures must never delay the hide or replace an activation offer.
export function createYoutubeReviewHandler({ storage, policy, openTab, now = Date.now }) {
    let writes = Promise.resolve();
    const update = async (action, sender, token, surface) => {
        if (sender?.tab?.incognito || !sender?.documentId ||
            (sender.frameId !== 0 && !(surface === 'popup' && sender.frameId === undefined))) return {};
        const youtube = surface === 'youtube';
        // Navigation may already have changed the watch URL when cleanup
        // arrives. Only the original document and token may release the card.
        if (youtube && action !== 'release' && action !== 'interrupted' && !isCurrentWatchPage(sender)) return {};
        const request = youtube ? action === 'skip' || action === 'daily'
            : surface === 'banner' ? action === 'hide' : surface === 'popup' && action === 'open';
        const time = now();
        if (request && surface === 'banner') {
            const before = (await storage.local.get(BANNERS))[BANNERS];
            const hides = (Number.isInteger(before?.hides) ? Math.max(0, before.hides) : 0) + 1;
            const next = progress(before, localDay(time));
            const offer = hides >= 3;
            await storage.local.set({ [BANNERS]: { hides: offer ? 0 : hides, ...next } });
            if (offer || !qualified(next)) return { offer };
        }
        const saved = await storage.local.get([KEY, 'popupReviewResponded']);
        const state = saved[KEY];
        const responded = saved.popupReviewResponded === true;
        const grant = (await storage.session.get(GRANT))[GRANT];
        if (!request) {
            if (!token || grant?.token !== token || grant.document !== sender.documentId ||
                grant.surface !== surface) return {};
            const displayed = state?.attempt === grant.attempt && Number.isFinite(state.after);
            if (responded || action === 'release') {
                await storage.session.remove(GRANT);
                return {};
            }
            if (action === 'shown') {
                if (displayed) return { shown: true };
                if (grant.until <= time || (state?.attempt ?? 0) + 1 !== grant.attempt) return {};
                // Default to a cooldown even if the browser exits without
                // delivering a final message. A genuine interruption can retry.
                await storage.local.set({ [KEY]: { attempt: grant.attempt, after: time + 30 * DAY } });
                return { shown: true };
            }
            if (!displayed || !['close', 'later', 'ignored', 'interrupted', 'rate', 'store'].includes(action)) return {};
            const next = { attempt: grant.attempt };
            if (action === 'later') next.after = time + 14 * DAY;
            if (action === 'ignored') next.after = time + 30 * DAY;
            if (action === 'interrupted') {
                // A quick popup check or interrupted video must not waive the
                // original multi-day threshold or consume an invitation.
                if (grant.previous) await storage.local.set({ [KEY]: grant.previous });
                else await storage.local.remove(KEY);
                await storage.session.remove(GRANT);
                return {};
            }
            const rated = action === 'rate' || action === 'store';
            await storage.local.set({ [KEY]: next, ...(rated ? { popupReviewResponded: true } : {}) });
            await storage.session.remove(GRANT);
            if (action === 'store') {
                if (youtube) {
                    const access = await policy(sender);
                    if (!access.ready || !access.enabled ||
                        (access.expired !== false && !access.dailyEligible)) return {};
                }
                await openTab(/\bEdg\//.test(navigator.userAgent) ? EDGE_REVIEW_URL : CHROME_REVIEW_URL);
            }
            return {};
        }
        if (responded || (state?.attempt && (!Number.isFinite(state.after) || state.after > time)) ||
            (surface !== 'popup' && sender.tab?.active !== true) || grant?.until > time) return {};
        if (youtube) {
            const access = await policy(sender);
            const daily = action === 'daily';
            if (!access.ready || !access.enabled || access.expired !== daily) return {};
            if (daily) {
                if (!access.dailyEligible || !await consumeDailyReview(storage, sender, time)) return {};
            } else if (!state?.attempt) {
                const next = progress(state, localDay(time));
                if (!qualified(next)) {
                    if (next.count !== state?.count || next.firstDay !== state?.firstDay) {
                        await storage.local.set({ [KEY]: next });
                    }
                    return {};
                }
            }
        }
        // Only the requesting extension document can confirm a visible card.
        const claim = { document: sender.documentId, surface, previous: state, attempt: (state?.attempt ?? 0) + 1,
            token: crypto.randomUUID(), until: time + CLAIM_MS };
        await storage.session.set({ [GRANT]: claim });
        return { attempt: claim.attempt, token: claim.token };
    };
    return (action, sender, token, surface = 'youtube') => {
        writes = writes.then(() => update(action, sender, token, surface)).catch(() => ({}));
        return writes;
    };
}
