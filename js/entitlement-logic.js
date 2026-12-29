/******************************************************************************/
// Pure helpers for entitlement and reminder state transitions.
// Keep this file side-effect free so Node tests can import it directly.

export const DEFAULT_TRIAL_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;
export const TRIAL_REMINDER_INITIAL_DELAY_MS = 2 * 60 * 1000;
export const TRIAL_REMINDER_FOLLOW_UP_MS = 7 * 24 * 60 * 60 * 1000;
export const TRIAL_REMINDER_INTERVAL_MS = 30 * 24 * 60 * 60 * 1000;
export const ACTIVATION_TOKEN_MAX_LENGTH = 2048;
export const ACTIVATION_TOKEN_DEVICE_LABEL_MAX_LENGTH = 128;

const HARD_DENY_ERROR_CODES = Object.freeze([
    'INVALID_KEY',
    'EXPIRED',
    'REVOKED',
    'MAX_DEVICES',
    'TRIAL_ENDED',
]);

const toNum = v => {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
};

const normalizePositiveMs = value => {
    const asNum = toNum(value);
    if (asNum !== undefined) { return Math.max(0, asNum); }
    if (typeof value === 'string') {
        const parsed = Date.parse(value);
        if (Number.isFinite(parsed)) { return Math.max(0, parsed); }
    }
    return 0;
};

export const normalizeActivationToken = value => {
    if (typeof value !== 'string') { return ''; }
    const token = value.trim();
    if (token === '' || token.length > ACTIVATION_TOKEN_MAX_LENGTH) { return ''; }
    return token;
};

const normalizeActivationTokenDeviceLabel = value => {
    if (typeof value !== 'string') { return ''; }
    return value.trim().slice(0, ACTIVATION_TOKEN_DEVICE_LABEL_MAX_LENGTH);
};

export const sanitizeEntitlementSyncState = (
    input = {},
    { now = Date.now() } = {}
) => {
    const source = input instanceof Object ? input : {};
    const out = {};

    const trialStartMs = normalizePositiveMs(source.trialStartMs);
    if (trialStartMs > 0) {
        out.trialStartMs = trialStartMs;
    }
    const trialEndMs = normalizePositiveMs(source.trialEndMs);
    if (trialEndMs > 0) {
        out.trialEndMs = trialEndMs;
    }

    const activationToken = normalizeActivationToken(source.activationToken);
    const activationTokenExpiresAtMs = normalizePositiveMs(
        source.activationTokenExpiresAtMs ?? source.activationTokenExpiresAt
    );
    let activationTokenClearedAtMs = normalizePositiveMs(source.activationTokenClearedAtMs);
    const recordedActivationTokenUpdatedMs = normalizePositiveMs(source.activationTokenUpdatedMs);
    const activationTokenUpdatedMs = recordedActivationTokenUpdatedMs > 0
        ? recordedActivationTokenUpdatedMs
        : (activationTokenClearedAtMs === 0 && activationToken !== '' ? 1 : 0);
    if (
        activationToken !== '' &&
        activationTokenExpiresAtMs > 0 &&
        activationTokenExpiresAtMs <= now
    ) {
        // Expiry is also a deletion event. Keep a versioned tombstone so an
        // older, longer-lived token from another sync replica cannot revive.
        activationTokenClearedAtMs = Math.max(
            activationTokenClearedAtMs,
            activationTokenUpdatedMs,
            activationTokenExpiresAtMs
        );
    }
    if ( activationTokenClearedAtMs > 0 ) {
        out.activationTokenClearedAtMs = activationTokenClearedAtMs;
    }
    if (
        activationToken !== '' &&
        activationTokenExpiresAtMs > now &&
        activationTokenUpdatedMs > activationTokenClearedAtMs
    ) {
        out.activationToken = activationToken;
        out.activationTokenExpiresAtMs = activationTokenExpiresAtMs;
        if (activationTokenUpdatedMs > 0) {
            out.activationTokenUpdatedMs = activationTokenUpdatedMs;
        }
        const deviceId = typeof source.deviceId === 'string'
            ? source.deviceId.trim().slice(0, 128)
            : '';
        if (deviceId !== '') {
            out.deviceId = deviceId;
        }
        const deviceLabel = normalizeActivationTokenDeviceLabel(source.deviceLabel);
        if (deviceLabel !== '') {
            out.deviceLabel = deviceLabel;
        }
    }

    return out;
};

export const buildActivationTokenSyncPatch = (
    input = {},
    {
        now = Date.now(),
        updatedMs = now,
    } = {}
) =>
    sanitizeEntitlementSyncState({
        activationToken: input.activationToken,
        activationTokenExpiresAtMs:
            input.activationTokenExpiresAtMs ??
            input.activationTokenExpiresAt ??
            input.expiresAtMs ??
            input.expiresAt,
        activationTokenUpdatedMs: updatedMs,
        deviceId: input.deviceId,
        deviceLabel: input.deviceLabel,
    }, { now });

export const normalizeErrorCode = value => {
    if ( typeof value !== 'string' ) { return ''; }
    return value.trim().toUpperCase();
};

export const isHardDenyErrorCode = value => {
    const code = normalizeErrorCode(value);
    return HARD_DENY_ERROR_CODES.includes(code);
};

// Follow the state selected by computeEntitlementState. Grace extends
// existing paid access only. It never creates access by itself.
export const accessEndMs = status => {
    if ( status?.status === 'trial' ) { return normalizePositiveMs(status.trialEndMs) || 0; }
    if ( status?.status !== 'paid' ) { return 0; }
    const paid = normalizePositiveMs(status.entitledUntilMs);
    return paid ? Math.max(paid, normalizePositiveMs(status.graceUntilMs) || 0) : 0;
};

export const shouldEnablePaywallForStatus = status => {
    return status?.status === 'expired';
};

export const shouldForceCommunitySyncAfterEntitlementRefresh = ({
    status,
    wasPaywalled = false,
    wasStatusExpired = false,
} = {}) => {
    if ( shouldEnablePaywallForStatus(status) ) { return false; }
    return wasPaywalled === true || wasStatusExpired === true;
};

export async function runDurableEntitlementEffects({
    markDirty,
    applyEffects,
    clearDirty,
    scheduleRetry = () => {},
    clearRetry = () => {},
} = {}) {
    if ( typeof markDirty !== 'function' ) {
        throw new TypeError('markDirty must be a function');
    }
    if ( typeof applyEffects !== 'function' ) {
        throw new TypeError('applyEffects must be a function');
    }
    if ( typeof clearDirty !== 'function' ) {
        throw new TypeError('clearDirty must be a function');
    }
    let result;
    try {
        await markDirty();
        result = await applyEffects();
        await clearDirty();
    } catch (reason) {
        try { await scheduleRetry(reason); } catch { }
        throw reason;
    }
    try { await clearRetry(); } catch { }
    return result;
}

// Only a confirmed initial opening opts into the one-week follow-up.
// Older profiles have a timestamp but no phase, so use the longer interval.
const trialReminderDue = ({
    lastShownMs = 0,
    followUpPending = false,
    intervalMs = followUpPending === true ? TRIAL_REMINDER_FOLLOW_UP_MS : TRIAL_REMINDER_INTERVAL_MS,
}) => {
    const shown = Number(lastShownMs);
    return Number.isFinite(shown) && shown > 0 ? shown + intervalMs : 0;
};

export const isTrialReminderOnCooldown = ({ now = Date.now(), ...timing } = {}) =>
    now < trialReminderDue(timing);

export const getTrialReminderWhen = ({
    status,
    now = Date.now(),
    initialDelayMs = TRIAL_REMINDER_INITIAL_DELAY_MS,
    ...timing
} = {}) => {
    if ( status?.status !== 'expired' ) { return null; }
    const when = trialReminderDue(timing);
    return Number.isFinite(when) && when > now ? when : now + initialDelayMs;
};

export const shouldRecordTrialReminderShown = openSucceeded => openSucceeded === true;

export const normalizeAndValidateLicenseKey = (
    value,
    { maxLength = 512 } = {}
) => {
    const key = typeof value === 'string' ? value.trim() : '';
    if ( key === '' || key.length > maxLength ) {
        return { ok: false, key: '', error: 'invalid_license_key' };
    }
    return { ok: true, key, error: '' };
};

export const computeEntitlementState = (
    stored = {},
    {
        now = Date.now(),
        trialPeriodMs = DEFAULT_TRIAL_PERIOD_MS,
    } = {}
) => {
    const trialStartMs = toNum(stored.trialStartMs) || 0;
    const trialEndOverrideMs = toNum(stored.trialEndMs) || 0;
    const trialEndMs = trialEndOverrideMs > 0
        ? trialEndOverrideMs
        : (trialStartMs ? (trialStartMs + trialPeriodMs) : 0);

    const entitledUntilMs = toNum(stored.entitledUntilMs) || 0;
    const lastVerifiedMs = toNum(stored.lastVerifiedMs) || 0;
    const graceUntilMs = toNum(stored.graceUntilMs) || 0;

    const deviceId = typeof stored.deviceId === 'string' ? stored.deviceId : '';
    const deviceGroupId = typeof stored.deviceGroupId === 'string' ? stored.deviceGroupId : '';
    const licenseKey = typeof stored.licenseKey === 'string' ? stored.licenseKey.trim() : '';
    const lastErrorCode = normalizeErrorCode(stored.lastErrorCode);
    const lastErrorMessage = typeof stored.lastErrorMessage === 'string' ? stored.lastErrorMessage : '';
    const lastErrorAction = typeof stored.lastErrorAction === 'string' ? stored.lastErrorAction : '';

    const hardDeny = isHardDenyErrorCode(lastErrorCode);
    const paidActive = hardDeny === false && (
        entitledUntilMs > now ||
        (entitledUntilMs > 0 && graceUntilMs > now)
    );
    const trialActive = trialEndMs > now;

    let status = 'expired';
    if ( paidActive ) {
        status = 'paid';
    } else if ( trialActive ) {
        status = 'trial';
    }

    return {
        status,
        now,
        trialStartMs,
        trialEndMs,
        entitledUntilMs,
        lastVerifiedMs,
        graceUntilMs,
        deviceId,
        deviceGroupId,
        licenseKeyPresent: licenseKey !== '',
        lastErrorCode,
        lastErrorMessage,
        lastErrorAction,
    };
};
