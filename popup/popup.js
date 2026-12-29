import { createTrialCountdown, t, pluralSuffix } from "../shared/i18n.js";
import { accessEndMs } from "../js/entitlement-logic.js";
import { isInternalUnfilteredHostname } from "../js/breakage-policy.js";
import { isListedPublicSuffix } from "../js/site-key.js";
import { SUBSCRIBE_URL, TRIAL_EXPIRED_URL, SUPPORT_URL, PRIVACY_URL, RECOVER_LICENSE_URL } from "../shared/links.js";
import { ignoreRuntimeError, ignoreRuntimeLastError, isIgnorableRuntimeError } from "../js/runtime-errors.js";
import {
  GLOBAL_PAUSE_SNAPSHOT_KEY,
  GLOBAL_PAUSE_SNAPSHOT_VERSION,
  PAUSED_FILTERING_MODES,
  parsePauseSnapshotRecord,
  applyFilteringModeMutationWithRetry,
  createSerializedActionQueue,
  filteringModesEqual,
  mergeFilteringModeChanges,
  normalizeFilteringModeState,
  normalizeFilteringModes,
} from "../options/ruleset-toggle-state.js";

const MODE_NONE = 0;
const MODE_BASIC = 1;
const MODE_OPTIMAL = 2;
const MODE_COMPLETE = 3;

const toggleButton = document.getElementById("toggleProtection");
const statusLabel = document.getElementById("statusLabel");
const headerEl = document.querySelector(".header");
const safetyStatusEl = document.getElementById("safetyStatus");
const metricLabelEls = Array.from(document.querySelectorAll(".metric-label"));
const statsCardEl = document.querySelector(".stats-card.shield-style");
const allowedSitesCardEl = document.getElementById("allowedSitesCard");
const openSettingsButton = document.getElementById("openSettings");
const privacyLinkButton = document.getElementById("privacyLink");
const filterPackSummaryEl = document.getElementById("filterPacksSummary");
const filterPackListEl = document.getElementById("filterPackList");
const dynamicHostLabelEl = document.getElementById("dynamicHostLabel");
const dynamicStatusEl = document.getElementById("dynamicStatus");
const blockDomainButton = document.getElementById("blockDomain");
const allowDomainButton = document.getElementById("allowDomain");
const subscriptionCardEl = document.getElementById("subscriptionCard");
const subscriptionStatusEl = document.getElementById("subscriptionStatus");
const updateTrialCountdown = createTrialCountdown(subscriptionStatusEl, window, () => {
  // Another view or a restarting worker can process expiry silently.
  // Stop claiming protection until the worker confirms the current state.
  protectionVerified = false;
  subscriptionStatusEl.textContent = t("uiStatusUnavailable");
  renderToggle(currentEnabledState);
  renderAllowedSitesControls();
  schedulePopupPanelRefresh({ restart: true });
});
const subscriptionSubstatusEl = document.getElementById("subscriptionSubstatus");
const licenseFormEl = document.getElementById("licenseForm");
const licenseKeyEl = document.getElementById("licenseKey");
const licenseStatusEl = document.getElementById("licenseStatus");
const useThisDeviceButton = document.getElementById("useThisDeviceButton");
const subscribeNowButton = document.getElementById("subscribeNow");
const showLicenseEntryButton = document.getElementById("showLicenseEntry");
const recoverLicenseLink = document.getElementById("recoverLicenseLink");
const supportLinkButton = document.getElementById("supportLink");

const popupRootEl = document.querySelector(".popup");

const expiredOverlayEl = document.getElementById("expiredOverlay");
const expiredOverlayBadgeEl = document.getElementById("expiredOverlayBadge");
const expiredOverlayTitleEl = document.getElementById("expiredOverlayTitle");
const expiredOverlayBullet1El = document.getElementById("expiredOverlayBullet1");
const expiredOverlayBullet2El = document.getElementById("expiredOverlayBullet2");
const expiredOverlayBullet3El = document.getElementById("expiredOverlayBullet3");
const expiredOverlayMetaEl = document.getElementById("expiredOverlayMeta");
const expiredOverlayStep2El = document.getElementById("expiredOverlayStep2");
const expiredOverlayFormEl = document.getElementById("expiredOverlayForm");
const expiredLicenseKeyEl = document.getElementById("expiredLicenseKey");
const expiredOverlayStatusEl = document.getElementById("expiredOverlayStatus");
const expiredUseThisDeviceButtonEl = document.getElementById("expiredUseThisDeviceButton");
const expiredSubscribeNowButtonEl = document.getElementById("expiredSubscribeNow");
const expiredShowKeyEntryButtonEl = document.getElementById("expiredShowKeyEntryButton");
const expiredRecoverLicenseButtonEl = document.getElementById("expiredRecoverLicense");
const expiredSupportLinkEl = document.getElementById("expiredSupportLink");

let currentHost = null;
let currentTabId = null;
let currentTabUrl = "";
let defaultFilteringMode = MODE_OPTIMAL;
let currentSiteLevel = MODE_OPTIMAL;
let currentEnabledState = true;
// null is still waiting for the first check. Cached preferences can drive
// the switch, but only a worker reply can confirm active protection.
let protectionVerified = null;
let entitlementStatus = null;
let paywalled = false;
let licenseEntryVisible = false;
let expiredKeyEntryVisible = false;
let toggleChangeInFlight = false;
let pendingFilteringMutations = 0;
let filteringStateRevision = 0;
let entitlementStatusRevision = 0;
const filteringMutationQueue = createSerializedActionQueue();

const ENTITLEMENT_LOCAL_STORAGE_KEY = "talonEntitlement";
const FILTERING_MODE_STORAGE_KEY = "filteringModeDetails";
let refreshPopupReview;
const TRIAL_PERIOD_MS = 7 * 24 * 60 * 60 * 1000;
const HARD_DENY_ERROR_CODES = new Set([
  "INVALID_KEY",
  "EXPIRED",
  "REVOKED",
  "MAX_DEVICES",
  "TRIAL_ENDED"
]);
const RUNTIME_MESSAGE_TIMEOUT_MS = 2000;
const LICENSE_RUNTIME_MESSAGE_TIMEOUT_MS = 12000;
const POPUP_STORAGE_TIMEOUT_MS = 1000;
const POPUP_ACTIVE_TAB_TIMEOUT_MS = 1000;
const POPUP_LOADING_FAILSAFE_MS = 2500;
const POPUP_PANEL_RETRY_DELAY_MS = 250;
const POPUP_PANEL_RETRY_WINDOW_MS = 10000;

let popupLoadingFailSafeId = null;
let popupPanelRefreshTimerId = null;
let popupPanelRefreshPromise = null;
let popupPanelRefreshRequested = false;
let popupPanelRefreshDeadline = 0;
let popupInitialHydrationComplete = false;
let runtimeStateChannel = null;

self.addEventListener("unhandledrejection", (event) => {
  if (isIgnorableRuntimeError(event?.reason)) {
    event.preventDefault();
  }
});

try {
  chrome.runtime.sendMessage({ what: "popupWarmup" }, () => {
    ignoreRuntimeLastError(chrome.runtime);
  });
} catch (_error) {
  // ignore
}

init().catch((error) => {
  console.error("Popup init failed", error);
  protectionVerified = false;
  // Fallback: never leave the popup blank if init fails unexpectedly.
  if (popupRootEl) {
    popupRootEl.hidden = false;
  }
  if (expiredOverlayEl) {
    expiredOverlayEl.hidden = true;
  }
  clearPopupLoadingFailSafe();
  setToggleLoading(false);
  renderToggle(currentEnabledState);
});

function clearCurrentTabState() {
  currentHost = null;
  currentTabId = null;
  currentTabUrl = "";
  currentSiteLevel = defaultFilteringMode;
  renderAllowedSitesControls();
}

async function reloadCurrentTab(context, reloadProperties = null) {
  if (Number.isInteger(currentTabId) === false || currentTabId < 0) {
    return false;
  }
  try {
    if (reloadProperties) {
      await chrome.tabs.reload(currentTabId, reloadProperties);
    } else {
      await chrome.tabs.reload(currentTabId);
    }
    return true;
  } catch (error) {
    const ignorable = isIgnorableRuntimeError(error);
    try {
      ignoreRuntimeError(error);
    } catch (unexpectedError) {
      console.error(`Failed to ${context}`, unexpectedError);
      return false;
    }
    if (ignorable) {
      clearCurrentTabState();
    }
    return false;
  }
}

async function init() {
  setDocumentLanguage();
  localizeHtml();
  wireEvents();
  wireRuntimeStateUpdates();
  maybeOpenFirstPopupWelcome();
  showInitialPopupShell();

  try {
    const [cache] = await Promise.allSettled([
      hydrateFromLocalCache(),
      resolveActiveHost()
    ]);
    popupInitialHydrationComplete = true;
    // Saved state is enough to accept an action: mutations still reread and
    // validate the authoritative state in the worker. Do not hold the toggle
    // behind a cold worker or a slow panel response on every reopen.
    if (cache.status === "fulfilled" && cache.value === true) {
      clearPopupLoadingFailSafe();
      setToggleLoading(false);
    }
    popupPanelRefreshDeadline = Date.now() + POPUP_PANEL_RETRY_WINDOW_MS;
    await refreshPopupPanelSnapshot();
  } finally {
    clearPopupLoadingFailSafe();
    setToggleLoading(false);
  }
}

function wireRuntimeStateUpdates() {
  try {
    runtimeStateChannel = new BroadcastChannel("uBOL");
    runtimeStateChannel.onmessage = (event) => {
      const message = event?.data;
      const status = message?.entitlement;
      const hasEntitlement = status && typeof status === "object";
      const filteringChanged = typeof message?.defaultFilteringMode === "number";
      if (hasEntitlement) {
        applyEntitlementStatus(status);
      }
      if (filteringChanged) {
        filteringStateRevision += 1;
      }
      if (hasEntitlement || filteringChanged || message?.runtimeVerified === true) {
        schedulePopupPanelRefresh({ restart: true });
      }
    };
  } catch (_error) {
    // The bounded refresh also works if the channel is unavailable.
  }
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") {
      return;
    }
    const registrationChanged = changes.injectableSyncDiagnosticsV1;
    if (changes[FILTERING_MODE_STORAGE_KEY] || registrationChanged) {
      filteringStateRevision += 1;
    }
    if (changes[ENTITLEMENT_LOCAL_STORAGE_KEY] || changes[FILTERING_MODE_STORAGE_KEY] || registrationChanged) {
      schedulePopupPanelRefresh({ restart: true });
    }
  });
}

function schedulePopupPanelRefresh({ restart = false } = {}) {
  if (restart) {
    popupPanelRefreshDeadline = Date.now() + POPUP_PANEL_RETRY_WINDOW_MS;
  }
  if (Date.now() >= popupPanelRefreshDeadline) {
    return;
  }
  if (popupPanelRefreshPromise !== null) {
    popupPanelRefreshRequested = true;
    return;
  }
  if (popupPanelRefreshTimerId !== null) {
    return;
  }
  popupPanelRefreshTimerId = self.setTimeout(() => {
    popupPanelRefreshTimerId = null;
    refreshPopupPanelSnapshot().catch(() => {});
  }, POPUP_PANEL_RETRY_DELAY_MS);
}

async function refreshPopupPanelSnapshot() {
  if (popupPanelRefreshPromise !== null) {
    return popupPanelRefreshPromise;
  }
  if (!popupInitialHydrationComplete || pendingFilteringMutations !== 0) {
    schedulePopupPanelRefresh();
    return false;
  }
  popupPanelRefreshRequested = false;
  let ready = false;
  popupPanelRefreshPromise = refreshPopupPanelData();
  try {
    ready = await popupPanelRefreshPromise;
    return ready;
  } catch (error) {
    console.warn("Popup panel data refresh failed", error);
    applyEntitlementStatus({ status: "error", lastError: "Network Error" });
    return false;
  } finally {
    popupPanelRefreshPromise = null;
    if (!ready || popupPanelRefreshRequested) {
      schedulePopupPanelRefresh();
    }
  }
}

function setDocumentLanguage() {
  try {
    const locale = chrome?.i18n?.getMessage?.("@@ui_locale");
    if (locale) {
      document.documentElement.lang = locale === "ja" ? "ja-JP" : locale;
    }
  } catch (_error) {
    // ignore
  }
}

function maybeOpenFirstPopupWelcome() {
  try {
    chrome.runtime.sendMessage({ what: "maybeOpenFirstPopupWelcome" }, () => {
      // Accessing lastError prevents noisy console logs when popup closes quickly.
      ignoreRuntimeLastError(chrome.runtime);
    });
  } catch (_error) {
    // ignore
  }
}

async function sendRuntimeMessageWithTimeout(message, {
  timeoutMs = RUNTIME_MESSAGE_TIMEOUT_MS,
} = {}) {
  return runWithTimeout(() => chrome.runtime.sendMessage(message), {
    timeoutMs,
    label: `runtime message timeout: ${message?.what || "unknown"}`
  });
}

async function runWithTimeout(task, {
  timeoutMs = RUNTIME_MESSAGE_TIMEOUT_MS,
  label = "operation timeout"
} = {}) {
  let timeoutId = null;
  try {
    return await Promise.race([
      Promise.resolve().then(task),
      new Promise((_, reject) => {
        timeoutId = self.setTimeout(() => {
          reject(new Error(label));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      self.clearTimeout(timeoutId);
    }
  }
}

function localizeHtml() {
  const elements = document.querySelectorAll("[data-i18n]");
  for (const element of elements) {
    const key = element.getAttribute("data-i18n");
    const msg = t(key);
    if (msg && msg !== key) {
      if (element.tagName === "INPUT" || element.tagName === "TEXTAREA") {
        element.placeholder = msg;
      } else {
        element.textContent = msg;
      }
    }
  }

  const ariaLabelElements = document.querySelectorAll("[data-i18n-aria-label]");
  for (const element of ariaLabelElements) {
    const key = element.getAttribute("data-i18n-aria-label");
    const msg = t(key);
    if (msg && msg !== key) {
      element.setAttribute("aria-label", msg);
    }
  }
}

function showInitialPopupShell() {
  if (popupRootEl) {
    popupRootEl.hidden = false;
  }
  if (expiredOverlayEl) {
    expiredOverlayEl.hidden = true;
  }
  clearCurrentTabState();
  renderToggle(currentEnabledState);
  renderFilterCatalog(null);
  setToggleLoading(true);
  schedulePopupLoadingFailSafe();
  // Repeated startup-pending replies must eventually become a real warning.
  self.setTimeout(() => {
    if (protectionVerified !== null) return;
    protectionVerified = false;
    renderToggle(currentEnabledState);
    renderAllowedSitesControls();
  }, POPUP_LOADING_FAILSAFE_MS);
}

function clearPopupLoadingFailSafe() {
  if (popupLoadingFailSafeId === null) {
    return;
  }
  self.clearTimeout(popupLoadingFailSafeId);
  popupLoadingFailSafeId = null;
}

function schedulePopupLoadingFailSafe() {
  clearPopupLoadingFailSafe();
  popupLoadingFailSafeId = self.setTimeout(() => {
    popupLoadingFailSafeId = null;
    setToggleLoading(false);
    renderToggle(currentEnabledState);
  }, POPUP_LOADING_FAILSAFE_MS);
}

const toFiniteNumber = (value) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : 0;
};

const normalizeErrorCode = (value) => {
  if (typeof value !== "string") {
    return "";
  }
  return value.trim().toUpperCase();
};

function deriveDefaultFilteringModeFromCache(details) {
  if (!details || typeof details !== "object") {
    return null;
  }
  const none = Array.isArray(details.none) ? details.none : [];
  const basic = Array.isArray(details.basic) ? details.basic : [];
  const optimal = Array.isArray(details.optimal) ? details.optimal : [];
  const complete = Array.isArray(details.complete) ? details.complete : [];

  if (none.includes("all-urls")) {
    return MODE_NONE;
  }
  if (basic.includes("all-urls")) {
    return MODE_BASIC;
  }
  if (optimal.includes("all-urls")) {
    return MODE_OPTIMAL;
  }
  if (complete.includes("all-urls")) {
    return MODE_COMPLETE;
  }
  return MODE_BASIC;
}

function deriveStatusFromStoredEntitlement(stored) {
  if (!stored || typeof stored !== "object") {
    return null;
  }

  const now = Date.now();
  const trialStartMs = toFiniteNumber(stored.trialStartMs);
  const trialEndOverrideMs = toFiniteNumber(stored.trialEndMs);
  const trialEndMs = trialEndOverrideMs > 0
    ? trialEndOverrideMs
    : (trialStartMs > 0 ? (trialStartMs + TRIAL_PERIOD_MS) : 0);
  const entitledUntilMs = toFiniteNumber(stored.entitledUntilMs);
  const graceUntilMs = toFiniteNumber(stored.graceUntilMs);

  const lastErrorCode = normalizeErrorCode(stored.lastErrorCode);
  const hardDeny = HARD_DENY_ERROR_CODES.has(lastErrorCode);
  const paidActive = hardDeny === false && (
    entitledUntilMs > now ||
    (entitledUntilMs > 0 && graceUntilMs > now)
  );
  const trialActive = trialEndMs > now;

  let status = trialEndMs > 0 || entitledUntilMs > 0 || hardDeny
    ? "expired"
    : "loading";
  if (paidActive) {
    status = "paid";
  } else if (trialActive) {
    status = "trial";
  }

  return {
    status,
    now,
    trialStartMs,
    trialEndMs,
    entitledUntilMs,
    graceUntilMs,
    licenseKeyPresent: typeof stored.licenseKey === "string" && stored.licenseKey.trim() !== "",
    lastError: typeof stored.lastError === "string" ? stored.lastError : "",
    lastErrorCode,
    lastErrorMessage: typeof stored.lastErrorMessage === "string" ? stored.lastErrorMessage : "",
    lastErrorAction: typeof stored.lastErrorAction === "string" ? stored.lastErrorAction : ""
  };
}

async function hydrateFromLocalCache() {
  const statusRevision = entitlementStatusRevision;
  const filteringRevision = filteringStateRevision;
  let cachedEntitlement = null;
  let cachedDefaultMode = null;
  try {
    const cached = await runWithTimeout(() => chrome.storage.local.get([
      ENTITLEMENT_LOCAL_STORAGE_KEY,
      FILTERING_MODE_STORAGE_KEY
    ]), {
      timeoutMs: POPUP_STORAGE_TIMEOUT_MS,
      label: "popup local cache read timeout"
    });
    cachedEntitlement = deriveStatusFromStoredEntitlement(cached?.[ENTITLEMENT_LOCAL_STORAGE_KEY]);
    cachedDefaultMode = deriveDefaultFilteringModeFromCache(cached?.[FILTERING_MODE_STORAGE_KEY]);
  } catch (_error) {
    return false;
  }

  if (cachedDefaultMode !== null && filteringRevision === filteringStateRevision) {
    defaultFilteringMode = cachedDefaultMode;
    currentEnabledState = cachedDefaultMode !== MODE_NONE;
    renderToggle(currentEnabledState);
  }
  if (cachedEntitlement && statusRevision === entitlementStatusRevision) {
    applyEntitlementStatus(cachedEntitlement);
  }
  return cachedDefaultMode !== null &&
    ["paid", "trial", "expired"].includes(entitlementStatus?.status);
}

function createPauseSnapshotRecord(modes) {
  const normalizedModes = normalizeFilteringModes(modes);
  const pausedModes = normalizeFilteringModes(PAUSED_FILTERING_MODES);
  if (normalizedModes === null || pausedModes === null) {
    throw new TypeError("Invalid filtering mode snapshot");
  }
  const randomPart = self.crypto.randomUUID();
  return {
    schemaVersion: GLOBAL_PAUSE_SNAPSHOT_VERSION,
    revision: `${Date.now().toString(36)}-${randomPart}`,
    modes: normalizedModes,
    pausedModes,
  };
}

async function readGlobalPauseSnapshot() {
  const stored = await chrome.storage.local.get(GLOBAL_PAUSE_SNAPSHOT_KEY);
  const value = stored?.[GLOBAL_PAUSE_SNAPSHOT_KEY];
  if (value === undefined) {
    return null;
  }
  const record = parsePauseSnapshotRecord(value);
  if (record === null) {
    throw new Error("Stored global pause snapshot is invalid");
  }
  return record;
}

async function writeGlobalPauseSnapshot(modes) {
  const record = createPauseSnapshotRecord(modes);
  await chrome.storage.local.set({
    [GLOBAL_PAUSE_SNAPSHOT_KEY]: record
  });
  const stored = await chrome.storage.local.get(GLOBAL_PAUSE_SNAPSHOT_KEY);
  const verified = parsePauseSnapshotRecord(stored?.[GLOBAL_PAUSE_SNAPSHOT_KEY]);
  if (verified === null || verified.revision !== record.revision ||
      filteringModesEqual(verified.modes, record.modes) === false ||
      filteringModesEqual(verified.pausedModes, record.pausedModes) === false) {
    throw new Error("Global pause snapshot could not be verified");
  }
  return record;
}

async function clearGlobalPauseSnapshot(expectedRevision = "") {
  const before = await chrome.storage.local.get(GLOBAL_PAUSE_SNAPSHOT_KEY);
  const beforeValue = before?.[GLOBAL_PAUSE_SNAPSHOT_KEY];
  if (beforeValue === undefined) {
    return true;
  }
  const beforeRecord = parsePauseSnapshotRecord(beforeValue);
  if (beforeRecord === null) {
    throw new Error("Stored global pause snapshot is invalid");
  }
  if (expectedRevision && beforeRecord.revision !== expectedRevision) {
    return false;
  }
  await chrome.storage.local.remove(GLOBAL_PAUSE_SNAPSHOT_KEY);
  const after = await chrome.storage.local.get(GLOBAL_PAUSE_SNAPSHOT_KEY);
  const afterValue = after?.[GLOBAL_PAUSE_SNAPSHOT_KEY];
  if (afterValue === undefined) {
    return true;
  }
  const afterRecord = parsePauseSnapshotRecord(afterValue);
  if (expectedRevision && afterRecord?.revision !== expectedRevision) {
    return false;
  }
  throw new Error("Global pause snapshot could not be cleared");
}

function normalizeExternalUrl(url) {
  if (typeof url !== "string") {
    return "";
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return "";
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return "";
    }
    return parsed.toString();
  } catch (_error) {
    return "";
  }
}

function openUrlInTab(url) {
  const target = normalizeExternalUrl(url);
  if (!target) {
    return;
  }

  const fallbackOpen = () => {
    // Last resort: try a regular window open from popup context.
    try {
      const opened = window.open(target, "_blank", "noopener");
      if (!opened) {
        window.location.href = target;
      }
    } catch (_error) {
      // ignore
    }
  };

  const viaRuntimeMessage = () => {
    try {
      chrome.runtime.sendMessage({ what: "gotoURL", url: target, type: "tab" }, () => {
        if (ignoreRuntimeLastError(chrome.runtime)) {
          fallbackOpen();
        } else {
          try { window.close(); } catch {}
        }
      });
      return true;
    } catch (_error) {
      return false;
    }
  };

  // Primary path: open tab directly from the user click gesture.
  try {
    if (chrome?.tabs?.create) {
      chrome.tabs.create({ active: true, url: target }, () => {
        if (ignoreRuntimeLastError(chrome.runtime)) {
          if (!viaRuntimeMessage()) {
            fallbackOpen();
          }
          return;
        }
        try { window.close(); } catch {}
      });
      return;
    }
  } catch (_error) {
    // Continue to fallbacks below.
  }

  if (!viaRuntimeMessage()) {
    fallbackOpen();
  }
}

function wirePopupReview() {
  const card = document.getElementById("reviewCard");
  const stars = document.getElementById("reviewStars");
  const thanks = document.getElementById("reviewThanks");
  const later = document.getElementById("reviewLater");
  const dismiss = document.getElementById("reviewDismiss");
  if (!card || !stars || !thanks || !later || !dismiss || chrome.extension?.inIncognitoContext) return;
  let started, timer, token, busy = false, finished = false, remaining = 8000;
  const send = async (action, claim = token) => {
    try { return await chrome.runtime.sendMessage({ what: "popupReview", action, token: claim }); }
    catch { return {}; }
  };
  const finish = action => {
    if (!token || finished) return;
    finished = true;
    clearTimeout(timer);
    const rated = action === "store" || action === "rate";
    if (rated) {
      stars.hidden = later.hidden = dismiss.hidden = true;
      thanks.hidden = false;
    } else card.hidden = true;
    void send(action);
  };
  const pause = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    remaining -= performance.now() - started;
    timer = undefined;
  };
  const resume = () => {
    if (!token || finished || timer !== undefined || card.matches(":hover,:focus-within")) return;
    started = performance.now();
    timer = setTimeout(() => finish("ignored"), remaining);
  };
  const eligible = () => !document.hidden && !popupRootEl.hidden &&
    ["trial", "paid"].includes(entitlementStatus?.status);
  const refresh = async () => {
    if (!eligible()) {
      finish("interrupted");
      return;
    }
    if (busy || finished) return;
    busy = true;
    const grant = await send("open");
    if (!grant?.token) return;
    if (!eligible()) {
      void send("release", grant.token);
      busy = false;
      return;
    }
    token = grant.token;
    card.hidden = false;
    if (!card.getClientRects().length) return finish("release");
    const receipt = await send("shown");
    if (!receipt?.shown) return finish("release");
    resume();
  };
  const buttons = Array.from(stars.querySelectorAll("[data-review-rating]"));
  const highlight = rating => buttons.forEach((button, index) => {
    button.textContent = index < rating ? "★" : "☆";
  });
  stars.addEventListener("pointerleave", () => highlight(0));
  for (const button of buttons) {
    const rating = Number(button.dataset.reviewRating);
    button.setAttribute("aria-label", t("popupReviewStarAria").replace("{rating}", String(rating)));
    button.addEventListener("pointerenter", () => highlight(rating));
    button.addEventListener("focus", () => highlight(rating));
    button.addEventListener("blur", () => highlight(0));
    button.addEventListener("click", () => finish(rating >= 4 ? "store" : "rate"));
  }
  later.addEventListener("click", () => finish("later"));
  dismiss.addEventListener("click", () => finish("close"));
  card.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      event.preventDefault();
      finish("close");
    }
  });
  card.addEventListener("pointerenter", pause);
  card.addEventListener("pointerleave", resume);
  card.addEventListener("focusin", pause);
  card.addEventListener("focusout", () => queueMicrotask(resume));
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("pagehide", () => finish("interrupted"));
  return refresh;
}

function wireEvents() {
  refreshPopupReview = wirePopupReview();
  bindLicenseKeyFormatter(licenseKeyEl);
  bindLicenseKeyFormatter(expiredLicenseKeyEl);

  if (toggleButton) {
    toggleButton.addEventListener("click", () => {
      handleProtectionToggleClick().catch((error) => {
        console.error("Protection toggle failed", error);
      });
    });
  }

  if (openSettingsButton) {
    openSettingsButton.addEventListener("click", () => {
      chrome.runtime.openOptionsPage();
    });
  }

  if (privacyLinkButton) {
    privacyLinkButton.addEventListener("click", () => {
      openUrlInTab(PRIVACY_URL);
    });
  }

  if (blockDomainButton) {
    blockDomainButton.addEventListener("click", () => {
      if (paywalled) {
        focusLicenseEntry();
        return;
      }
      setSiteMode(getProtectionLevelForCurrentSite()).catch((error) => {
        console.error("Failed to enable filtering for site", error);
      });
    });
  }

  if (allowDomainButton) {
    allowDomainButton.addEventListener("click", () => {
      if (paywalled) {
        focusLicenseEntry();
        return;
      }
      setSiteMode(MODE_NONE).catch((error) => {
        console.error("Failed to disable filtering for site", error);
      });
    });
  }

  if (licenseFormEl) {
    licenseFormEl.addEventListener("submit", async (event) => {
      event.preventDefault();
      await activateLicense();
    });
  }

  if (subscribeNowButton) {
    subscribeNowButton.addEventListener("click", () => {
      openUrlInTab(SUBSCRIBE_URL);
    });
  }

  if (showLicenseEntryButton) {
    showLicenseEntryButton.addEventListener("click", () => {
      licenseEntryVisible = true;
      setLicenseEntryVisible(true, { focus: true });
      showLicenseEntryButton.hidden = true;
    });
  }

  if (recoverLicenseLink) {
    recoverLicenseLink.addEventListener("click", () => {
      openUrlInTab(RECOVER_LICENSE_URL);
    });
  }
  if (useThisDeviceButton) {
    useThisDeviceButton.addEventListener("click", async () => {
      useThisDeviceButton.disabled = true;
      if (licenseStatusEl) {
        licenseStatusEl.textContent = t("licenseStatusUsingThisDevice");
        licenseStatusEl.className = "status-note";
        licenseStatusEl.hidden = false;
      }
      let nextStatus = null;
      let replaceError = null;
      try {
        nextStatus = await sendRuntimeMessageWithTimeout(
          { what: "replaceDevice" },
          { timeoutMs: LICENSE_RUNTIME_MESSAGE_TIMEOUT_MS }
        );
        if (nextStatus?.error) {
          throw new Error(String(nextStatus.error));
        }
      } catch (error) {
        replaceError = error;
      }
      useThisDeviceButton.disabled = false;
      await refreshEntitlement(nextStatus);
      if (replaceError && entitlementStatus?.status !== "paid") {
        console.error("Device replace failed", replaceError);
      }
    });
  }

  if (supportLinkButton) {
    supportLinkButton.addEventListener("click", () => {
      openUrlInTab(SUPPORT_URL);
    });
  }

  if (expiredOverlayFormEl) {
    expiredOverlayFormEl.addEventListener("submit", async (event) => {
      event.preventDefault();
      const key = canonicalizeLicenseKeyInput(expiredLicenseKeyEl?.value || "");
      await activateLicenseKey(key, { statusEl: expiredOverlayStatusEl });
    });
  }

  if (expiredSubscribeNowButtonEl) {
    expiredSubscribeNowButtonEl.addEventListener("click", () => {
      openUrlInTab(TRIAL_EXPIRED_URL);
    });
  }

  if (expiredShowKeyEntryButtonEl) {
    expiredShowKeyEntryButtonEl.addEventListener("click", () => {
      setExpiredKeyEntryVisible(true, { focus: true });
    });
  }

  if (expiredRecoverLicenseButtonEl) {
    expiredRecoverLicenseButtonEl.addEventListener("click", () => {
      openUrlInTab(RECOVER_LICENSE_URL);
    });
  }

  if (expiredSupportLinkEl) {
    expiredSupportLinkEl.addEventListener("click", () => {
      openUrlInTab(SUPPORT_URL);
    });
  }

  if (expiredUseThisDeviceButtonEl) {
    expiredUseThisDeviceButtonEl.addEventListener("click", async () => {
      expiredUseThisDeviceButtonEl.disabled = true;
      if (expiredOverlayStatusEl) {
        expiredOverlayStatusEl.textContent = t("licenseStatusUsingThisDevice");
        expiredOverlayStatusEl.className = "status-note";
        expiredOverlayStatusEl.hidden = false;
      }
      let nextStatus = null;
      let replaceError = null;
      try {
        nextStatus = await sendRuntimeMessageWithTimeout(
          { what: "replaceDevice" },
          { timeoutMs: LICENSE_RUNTIME_MESSAGE_TIMEOUT_MS }
        );
        if (nextStatus?.error) {
          throw new Error(String(nextStatus.error));
        }
      } catch (error) {
        replaceError = error;
      }
      expiredUseThisDeviceButtonEl.disabled = false;
      await refreshEntitlement(nextStatus);
      if (replaceError && entitlementStatus?.status !== "paid") {
        console.error("Device replace failed", replaceError);
      }
    });
  }
}

async function resolveActiveHost() {
  try {
    const tabs = await runWithTimeout(() => chrome.tabs.query({ active: true, currentWindow: true }), {
      timeoutMs: POPUP_ACTIVE_TAB_TIMEOUT_MS,
      label: "popup active tab query timeout"
    });
    const active = tabs && tabs[0];
    currentTabId = active?.id ?? null;
    currentHost = null;
    currentTabUrl = "";
    if (active?.url) {
      const url = new URL(active.url);
      if (url.protocol !== "https:" && url.protocol !== "http:") {
        renderAllowedSitesControls();
        return;
      }
      const hostname = url.hostname.endsWith("..") ? null : url.hostname.replace(/\.$/, "");
      currentHost = hostname === "all-urls" || hostname === "*" ? null : hostname;
      currentTabUrl = url.toString();
    }
  } catch (_error) {
    currentHost = null;
    currentTabId = null;
    currentTabUrl = "";
  }

  renderAllowedSitesControls();
}

async function refreshPopupPanelData() {
  const filteringRevision = filteringStateRevision;
  const statusRevision = entitlementStatusRevision;
  let panelData = null;
  try {
    panelData = await sendRuntimeMessageWithTimeout({
      what: "popupPanelData",
      compact: true,
      tabId: currentTabId,
      hostname: currentHost || ""
    });
  } catch (error) {
    console.warn("Popup panel data read failed", error);
    if (filteringRevision === filteringStateRevision) {
      protectionVerified = false;
      renderToggle(currentEnabledState);
      renderAllowedSitesControls();
    }
    throw error;
  }

  // A read started before expiry may arrive after it. Let the existing
  // bounded retry handle it without rearming the elapsed countdown.
  const snapshot = panelData?.entitlementStatus;
  const end = accessEndMs(snapshot);
  if (end > 0 && end <= Date.now()) {
    return false;
  }

  // A response started before a click must not overwrite the user's mutation.
  if (filteringRevision === filteringStateRevision) {
    if (protectionVerified !== null || panelData?.startupReady !== false || panelData?.error) {
      protectionVerified = panelData?.startupReady === true && panelData.registrationReady === true;
    }
    const nextDefaultMode = Number(panelData?.defaultFilteringMode);
    if (Number.isFinite(nextDefaultMode)) {
      defaultFilteringMode = nextDefaultMode;
      currentEnabledState = nextDefaultMode !== MODE_NONE;
    }
    const nextSiteLevel = Number(panelData?.level);
    if (Number.isFinite(nextSiteLevel)) {
      currentSiteLevel = nextSiteLevel;
    } else if (!currentHost) {
      currentSiteLevel = defaultFilteringMode;
    }
  }

  if (statusRevision === entitlementStatusRevision && snapshot && typeof snapshot === "object") {
    applyEntitlementStatus(snapshot);
  }
  renderToggle(currentEnabledState);
  renderAllowedSitesControls();
  return protectionVerified === true && panelData?.startupReady === true &&
    ["paid", "trial", "expired"].includes(snapshot?.status);
}

function canonicalizeLicenseKeyInput(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return "";
  }

  // Preserve signed offline keys (dot-separated payload/signature) as entered.
  if (/^aab1\./i.test(raw)) {
    return raw;
  }

  const cleaned = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!cleaned) {
    return "";
  }

  const truncated = cleaned.slice(0, 18);
  return formatByGroups(truncated, [2, 4, 4, 4, 4]);
}

function bindLicenseKeyFormatter(inputEl) {
  if (!inputEl) {
    return;
  }
  inputEl.addEventListener("input", () => {
    const next = canonicalizeLicenseKeyInput(inputEl.value);
    if (next !== inputEl.value) {
      inputEl.value = next;
    }
  });
}

function formatByGroups(value, groups) {
  if (!value) {
    return "";
  }
  let offset = 0;
  const parts = [];
  for (const size of groups) {
    if (offset >= value.length) {
      break;
    }
    parts.push(value.slice(offset, offset + size));
    offset += size;
  }
  if (offset < value.length) {
    parts.push(value.slice(offset));
  }
  return parts.filter(Boolean).join("-");
}

function setPaywalledUI(isPaywalled) {
  if (popupRootEl) {
    popupRootEl.hidden = Boolean(isPaywalled);
  }
}

function focusLicenseEntry() {
  if (paywalled && expiredOverlayEl && !expiredOverlayEl.hidden) {
    if (expiredUseThisDeviceButtonEl && !expiredUseThisDeviceButtonEl.hidden) {
      expiredUseThisDeviceButtonEl.focus();
      return;
    }
    setExpiredKeyEntryVisible(true, { focus: true });
    return;
  }
  if (subscriptionCardEl) {
    subscriptionCardEl.hidden = false;
  }
  licenseEntryVisible = true;
  setLicenseEntryVisible(true, { focus: true });
  if (showLicenseEntryButton) {
    showLicenseEntryButton.hidden = true;
  }
  if (licenseKeyEl) {
    licenseKeyEl.focus();
    licenseKeyEl.select();
  } else if (openSettingsButton) {
    openSettingsButton.focus();
  }
}

function setLicenseEntryVisible(visible, { focus = false } = {}) {
  if (licenseFormEl) {
    licenseFormEl.hidden = !visible;
  }
  if (licenseStatusEl) {
    licenseStatusEl.hidden = !visible;
  }
  if (visible && focus && licenseKeyEl) {
    licenseKeyEl.focus();
    licenseKeyEl.select();
  }
}

function setExpiredKeyEntryVisible(visible, { focus = false } = {}) {
  const showEntry = Boolean(visible);
  expiredKeyEntryVisible = showEntry;
  if (expiredOverlayFormEl) {
    expiredOverlayFormEl.hidden = !showEntry;
  }
  if (expiredShowKeyEntryButtonEl) {
    expiredShowKeyEntryButtonEl.hidden = showEntry;
  }
  if (expiredOverlayStep2El) {
    expiredOverlayStep2El.classList.toggle("expanded", showEntry);
  }
  if (showEntry && focus && expiredLicenseKeyEl) {
    try {
      expiredLicenseKeyEl.focus();
      expiredLicenseKeyEl.select();
    } catch {
      // ignore
    }
  }
}

function renderEntitlementStatus(status) {
  if (subscriptionCardEl) {
    subscriptionCardEl.hidden = false;
  }
  if (!subscriptionStatusEl) {
    return;
  }
  subscriptionStatusEl.className = "status-note bold-status";
  if (subscriptionSubstatusEl) {
    subscriptionSubstatusEl.hidden = true;
  }

  updateTrialCountdown(status);
  const state = status?.status || "expired";
  if (state === "loading") {
    subscriptionStatusEl.textContent = t("subscriptionStatusLoading");
    return;
  }
  if (state === "paid") {
    if (subscriptionSubstatusEl) {
      subscriptionSubstatusEl.textContent = t("subscriptionPaidManageNote");
      subscriptionSubstatusEl.hidden = false;
    }
    return;
  }

  if (state === "trial") {
    if (subscriptionSubstatusEl) {
      subscriptionSubstatusEl.textContent = t("subscriptionTrialAfterNote");
      subscriptionSubstatusEl.hidden = false;
    }
    return;
  }

  const errMessage = typeof status?.lastErrorMessage === "string" ? status.lastErrorMessage.trim() : "";
  const errFallback = typeof status?.lastError === "string" ? status.lastError.trim() : "";
  const errCode = typeof status?.lastErrorCode === "string" ? status.lastErrorCode.trim() : "";
  const errText = errMessage || errFallback || errCode;

  if (state === "error") {
    subscriptionStatusEl.textContent = t("licenseStatusVerifyLater");
    subscriptionStatusEl.className = "status-note muted";
    return;
  }

  subscriptionStatusEl.textContent = errText
    ? t("subscriptionExpiredWithError", [errText])
    : t("subscriptionExpired");
}

function renderExpiredOverlay(status, { canReplaceDevice = false } = {}) {
  if (!expiredOverlayEl) {
    return;
  }

  const visible = status?.status === "expired";
  expiredOverlayEl.hidden = !visible;

  if (!visible) {
    setExpiredKeyEntryVisible(false);
    if (expiredOverlayStep2El) {
      expiredOverlayStep2El.hidden = false;
    }
    if (expiredOverlayStatusEl) {
      expiredOverlayStatusEl.hidden = true;
      expiredOverlayStatusEl.textContent = "";
    }
    return;
  }

  if (expiredOverlayStatusEl) {
    expiredOverlayStatusEl.hidden = true;
    expiredOverlayStatusEl.textContent = "";
  }

  const lastErrorCode = typeof status?.lastErrorCode === "string" ? status.lastErrorCode.trim() : "";
  const lastErrorAction = typeof status?.lastErrorAction === "string" ? status.lastErrorAction.trim() : "";

  const showUseThisDevice = Boolean(canReplaceDevice) &&
    lastErrorCode === "MAX_DEVICES" &&
    lastErrorAction === "USE_THIS_DEVICE";

  if (expiredOverlayBadgeEl) {
    expiredOverlayBadgeEl.textContent = showUseThisDevice ? t("expiredOverlayBadgeMaxDevices") : t("expiredOverlayBadge");
  }

  if (expiredOverlayTitleEl) {
    expiredOverlayTitleEl.textContent = showUseThisDevice ? t("expiredOverlayTitleMaxDevices") : t("expiredOverlayTitle");
  }

  if (showUseThisDevice) {
    if (expiredOverlayBullet1El) { expiredOverlayBullet1El.textContent = t("expiredOverlayBulletMax1"); }
    if (expiredOverlayBullet2El) { expiredOverlayBullet2El.textContent = t("expiredOverlayBulletMax2"); }
    if (expiredOverlayBullet3El) { expiredOverlayBullet3El.textContent = t("expiredOverlayBulletMax3"); }
  } else {
    if (expiredOverlayBullet1El) { expiredOverlayBullet1El.textContent = t("expiredOverlayBullet1"); }
    if (expiredOverlayBullet2El) { expiredOverlayBullet2El.textContent = t("expiredOverlayBullet2"); }
    if (expiredOverlayBullet3El) { expiredOverlayBullet3El.textContent = t("expiredOverlayBullet3"); }
  }

  if (expiredOverlayMetaEl) {
    expiredOverlayMetaEl.hidden = true;
    expiredOverlayMetaEl.textContent = "";
  }

  if (expiredUseThisDeviceButtonEl) {
    expiredUseThisDeviceButtonEl.hidden = !showUseThisDevice;
  }
  if (expiredSubscribeNowButtonEl) {
    expiredSubscribeNowButtonEl.hidden = showUseThisDevice;
  }
  if (expiredOverlayStep2El) {
    expiredOverlayStep2El.hidden = showUseThisDevice;
  }
  if (showUseThisDevice) {
    setExpiredKeyEntryVisible(false);
    setTimeout(() => {
      try {
        expiredUseThisDeviceButtonEl.focus();
      } catch {
        // ignore
      }
    }, 0);
  } else {
    // Keep activation collapsed by default, but preserve the user's expanded state.
    setExpiredKeyEntryVisible(expiredKeyEntryVisible);
  }
}

function applyEntitlementStatus(status) {
  const nextState = status?.status;
  if ((nextState === "loading" || nextState === "error") &&
      ["paid", "trial", "expired"].includes(entitlementStatus?.status)) {
    return;
  }
  entitlementStatusRevision += 1;
  entitlementStatus = status || { status: "error", lastError: "Unknown" };
  paywalled = entitlementStatus?.status === "expired";
  const isPaid = entitlementStatus?.status === "paid";
  const canReplaceDevice = !isPaid &&
    entitlementStatus?.licenseKeyPresent &&
    entitlementStatus?.lastErrorCode === "MAX_DEVICES" &&
    entitlementStatus?.lastErrorAction === "USE_THIS_DEVICE";

  renderEntitlementStatus(entitlementStatus);
  setPaywalledUI(paywalled);
  void refreshPopupReview?.();
  renderExpiredOverlay(entitlementStatus, { canReplaceDevice });
  renderAllowedSitesControls();

  if (subscribeNowButton) {
    subscribeNowButton.style.display = isPaid ? "none" : "";
  }
  const ctaNote = document.querySelector(".subscription-cta-note");
  if (ctaNote) {
    ctaNote.style.display = isPaid ? "none" : "";
  }
  if (showLicenseEntryButton) {
    showLicenseEntryButton.hidden = isPaid || licenseEntryVisible;
  }
  if (recoverLicenseLink) {
    recoverLicenseLink.hidden = isPaid;
  }
  if (useThisDeviceButton) {
    useThisDeviceButton.hidden = !canReplaceDevice;
  }
  if (expiredUseThisDeviceButtonEl) {
    expiredUseThisDeviceButtonEl.hidden = !canReplaceDevice;
  }

  if (isPaid) {
    licenseEntryVisible = false;
  }
  setLicenseEntryVisible(licenseEntryVisible && !isPaid);

  if (paywalled) {
    currentEnabledState = false;
    renderToggle(false);
  }
}

async function refreshEntitlement(nextStatus = null) {
  let resolvedStatus = nextStatus;
  if (!resolvedStatus || typeof resolvedStatus !== "object") {
    try {
      resolvedStatus = await sendRuntimeMessageWithTimeout({ what: "getEntitlementStatus" });
    } catch (error) {
      console.warn("Entitlement check failed", error);
      resolvedStatus = entitlementStatus || { status: "error", lastError: "Network Error" };
    }
  }
  applyEntitlementStatus(resolvedStatus);
  return entitlementStatus;
}

async function activateLicense() {
  setLicenseEntryVisible(true);
  const key = canonicalizeLicenseKeyInput(licenseKeyEl?.value || "");
  await activateLicenseKey(key, { statusEl: licenseStatusEl });
}

async function activateLicenseKey(key, { statusEl } = {}) {
  const normalized = canonicalizeLicenseKeyInput(key);
  if (!normalized) {
    if (statusEl) {
      statusEl.textContent = t("licenseStatusEnterKey");
      statusEl.className = "status-note";
      statusEl.hidden = false;
    }
    return;
  }

  if (statusEl) {
    statusEl.textContent = t("licenseStatusActivating");
    statusEl.className = "status-note";
    statusEl.hidden = false;
  }

  let nextStatus = null;
  let activationError = null;
  try {
    nextStatus = await sendRuntimeMessageWithTimeout(
      { what: "setLicenseKey", licenseKey: normalized },
      { timeoutMs: LICENSE_RUNTIME_MESSAGE_TIMEOUT_MS }
    );
    if (nextStatus?.error) {
      throw new Error(String(nextStatus.error));
    }
  } catch (error) {
    activationError = error;
  }

  await refreshEntitlement(nextStatus);
  if (entitlementStatus?.status === "paid") {
    await Promise.all([refreshFilteringState(), refreshFilterCatalog()]);
    if (statusEl && statusEl.hidden === false) {
      statusEl.textContent = t("licenseStatusActivated");
      statusEl.className = "status-note";
    }
    await reloadCurrentTab("reload tab after license activation");
    return;
  }

  if (!statusEl) {
    return;
  }

  if (entitlementStatus?.lastErrorCode === "MAX_DEVICES") {
    statusEl.textContent = t("licenseStatusUseThisDevice");
    statusEl.className = "status-note";
    statusEl.hidden = false;
    return;
  }

  if (activationError) {
    console.error("License activation failed", activationError);
  }

  statusEl.textContent =
    entitlementStatus?.licenseKeyPresent
      ? t("licenseStatusVerifyLater")
      : t("licenseStatusActivationRequired");
  statusEl.className = "status-note muted";
  statusEl.hidden = false;
}

async function refreshFilteringState() {
  try {
    const defaultMode = await sendRuntimeMessageWithTimeout({ what: "getDefaultFilteringMode" });
    defaultFilteringMode = Number(defaultMode);
    if (!Number.isFinite(defaultFilteringMode)) {
      defaultFilteringMode = MODE_OPTIMAL;
    }
    currentEnabledState = defaultFilteringMode !== MODE_NONE;
  } catch (_error) {
    currentEnabledState = defaultFilteringMode !== MODE_NONE;
  }
  if (!currentHost) {
    currentSiteLevel = defaultFilteringMode;
  }
  renderToggle(currentEnabledState);
  renderAllowedSitesControls();
}

function getProtectionLevelForCurrentSite() {
  return defaultFilteringMode > MODE_NONE
    ? defaultFilteringMode
    : MODE_OPTIMAL;
}

function renderAllowedSitesControls() {
  const hasHost = Boolean(currentHost);
  const excluded = hasHost && isInternalUnfilteredHostname(currentHost);
  const canChangeSite = hasHost && !excluded && !paywalled;
  const unavailable = !protectionVerified && !paywalled;
  const isAllowed = currentSiteLevel === MODE_NONE;

  if (allowedSitesCardEl) {
    allowedSitesCardEl.classList.toggle("allowed", hasHost && isAllowed && !paywalled);
    allowedSitesCardEl.classList.toggle("unavailable", !hasHost || excluded || paywalled || unavailable);
  }

  if (dynamicHostLabelEl) {
    dynamicHostLabelEl.textContent = currentHost || (currentTabUrl ? new URL(currentTabUrl).hostname : t("popupNoActiveTab"));
  }

  if (dynamicStatusEl) {
    if (protectionVerified === null && !paywalled) {
      dynamicStatusEl.textContent = t("popupStatusCheckingProtection");
    } else if (!hasHost) {
      dynamicStatusEl.textContent = t(currentTabUrl ? "uiStatusUnavailable" : "popupNoActiveTab");
    } else if (excluded) {
      dynamicStatusEl.textContent = t("popupSiteExcluded");
    } else if (paywalled) {
      dynamicStatusEl.textContent = t("popupStatusTrialEndedActivate");
    } else if (unavailable) {
      dynamicStatusEl.textContent = t("uiStatusUnavailable");
    } else if (isAllowed) {
      dynamicStatusEl.textContent = t("popupFilteringDisabledSite");
    } else if (currentSiteLevel === MODE_COMPLETE) {
      dynamicStatusEl.textContent = t("popupFilteringCompleteSite");
    } else {
      dynamicStatusEl.textContent = t("popupFilteringEnabledSite");
    }
  }

  if (allowDomainButton) {
    allowDomainButton.hidden = excluded || (isAllowed && canChangeSite);
    allowDomainButton.disabled = !canChangeSite || isListedPublicSuffix(currentHost) ||
      pendingFilteringMutations !== 0;
  }

  if (blockDomainButton) {
    blockDomainButton.hidden = !(isAllowed && canChangeSite);
    blockDomainButton.disabled = !canChangeSite || pendingFilteringMutations !== 0;
  }
}

function ensureToggleMarkup() {
  if (!toggleButton || toggleButton.querySelector(".switch-track")) {
    return;
  }

  const track = document.createElement("span");
  track.className = "switch-track";
  const knob = document.createElement("span");
  knob.className = "switch-knob";
  track.appendChild(knob);
  toggleButton.appendChild(track);
}

function captureProtectionToggleState() {
  return {
    currentEnabledState,
    defaultFilteringMode,
    currentSiteLevel
  };
}

function restoreProtectionToggleState(snapshot) {
  currentEnabledState = snapshot.currentEnabledState;
  defaultFilteringMode = snapshot.defaultFilteringMode;
  currentSiteLevel = snapshot.currentSiteLevel;
  renderToggle(currentEnabledState);
  renderAllowedSitesControls();
}

function applyOptimisticProtectionToggle(enabled) {
  const nextLevel = enabled ? getProtectionLevelForCurrentSite() : MODE_NONE;
  currentEnabledState = enabled;
  defaultFilteringMode = nextLevel;

  if (!currentHost || !enabled || currentSiteLevel === MODE_NONE) {
    currentSiteLevel = nextLevel;
  }

  renderToggle(currentEnabledState);
  renderAllowedSitesControls();
}

async function runFilteringMutation(action) {
  filteringStateRevision += 1;
  pendingFilteringMutations += 1;
  setToggleLoading(true);
  renderAllowedSitesControls();
  try {
    return await filteringMutationQueue.enqueue(action);
  } finally {
    pendingFilteringMutations -= 1;
    setToggleLoading(pendingFilteringMutations !== 0);
    renderAllowedSitesControls();
  }
}

async function getFilteringModeState() {
  const response = await chrome.runtime.sendMessage({ what: "getFilteringModeDetails" });
  const state = normalizeFilteringModeState(response);
  if (state === null) {
    throw new Error("Filtering mode state is invalid");
  }
  return state;
}

async function applyFilteringModeMutation(initialState, buildModes, onStale) {
  return applyFilteringModeMutationWithRetry({
    initialState: {
      ...initialState.modes,
      configRevision: initialState.configRevision,
    },
    buildModes,
    onStale,
    maxStaleRetries: 1,
    apply: request => chrome.runtime.sendMessage({
      what: "setFilteringModeDetails",
      ...request,
    }),
  });
}

async function handleProtectionToggleClick() {
  if (paywalled) {
    focusLicenseEntry();
    return;
  }
  if (toggleChangeInFlight || pendingFilteringMutations !== 0) {
    return;
  }
  return runFilteringMutation(async () => {
    const previousState = captureProtectionToggleState();
    const nextEnabled = !currentEnabledState;
    toggleChangeInFlight = true;
    applyOptimisticProtectionToggle(nextEnabled);

    try {
      await commitSiteEnabled(nextEnabled);
      await refreshFilteringState();
      await refreshPopupPanelData().catch(() => {});
      reloadCurrentTab(
        "reload tab after protection change",
        nextEnabled ? null : { bypassCache: true }
      ).catch(() => {});
    } catch (error) {
      restoreProtectionToggleState(previousState);
      await Promise.allSettled([
        refreshFilteringState(),
        refreshPopupPanelData()
      ]);
      throw error;
    } finally {
      toggleChangeInFlight = false;
    }
  });
}

async function commitSiteEnabled(enabled) {
  if (enabled) {
    const record = await readGlobalPauseSnapshot();
    if (record) {
      const currentState = await getFilteringModeState();
      const result = await applyFilteringModeMutation(
        currentState,
        currentModes => mergeFilteringModeChanges(
          record.modes,
          record.pausedModes,
          currentModes
        )
      );
      if (result.ok === false) {
        throw new Error(result.error || "Paused filtering changes could not be restored");
      }
      const cleared = await clearGlobalPauseSnapshot(record.revision);
      if (cleared === false) {
        throw new Error("Global pause snapshot changed during resume");
      }
    } else {
      const fallbackLevel = defaultFilteringMode === MODE_NONE ? MODE_OPTIMAL : defaultFilteringMode;
      const response = await chrome.runtime.sendMessage({
        what: "setDefaultFilteringMode",
        level: fallbackLevel
      });
      if (response && typeof response === "object" && response.error) {
        throw new Error(String(response.error));
      }
      const afterLevel = Number(response);
      if (!Number.isFinite(afterLevel) || afterLevel === MODE_NONE) {
        throw new Error("Protection could not be enabled");
      }
    }
  } else {
    const currentState = await getFilteringModeState();
    await writeGlobalPauseSnapshot(currentState.modes);
    const result = await applyFilteringModeMutation(
      currentState,
      () => PAUSED_FILTERING_MODES,
      async staleState => {
        await writeGlobalPauseSnapshot(staleState.modes);
      }
    );
    if (result.ok === false) {
      throw new Error(result.error || "Protection could not be paused");
    }
  }
}

async function confirmParentProtection(parent, enable = true) {
  const dialog = document.getElementById("siteScopeDialog");
  document.getElementById("siteScopeQuestion").textContent = t(
    enable ? "popupScopeQuestion" : "popupScopeAllowQuestion", [parent]
  );
  dialog.querySelector('button[value="enable"]').textContent = t(
    enable ? "popupToggleEnableProtection" : "popupToggleDisableProtection"
  );
  dialog.returnValue = "cancel";
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "enable"), { once: true });
  });
}

async function setSiteMode(level) {
  if (!currentHost || isInternalUnfilteredHostname(currentHost) ||
      (level === MODE_NONE && isListedPublicSuffix(currentHost))) {
    return;
  }
  const hostname = currentHost;
  return runFilteringMutation(async () => {
    const { modes, configRevision } = await getFilteringModeState();
    let target = hostname;
    const paused = modes.none.includes("all-urls");
    const widestParent = sites => sites
      .filter(site => site !== "all-urls" && hostname.endsWith("." + site))
      .sort((a, b) => a.length - b.length)[0];
    if (level !== MODE_NONE) {
      // A saved parent exclusion could override this choice on resume.
      const saved = paused ? await readGlobalPauseSnapshot() : null;
      const parent = widestParent([...modes.none, ...(saved?.modes.none || [])]);
      if (parent && !await confirmParentProtection(parent)) return;
      if (saved && parent) {
        if ((await readGlobalPauseSnapshot())?.revision !== saved.revision) return;
        target = parent;
      }
    } else if (paused) {
      // A paused allow-all rule can exclude a whole protected domain,
      // but cannot make an exception inside that excluded domain.
      const parent = widestParent([...modes.basic, ...modes.optimal, ...modes.complete]);
      if (parent) {
        if (isListedPublicSuffix(parent) || !await confirmParentProtection(parent, false)) return;
        target = parent;
      }
    }
    if (paywalled || currentHost !== hostname) return;
    const response = await chrome.runtime.sendMessage({
      what: "setFilteringMode",
      hostname: target,
      expectedRevision: configRevision,
      level
    });
    if (response?.error === "stale_filtering_mode_revision") {
      await refreshPopupPanelData();
      return;
    }
    const normalizedAfterLevel = Number(
      response && typeof response === "object" ? response.level : response
    );
    currentSiteLevel = Number.isFinite(normalizedAfterLevel)
      ? normalizedAfterLevel
      : level;
    if (response && typeof response === "object" && response.error) {
      await Promise.allSettled([
        refreshFilteringState(),
        refreshPopupPanelData()
      ]);
      renderAllowedSitesControls();
      throw new Error(String(response.error));
    }
    if (!Number.isFinite(normalizedAfterLevel)) {
      throw new Error("Filtering mode state is invalid");
    }
    await refreshFilteringState();
    await refreshPopupPanelData().catch(() => {});
    renderAllowedSitesControls();
    await reloadCurrentTab("reload tab after site filtering change");
  });
}


async function refreshFilterCatalog() {
  return Promise.resolve();
}



function renderToggle(enabled) {
  currentEnabledState = Boolean(enabled);
  if (!toggleButton) {
    return;
  }
  ensureToggleMarkup();
  if (paywalled) {
    toggleButton.disabled = pendingFilteringMutations !== 0;
    toggleButton.classList.add("off");
    toggleButton.setAttribute("aria-checked", "false");
    toggleButton.setAttribute("data-i18n-aria-label", "popupToggleActivateSubscription");
    toggleButton.setAttribute("aria-label", t("popupToggleActivateSubscription"));
    updateStatusSummary();
    return;
  }
  toggleButton.classList.toggle("off", !currentEnabledState);
  const toggleLabelKey = currentEnabledState ? "popupToggleDisableProtection" : "popupToggleEnableProtection";
  toggleButton.setAttribute("data-i18n-aria-label", toggleLabelKey);
  toggleButton.setAttribute("aria-label", t(toggleLabelKey));
  toggleButton.setAttribute("aria-checked", String(currentEnabledState));
  updateStatusSummary();
}

function setToggleLoading(isLoading) {
  if (!toggleButton) {
    return;
  }
  const loading = Boolean(isLoading) || pendingFilteringMutations !== 0;
  toggleButton.disabled = loading;
  toggleButton.classList.toggle("loading", loading);
}

function renderFilterCatalog(summary) {
  if (!filterPackSummaryEl || !filterPackListEl) {
    return;
  }

  filterPackListEl.innerHTML = "";

  if (!summary) {
    filterPackSummaryEl.textContent = t("filterPacksSummaryUnavailable");
    appendEmptyFilterItem(t("filterPacksSummarySettingsHint"));
    return;
  }

  const total = Number(summary.total) || 0;
  const enabled = Number(summary.enabled) || 0;

  if (total === 0) {
    filterPackSummaryEl.textContent = t("filterPacksSummaryComingSoon");
    appendEmptyFilterItem(t("filterPacksSummaryEmptyHint"));
    return;
  }

  filterPackSummaryEl.textContent = t("filterPacksSummaryActive", [
    String(enabled),
    String(total),
    pluralSuffix(total)
  ]);

  const packs = Array.isArray(summary.packs) ? summary.packs : [];
  const active = packs.filter((pack) => pack.enabled);

  if (!active.length) {
    appendEmptyFilterItem(t("filterPacksSummaryNone"));
    return;
  }

  const visiblePacks = active.slice(0, 3);
  visiblePacks.forEach((pack) => {
    const item = document.createElement("li");
    item.className = "filter-list-item";

    const title = document.createElement("div");
    title.className = "filter-list-title";
    title.textContent = pack.title || pack.id;

    const meta = document.createElement("div");
    meta.className = "filter-list-meta";
    const parts = [];
    if (pack.category) {
      parts.push(capitalize(pack.category));
    }
    const enabledLabel = t("filterPacksSummaryEnabledLabel");
    meta.textContent = parts.length ? parts.join(" - ") : enabledLabel;

    item.appendChild(title);
    item.appendChild(meta);
    filterPackListEl.appendChild(item);
  });

  if (active.length > visiblePacks.length) {
    const remainder = active.length - visiblePacks.length;
    const moreItem = document.createElement("li");
    moreItem.className = "filter-list-meta";
    moreItem.textContent = t("filterPacksSummaryMore", [String(remainder)]);
    filterPackListEl.appendChild(moreItem);
  }
}

function updateStatusSummary() {
  if (!statusLabel) {
    return;
  }

  const checking = protectionVerified === null && !paywalled;
  popupRootEl?.classList.toggle("checking-protection", checking);
  if (checking) {
    statusLabel.className = "status-text";
    statusLabel.textContent = t("popupStatusCheckingProtection");
    return;
  }
  if (paywalled || !protectionVerified) {
    statusLabel.textContent = t(paywalled ? "popupStatusTrialEndedActivate" : "uiStatusUnavailable");
    statusLabel.className = "status-text paused";
    if (headerEl) headerEl.classList.add("paused");
    updateProtectionSummary(false);
    return;
  }

  const message = currentEnabledState ? t("popupStatusProtectionActive") : t("popupStatusProtectionPaused");
  statusLabel.textContent = message;
  statusLabel.className = currentEnabledState ? "status-text active" : "status-text paused";
  statusLabel.style.color = "";

  if (headerEl) {
    headerEl.classList.toggle("paused", !currentEnabledState);
  }

  ensureToggleMarkup();

  updateProtectionSummary(currentEnabledState);
}

function updateProtectionSummary(enabled) {
  if (statsCardEl) {
    statsCardEl.classList.toggle("paused", !enabled);
  }

  if (safetyStatusEl) {
    safetyStatusEl.textContent = !protectionVerified && !paywalled
      ? t("uiStatusUnavailable") : enabled
      ? t("popupSafetyMessage")
      : t("popupStatusProtectionPaused");
  }

  if (metricLabelEls.length >= 3) {
    const messageKeys = enabled
      ? ["popupStatsAds", "popupStatsTrackers", "popupStatsScripts"]
      : ["expiredOverlayBullet1", "expiredOverlayBullet2", "expiredOverlayBullet3"];

    messageKeys.forEach((key, index) => {
      const message = t(key);
      if (metricLabelEls[index] && message && message !== key) {
        metricLabelEls[index].textContent = message;
      }
    });
  }
}

function appendEmptyFilterItem(text) {
  if (!filterPackListEl) {
    return;
  }
  const emptyItem = document.createElement("li");
  emptyItem.className = "filter-list-empty";
  emptyItem.textContent = text;
  filterPackListEl.appendChild(emptyItem);
}

function capitalize(value) {
  if (!value) {
    return "";
  }
  return value.charAt(0).toUpperCase() + value.slice(1);
}
