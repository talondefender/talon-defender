import { createTrialCountdown, t } from "../shared/i18n.js";
import { isListedPublicSuffix } from "../js/site-key.js";
import { isInternalUnfilteredHostname } from "../js/breakage-policy.js";
import { ENTITLEMENT_STORAGE_KEY, readEntitlement } from "../js/entitlement.js";
import { computeEntitlementState } from "../js/entitlement-logic.js";
import {
  SUBSCRIBE_URL,
  SUPPORT_URL,
  RECOVER_LICENSE_URL,
  PRIVACY_URL,
  MANAGE_SUBSCRIPTION_URL,
  WHATS_NEW_URL,
  TERMS_URL
} from "../shared/links.js";
import { readSourceCodeInfo } from "../shared/source-code.js";
import {
  GLOBAL_PAUSE_SNAPSHOT_KEY,
  parsePauseSnapshotRecord,
  mergeFilteringModeChanges,
  normalizeFilteringModeState,
  createRulesetToggleDelta,
  createSerializedActionQueue,
  formatRulesetApplyError,
  getRulesetToggleState,
  normalizeEnabledRulesets,
} from "./ruleset-toggle-state.js";

const MODE_NONE = 0;
const OPTIONS_BROADCAST_CHANNEL = "uBOL";

const allowlistForm = document.getElementById("allowlistForm");
const allowlistInput = document.getElementById("allowlistInput");
const allowlistAddButton = document.getElementById("allowlistAdd");
const allowlistConfirm = document.getElementById("allowlistConfirm");
const allowlistListEl = document.getElementById("allowlistList");
const allowlistEmptyEl = document.getElementById("allowlistEmpty");
const allowlistPausedEl = document.getElementById("allowlistPaused");

const subscriptionStatusEl = document.getElementById("subscriptionStatus");
const updateTrialCountdown = createTrialCountdown(subscriptionStatusEl, window, refreshProtection);
const subscriptionSubstatusEl = document.getElementById("subscriptionSubstatus");
const licenseLockedEl = document.getElementById("licenseLocked");
const licenseKeyLockedEl = document.getElementById("licenseKeyLocked");
const licenseRevealButton = document.getElementById("licenseRevealButton");
const licenseFormEl = document.getElementById("licenseForm");
const licenseKeyEl = document.getElementById("licenseKey");
const licenseActivateButton = document.getElementById("licenseActivate");
const licenseStatusEl = document.getElementById("licenseStatus");
const useThisDeviceButton = document.getElementById("useThisDeviceButton");
const subscribeNowButton = document.getElementById("subscribeNow");
const showLicenseEntryButton = document.getElementById("showLicenseEntry");
const recoverLicenseLink = document.getElementById("recoverLicenseLink");
const licenseKeyHintEl = document.querySelector(".subscription-key-hint");
const filterListsHintEl = document.getElementById("filterListsHint");
const footerSupportLink = document.getElementById("footerSupport");
const footerManageLink = document.getElementById("footerManage");
const footerWhatsNewLink = document.getElementById("footerWhatsNew");
const footerPrivacyLink = document.getElementById("footerPrivacy");
const footerTermsLink = document.getElementById("footerTerms");
const footerSourceCodeLink = document.getElementById("footerSourceCode");
const footerAttributionsLink = document.getElementById("footerAttributions");
const footerRemoveLicenseLink = document.getElementById("footerRemoveLicense");
const ATTRIBUTIONS_URL =
  typeof chrome !== "undefined" && chrome.runtime?.getURL
    ? chrome.runtime.getURL("options/attributions.html")
    : "options/attributions.html";
const LICENSE_RUNTIME_MESSAGE_TIMEOUT_MS = 12000;

const EXTRA_PROTECTION_RULESETS = [
  // The overlay-annoyance pack is owned exclusively by the Pop-ups control below.
  "annoyances-ai",
  "annoyances-cookies",
  "annoyances-social",
  "annoyances-widgets",
  "annoyances-others",
  "annoyances-notifications"
];

const FILTER_TOGGLES = [
  {
    checkbox: document.getElementById("filterEasyList"),
    statusEl: document.getElementById("filterEasyListStatus"),
    rulesets: ["ublock-filters", "easylist"],
    labelKey: "optionsFilterEasyListLabel"
  },
  {
    checkbox: document.getElementById("filterEasyPrivacy"),
    statusEl: document.getElementById("filterEasyPrivacyStatus"),
    rulesets: ["easyprivacy", "talon-privacy"],
    labelKey: "optionsFilterEasyPrivacyLabel"
  },
  {
    checkbox: document.getElementById("filterFanboyAnnoyance"),
    statusEl: document.getElementById("filterFanboyAnnoyanceStatus"),
    rulesets: ["annoyances-overlays"],
    labelKey: "optionsFilterAnnoyancesLabel"
  },
  {
    checkbox: document.getElementById("filterExtraProtection"),
    statusEl: document.getElementById("filterExtraProtectionStatus"),
    rulesets: EXTRA_PROTECTION_RULESETS,
    labelKey: "optionsFilterExtraProtectionLabel"
  },
  {
    checkbox: document.getElementById("filterSecurity"),
    statusEl: document.getElementById("filterSecurityStatus"),
    rulesets: ["ublock-badware", "urlhaus-full"],
    labelKey: "optionsFilterSecurityLabel"
  }
];

let enabledRulesets = null;
let entitlementStatus = null;
let paywalled = false;
let licenseEntryVisible = false;
let licenseKeyRevealed = false;
let storedLicenseKey = "";
let runtimeStateChannel = null;
let rulesetsLoaded = false;
let rulesetRuntimeVerified = false;
let entitlementLoaded = false;
let entitlementRead = 0;
let rulesetRead = 0;
let pendingRulesetMutations = 0;
let pendingAllowlistMutations = 0;
let allowlistRead = 0;
let allowlistState = null;
let rulesetConfigRevision = null;
const rulesetMutationQueue = createSerializedActionQueue();
const allowlistMutationQueue = createSerializedActionQueue();

init().catch((error) => console.error("Options init failed", error));

async function sendRuntimeMessageWithTimeout(message, {
  timeoutMs = LICENSE_RUNTIME_MESSAGE_TIMEOUT_MS
} = {}) {
  let timeoutId = null;
  try {
    return await Promise.race([
      Promise.resolve().then(() => chrome.runtime.sendMessage(message)),
      new Promise((_, reject) => {
        timeoutId = self.setTimeout(() => {
          reject(new Error(`runtime message timeout: ${message?.what || "unknown"}`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timeoutId !== null) {
      self.clearTimeout(timeoutId);
    }
  }
}

function maskLicenseKey(value) {
  const raw = String(value || "").trim().toUpperCase();
  if (!raw) return "";
  const parts = raw.split("-").filter(Boolean);
  if (parts.length >= 3) {
    const first = parts[0];
    const last = parts[parts.length - 1];
    const middle = parts.slice(1, -1).map(() => "XXXX");
    return [first, ...middle, last].join("-");
  }
  if (raw.length <= 8) return raw;
  return `${raw.slice(0, 4)}-XXXX-${raw.slice(-4)}`;
}

function updateLockedKeyDisplay() {
  if (!licenseKeyLockedEl || !licenseRevealButton) {
    return;
  }
  if (!storedLicenseKey) {
    licenseKeyLockedEl.value = "";
    licenseRevealButton.hidden = true;
    return;
  }
  licenseKeyLockedEl.value = licenseKeyRevealed
    ? storedLicenseKey
    : maskLicenseKey(storedLicenseKey);
  licenseRevealButton.hidden = false;
  licenseRevealButton.textContent = licenseKeyRevealed
    ? t("licenseHideButton")
    : t("licenseRevealButton");
}

async function init() {
  setDocumentLanguage();
  wireLicense();
  wireSubscriptionLinks();
  wireFooterLinks();
  wireRuntimeStateUpdates();
  wireCoreFilters();
  wireAllowlist();
  const rulesetsPromise = refreshRulesets();
  const allowlistPromise = refreshAllowlist();
  await Promise.all([refreshEntitlement(), rulesetsPromise, allowlistPromise]);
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

function canonicalizeLicenseKeyInput(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return "";
  }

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

function renderEntitlementStatus(status) {
  if (!subscriptionStatusEl) {
    return;
  }
  if (subscriptionSubstatusEl) {
    subscriptionSubstatusEl.hidden = true;
  }
  updateTrialCountdown(status);
  const state = status?.status;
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
  if (state !== "expired") {
    subscriptionStatusEl.textContent = t("uiStatusUnavailable");
    return;
  }
  const errMessage = typeof status?.lastErrorMessage === "string" ? status.lastErrorMessage.trim() : "";
  const errCode = typeof status?.lastErrorCode === "string" ? status.lastErrorCode.trim() : "";
  const errText = errMessage || errCode;
  subscriptionStatusEl.textContent = errText
    ? t("subscriptionExpiredWithError", [errText])
    : t("subscriptionExpired");
}

async function refreshEntitlement(nextStatus = null) {
  const read = ++entitlementRead;
  if (!nextStatus?.status) {
    nextStatus = await sendRuntimeMessageWithTimeout({ what: "getEntitlementStatus" }).catch(() => null);
  }
  if (read !== entitlementRead) return;
  entitlementStatus = nextStatus;
  entitlementLoaded = true;
  paywalled = !["trial", "paid"].includes(entitlementStatus?.status);
  if (paywalled) rulesetRuntimeVerified = false;
  renderEntitlementStatus(entitlementStatus);
  setPaywalledUI(paywalled);
  renderCoreFilterStatus();
  filterListsHintEl.textContent = t(entitlementStatus?.status === "expired" ? "optionsFilterListsPausedHint" : "optionsFilterListsHint");
  const isPaid = entitlementStatus?.status === "paid";
  const canReplaceDevice = !isPaid &&
    entitlementStatus?.licenseKeyPresent &&
    entitlementStatus?.lastErrorCode === "MAX_DEVICES" &&
    entitlementStatus?.lastErrorAction === "USE_THIS_DEVICE";
  if (licenseLockedEl && licenseKeyLockedEl) {
    if (isPaid) {
      const stored = await readEntitlement();
      if (read !== entitlementRead) return;
      storedLicenseKey = typeof stored?.licenseKey === "string" ? stored.licenseKey.trim() : "";
      licenseKeyRevealed = false;
      updateLockedKeyDisplay();
      licenseLockedEl.hidden = storedLicenseKey === "";
    } else {
      licenseLockedEl.hidden = true;
      storedLicenseKey = "";
      licenseKeyRevealed = false;
      updateLockedKeyDisplay();
    }
  }
  if (subscribeNowButton) {
    subscribeNowButton.style.display = isPaid ? "none" : "";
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
  if (isPaid) {
    licenseEntryVisible = false;
  }
  setLicenseEntryVisible(licenseEntryVisible && !isPaid);
}

function setPaywalledUI(isPaywalled) {
  const controls = document.querySelectorAll("input,textarea,select,button");
  controls.forEach((el) => {
    el.disabled = Boolean(isPaywalled);
  });
  if (licenseKeyEl) {
    licenseKeyEl.disabled = false;
  }
  if (licenseActivateButton) {
    licenseActivateButton.disabled = false;
  }
  if (subscribeNowButton) {
    subscribeNowButton.disabled = false;
  }
  if (showLicenseEntryButton) {
    showLicenseEntryButton.disabled = false;
  }
  if (recoverLicenseLink) {
    recoverLicenseLink.disabled = false;
  }
  if (useThisDeviceButton) {
    useThisDeviceButton.disabled = false;
  }
  renderAllowlistMutationState();
}

function setLicenseEntryVisible(visible, { focus = false } = {}) {
  if (licenseFormEl) {
    licenseFormEl.hidden = !visible;
  }
  if (licenseKeyHintEl) {
    licenseKeyHintEl.hidden = !visible;
  }
  if (licenseStatusEl) {
    licenseStatusEl.hidden = !visible;
  }
  if (visible && focus && licenseKeyEl) {
    licenseKeyEl.focus();
    licenseKeyEl.select();
  }
}

function wireLicense() {
  if (!licenseFormEl) {
    return;
  }
  bindLicenseKeyFormatter(licenseKeyEl);
  licenseFormEl.addEventListener("submit", async (event) => {
    event.preventDefault();
    await activateLicense();
  });
  if (useThisDeviceButton) {
    useThisDeviceButton.addEventListener("click", async () => {
      useThisDeviceButton.disabled = true;
      if (licenseStatusEl) {
        licenseStatusEl.textContent = t("licenseStatusUsingThisDevice");
        licenseStatusEl.hidden = false;
      }
      let nextStatus = null;
      let replaceError = null;
      try {
        nextStatus = await sendRuntimeMessageWithTimeout({ what: "replaceDevice" });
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
}

function wireSubscriptionLinks() {
  if (subscribeNowButton) {
    subscribeNowButton.addEventListener("click", () => {
      chrome.runtime.sendMessage({ what: "gotoURL", url: SUBSCRIBE_URL, type: "tab" });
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
      chrome.runtime.sendMessage({ what: "gotoURL", url: RECOVER_LICENSE_URL, type: "tab" });
    });
  }
  if (licenseRevealButton) {
    licenseRevealButton.addEventListener("click", () => {
      licenseKeyRevealed = !licenseKeyRevealed;
      updateLockedKeyDisplay();
    });
  }
}

function wireFooterLink(element, url) {
  if (!element) {
    return;
  }
  element.setAttribute("href", url);
  element.addEventListener("click", (event) => {
    event.preventDefault();
    chrome.runtime.sendMessage({ what: "gotoURL", url, type: "tab" });
  });
}

function wireFooterLinks() {
  wireFooterLink(footerSupportLink, SUPPORT_URL);
  wireFooterLink(footerManageLink, MANAGE_SUBSCRIPTION_URL);
  wireFooterLink(footerWhatsNewLink, WHATS_NEW_URL);
  wireFooterLink(footerPrivacyLink, PRIVACY_URL);
  wireFooterLink(footerTermsLink, TERMS_URL);
  wireFooterLink(footerAttributionsLink, ATTRIBUTIONS_URL);
  wireSourceCodeLink();
  wireFooterRemoveLicense();
}

async function wireSourceCodeLink() {
  if (!footerSourceCodeLink) {
    return;
  }
  const info = await readSourceCodeInfo();
  const url = typeof info?.sourceCodeUrl === "string" ? info.sourceCodeUrl : "";
  if (!url) {
    return;
  }
  const version = typeof info?.version === "string" ? info.version.trim() : "";
  footerSourceCodeLink.textContent = version
    ? `Source code for this version (v${version})`
    : "Source code for this version";
  wireFooterLink(footerSourceCodeLink, url);
}

function wireFooterRemoveLicense() {
  if (!footerRemoveLicenseLink) {
    return;
  }
  footerRemoveLicenseLink.setAttribute("href", "#");
  footerRemoveLicenseLink.addEventListener("click", async (event) => {
    event.preventDefault();
    const confirmed = window.confirm(t("footerRemoveLicenseConfirm"));
    if (!confirmed) {
      return;
    }
    let nextStatus = null;
    let clearError = null;
    try {
      nextStatus = await sendRuntimeMessageWithTimeout({ what: "clearLicenseKey" });
      if (nextStatus?.error) {
        throw new Error(String(nextStatus.error));
      }
    } catch (error) {
      clearError = error;
    }
    if (licenseKeyEl) {
      licenseKeyEl.value = "";
    }
    await refreshEntitlement(nextStatus);
    if (licenseStatusEl) {
      licenseStatusEl.textContent = t("licenseStatusRemoved");
    }
    if (clearError) {
      console.error("Failed to clear license", clearError);
    }
  });
}

async function activateLicense() {
  setLicenseEntryVisible(true);
  const key = canonicalizeLicenseKeyInput(licenseKeyEl?.value || "");
  if (!key) {
    if (licenseStatusEl) {
      licenseStatusEl.textContent = t("licenseStatusEnterKey");
    }
    return;
  }

  if (licenseStatusEl) {
    licenseStatusEl.textContent = t("licenseStatusActivating");
  }

  let nextStatus = null;
  let activationError = null;
  try {
    nextStatus = await sendRuntimeMessageWithTimeout({ what: "setLicenseKey", licenseKey: key });
    if (nextStatus?.error) {
      throw new Error(String(nextStatus.error));
    }
  } catch (error) {
    activationError = error;
  }

  await refreshEntitlement(nextStatus);
  const isPaid = entitlementStatus?.status === "paid";
  if (isPaid) {
    if (licenseStatusEl) {
      licenseStatusEl.textContent = t("licenseStatusActivated");
    }
    // Reload to re-enable the full settings surface cleanly.
    self.location.reload();
    return;
  }

  if (licenseStatusEl) {
    if (entitlementStatus?.lastErrorCode === "MAX_DEVICES") {
      licenseStatusEl.textContent = t("licenseStatusUseThisDevice");
      if (useThisDeviceButton) {
        useThisDeviceButton.hidden = false;
      }
    } else if (entitlementStatus?.licenseKeyPresent) {
      licenseStatusEl.textContent = t("licenseStatusVerifyLater");
    } else {
      licenseStatusEl.textContent = activationError
        ? t("licenseStatusActivationFailed")
        : t("licenseStatusActivationRequired");
    }
  }
  if (activationError) {
    console.error("Activation failed", activationError);
  }
}

function wireCoreFilters() {
  FILTER_TOGGLES.forEach((entry) => {
    if (!entry.checkbox) return;
    entry.checkbox.addEventListener("change", async (event) => {
      const enabled = Boolean(event.target.checked);
      pendingRulesetMutations += 1;
      renderCoreFilterStatus();
      try {
        await rulesetMutationQueue.enqueue(() =>
          setRulesetsEnabled(entry.rulesets, enabled)
        );
      } catch (error) {
        console.error(`Failed to toggle ${t(entry.labelKey)}`, error);
        await refreshRulesets();
      } finally {
        pendingRulesetMutations -= 1;
        renderCoreFilterStatus();
      }
    });
  });
}

// Keep deadline checks and worker events on the same revision-guarded read.
function refreshProtection(status) {
  refreshEntitlement(status).then(refreshRulesets).catch(error => console.error("Failed to refresh protection status", error));
}

function wireRuntimeStateUpdates() {
  if (runtimeStateChannel !== null) {
    return;
  }
  const accessChanged = (previous, next) =>
    previous?.status !== next.status ||
    (next.status === "trial" && previous.trialEndMs !== next.trialEndMs) ||
    (next.status === "paid" && (previous.entitledUntilMs !== next.entitledUntilMs ||
      previous.graceUntilMs !== next.graceUntilMs));
  // Reading the entitlement in another tab can reconcile expiry without a broadcast.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "managed" || (area === "local" &&
        (changes.filteringModeDetails || changes[GLOBAL_PAUSE_SNAPSHOT_KEY]))) {
      void refreshAllowlist();
    }
    const change = changes[ENTITLEMENT_STORAGE_KEY];
    if (area !== "local" || !change) return;
    const next = computeEntitlementState(change.newValue || {});
    const previous = computeEntitlementState(change.oldValue || {});
    if (accessChanged(previous, next)) refreshProtection(next);
  });
  try {
    runtimeStateChannel = new BroadcastChannel(OPTIONS_BROADCAST_CHANNEL);
    runtimeStateChannel.onmessage = (event) => {
      const message = event?.data;
      if (!(message instanceof Object)) {
        return;
      }
      if (message.filteringModeDetails) void refreshAllowlist();
      if (message.entitlement?.status && accessChanged(entitlementStatus, message.entitlement)) {
        refreshProtection(message.entitlement);
      }
      const hasLists = Array.isArray(message.enabledRulesets);
      const hasVerification = typeof message.runtimeVerified === "boolean";
      if (hasLists || hasVerification) {
        if (!enabledRulesets && (!hasLists || !hasVerification)) {
          void refreshRulesets();
          return;
        }
        // A live update takes precedence over a snapshot requested earlier.
        ++rulesetRead;
      }
      if (Array.isArray(message.enabledRulesets)) {
        rulesetsLoaded = true;
        enabledRulesets = new Set(normalizeEnabledRulesets(message.enabledRulesets));
        const nextRevision = normalizeConfigRevision(message.configRevision);
        if (nextRevision !== null) {
          rulesetConfigRevision = nextRevision;
        }
      }
      if (typeof message.runtimeVerified === "boolean") {
        rulesetRuntimeVerified = message.runtimeVerified;
      }
      if (
        Array.isArray(message.enabledRulesets) ||
        typeof message.runtimeVerified === "boolean"
      ) {
        renderCoreFilterStatus();
      }
    };
  } catch (error) {
    console.warn("Options runtime state channel unavailable", error);
  }
}

function updateAllowlistPreview() {
  allowlistConfirm.hidden = true;
  allowlistConfirm.value = "";
  allowlistInput.setCustomValidity("");
  const preview = document.getElementById("allowlistPreview");
  if (!preview) return;
  const value = allowlistInput.value.trim();
  const host = normalizeHostname(value);
  const show = host && host !== value && !isListedPublicSuffix(host) && !isInternalUnfilteredHostname(host);
  preview.textContent = show ? host : "";
  preview.hidden = !show;
}

function wireAllowlist() {
  allowlistInput?.addEventListener("input", updateAllowlistPreview);
  allowlistConfirm.addEventListener("click", event => {
    if (!allowlistConfirm.hidden && allowlistConfirm.value) {
      void handleAllowlistSubmit(event, allowlistConfirm.value);
    }
  });
  window.addEventListener("focus", refreshAllowlist);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void refreshAllowlist();
  });
  if (allowlistForm) {
    allowlistForm.addEventListener("submit", handleAllowlistSubmit);
  }
  if (allowlistListEl) {
    allowlistListEl.addEventListener("click", async (event) => {
      const button = event.target.closest(".allowlist-remove");
      if (!button || button.disabled) return;
      const hostname = button.getAttribute("data-hostname");
      if (!hostname) return;
      await handleAllowlistRemove(hostname, button);
    });
  }
}

async function refreshRulesets() {
  const read = ++rulesetRead;
  // Keep known choices visible while a newer snapshot is being read.
  if (!rulesetsLoaded) renderCoreFilterStatus();
  try {
    let enabled = null;
    const snapshot = await sendRuntimeMessageWithTimeout(
      { what: "getOptionsPageData" },
      { timeoutMs: 4000 }
    ).catch(() => null);
    if (read !== rulesetRead) return;
    if (Array.isArray(snapshot?.enabledRulesets)) {
      enabled = snapshot.enabledRulesets;
      rulesetRuntimeVerified = snapshot.runtimeVerified === true;
      rulesetConfigRevision = normalizeConfigRevision(snapshot.configRevision);
    }
    if (Array.isArray(enabled) === false) {
      enabled = await sendRuntimeMessageWithTimeout(
        { what: "getEnabledRulesets" },
        { timeoutMs: 4000 }
      );
      if (read !== rulesetRead) return;
      rulesetConfigRevision = null;
      rulesetRuntimeVerified = false;
    }
    enabledRulesets = Array.isArray(enabled) ? new Set(normalizeEnabledRulesets(enabled)) : null;
  } catch (error) {
    if (read !== rulesetRead) return;
    console.error("Failed to load ruleset state", error);
    enabledRulesets = null;
    rulesetRuntimeVerified = false;
    rulesetConfigRevision = null;
  }
  rulesetsLoaded = true;
  renderCoreFilterStatus();
}

function getToggleActivityState(entry) {
  return getRulesetToggleState(Array.from(enabledRulesets || []), entry.rulesets);
}

function renderCoreFilterStatus() {
  FILTER_TOGGLES.forEach((entry) => {
    if (!entry.checkbox) return;
    if (!rulesetsLoaded || !entitlementLoaded) {
      entry.checkbox.checked = false;
      entry.checkbox.indeterminate = true;
      entry.checkbox.disabled = true;
      if (entry.statusEl) {
        entry.statusEl.textContent = t("uiLoading");
        entry.statusEl.className = "toggle-status muted";
      }
      return;
    }
    const { allEnabled, anyEnabled, partial } = getToggleActivityState(entry);
    entry.checkbox.checked = allEnabled;
    entry.checkbox.indeterminate = partial || enabledRulesets === null;
    entry.checkbox.disabled =
      enabledRulesets === null ||
      paywalled ||
      rulesetRuntimeVerified === false ||
      pendingRulesetMutations !== 0;
    if (entry.statusEl) {
      let stateKey = "uiDisabled";
      let stateClass = "muted";
      if (enabledRulesets !== null && entitlementStatus?.status === "expired") {
        if (anyEnabled) stateKey = "popupStatusProtectionPaused";
      } else if (!rulesetRuntimeVerified || paywalled || enabledRulesets === null) {
        stateKey = "uiStatusUnavailable";
        stateClass = "warn";
      } else if (partial) {
        stateKey = "uiPartial";
        stateClass = "warn";
      } else if (allEnabled) {
        stateKey = "uiActive";
        stateClass = "ok";
      }
      entry.statusEl.textContent = t(stateKey);
      entry.statusEl.className = `toggle-status ${stateClass}`;
    }
  });
}

async function setRulesetsEnabled(ids, enabled) {
  const delta = createRulesetToggleDelta(ids, enabled);
  let result = await applyRulesetDelta(delta);
  if (result?.error === "stale_ruleset_revision") {
    updateRulesetStateFromResponse(result);
    result = await applyRulesetDelta(delta);
  }
  updateRulesetStateFromResponse(result);
  if (result?.error) {
    throw new Error(formatRulesetApplyError(result));
  }
  if (Array.isArray(result?.enabledRulesets)) {
    renderCoreFilterStatus();
    return;
  }
  await refreshRulesets();
}

function normalizeConfigRevision(value) {
  const revision = Number(value);
  return Number.isSafeInteger(revision) && revision >= 0 ? revision : null;
}

function updateRulesetStateFromResponse(result) {
  if (Array.isArray(result?.enabledRulesets)) {
    enabledRulesets = new Set(normalizeEnabledRulesets(result.enabledRulesets));
  }
  const revision = normalizeConfigRevision(result?.configRevision);
  if (revision !== null) {
    rulesetConfigRevision = revision;
  }
  if (typeof result?.runtimeVerified === "boolean") {
    rulesetRuntimeVerified = result.runtimeVerified;
  }
}

async function applyRulesetDelta(delta) {
  const request = {
    what: "applyRulesets",
    enableRulesetIds: delta.enableRulesets,
    disableRulesetIds: delta.disableRulesets,
  };
  if (rulesetConfigRevision !== null) {
    request.expectedRevision = rulesetConfigRevision;
  }
  return chrome.runtime.sendMessage(request);
}

async function refreshAllowlist() {
  if (!allowlistListEl || !allowlistEmptyEl) {
    return;
  }

  const read = ++allowlistRead;
  try {
    const state = normalizeFilteringModeState(
      await chrome.runtime.sendMessage({ what: "getFilteringModeDetails" })
    );
    if (!state) throw new Error("Invalid filtering mode state");
    const paused = state.modes.none.includes("all-urls");
    let shown = state.modes;
    if (paused) {
      const stored = await chrome.storage.local.get(GLOBAL_PAUSE_SNAPSHOT_KEY);
      const record = parsePauseSnapshotRecord(stored[GLOBAL_PAUSE_SNAPSHOT_KEY]);
      if (record) shown = mergeFilteringModeChanges(record.modes, record.pausedModes, state.modes);
    }
    if (read !== allowlistRead) return;
    const entries = shown.none.filter(hn => hn !== "all-urls").sort();
    const previous = allowlistState;
    allowlistState = { ...state, entries, paused };
    allowlistPausedEl.hidden = !paused;
    // Keep focus on a button if a background refresh did not change its list.
    if (previous?.configRevision === state.configRevision &&
        previous.entries.length === entries.length &&
        entries.every((entry, i) => entry === previous.entries[i])) {
      renderAllowlistMutationState();
      return;
    }
    renderAllowlist(entries);
  } catch (error) {
    if (read !== allowlistRead) return;
    console.error("Failed to load allowlist", error);
    allowlistState = null;
    renderAllowlistMutationState();
  }
}

function renderAllowlist(entries = []) {
  if (!allowlistListEl || !allowlistEmptyEl) {
    return;
  }
  allowlistListEl.innerHTML = "";
  if (!entries.length) {
    allowlistEmptyEl.hidden = false;
    renderAllowlistMutationState();
    return;
  }
  allowlistEmptyEl.hidden = true;
  entries.forEach((hostname) => {
    const item = document.createElement("li");
    item.className = "allowlist-item";

    const hostLine = document.createElement("div");
    hostLine.className = "allowlist-host";
    hostLine.textContent = hostname;

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "secondary-button small allowlist-remove";
    removeButton.textContent = t("uiRemove");
    removeButton.setAttribute("data-hostname", hostname);
    removeButton.dataset.revision = String(allowlistState.configRevision);

    item.appendChild(hostLine);
    item.appendChild(removeButton);
    allowlistListEl.appendChild(item);
  });
  renderAllowlistMutationState();
}

function renderAllowlistMutationState() {
  const disabled = !entitlementLoaded || paywalled || !allowlistState ||
    allowlistState.paused || pendingAllowlistMutations !== 0;
  if (allowlistInput) {
    allowlistInput.disabled = disabled;
  }
  if (allowlistAddButton) {
    allowlistAddButton.disabled = disabled;
    allowlistConfirm.disabled = disabled;
  }
  if (allowlistListEl) {
    allowlistListEl.querySelectorAll(".allowlist-remove").forEach((button) => {
      button.disabled = disabled;
    });
  }
}

async function runAllowlistMutation(action) {
  pendingAllowlistMutations += 1;
  renderAllowlistMutationState();
  try {
    return await allowlistMutationQueue.enqueue(action);
  } finally {
    pendingAllowlistMutations -= 1;
    renderAllowlistMutationState();
  }
}

async function handleAllowlistSubmit(event, confirmedHost) {
  event.preventDefault();
  const state = allowlistState;
  if (!allowlistInput || allowlistInput.disabled || !state || state.paused) {
    return;
  }
  const hostname = normalizeHostname(allowlistInput.value, !!confirmedHost);
  if (confirmedHost && hostname !== confirmedHost) {
    updateAllowlistPreview();
    return;
  }
  if (!hostname || isListedPublicSuffix(hostname) || isInternalUnfilteredHostname(hostname)) {
    const message = hostname && isInternalUnfilteredHostname(hostname)
      ? "popupSiteExcluded" : "optionsSiteRequired";
    allowlistInput.setCustomValidity(t(message));
    // A filename can also be a domain. Keep the original text and require
    // a separate, explicit choice of the validated first site.
    const first = !hostname && normalizeHostname(allowlistInput.value, true);
    if (first && !isListedPublicSuffix(first) && !isInternalUnfilteredHostname(first)) {
      allowlistConfirm.value = first;
      allowlistConfirm.textContent = t("optionsAllowOnlyHost", [first]);
      allowlistConfirm.hidden = false;
      allowlistConfirm.focus();
      return;
    }
    allowlistInput.reportValidity();
    return;
  }
  await runAllowlistMutation(async () => {
    try {
      const result = await chrome.runtime.sendMessage({
        what: "setFilteringMode",
        hostname,
        expectedRevision: state.configRevision,
        level: MODE_NONE
      });
      if (result === MODE_NONE) {
        allowlistInput.value = "";
        updateAllowlistPreview();
      } else if (result?.error && result.error !== "stale_filtering_mode_revision") {
        throw new Error(String(result.error));
      }
    } catch (error) {
      console.error("Failed to add allowlisted site", error);
    } finally {
      await refreshAllowlist();
    }
  });
}

async function handleAllowlistRemove(hostname, button) {
  const state = allowlistState;
  if (!state || state.paused || button.disabled || !state.entries.includes(hostname) ||
      button.dataset.revision !== String(state.configRevision)) {
    await refreshAllowlist();
    return;
  }
  await runAllowlistMutation(async () => {
    if (button) {
      button.textContent = t("uiRemoving");
    }
    try {
      // Never ask the single-site setter to remove an inherited exception.
      // Submit the exact displayed change once, without retrying a stale edit.
      const result = await chrome.runtime.sendMessage({
        what: "setFilteringModeDetails",
        expectedRevision: state.configRevision,
        modes: { ...state.modes, none: state.modes.none.filter(hn => hn !== hostname) }
      });
      if (result?.error && result.error !== "stale_filtering_mode_revision") {
        throw new Error(String(result.error));
      }
    } catch (error) {
      console.error("Failed to remove allowlisted site", error);
    } finally {
      await refreshAllowlist();
      if (button) {
        button.textContent = t("uiRemove");
      }
    }
  });
}

function normalizeHostname(value, confirmed = false) {
  if (!value) {
    return null;
  }
  let candidate = value.trim();
  if (!candidate) {
    return null;
  }
  // The text field can strip newlines on paste. Reject a second address
  // before URL parsing silently treats it as part of the first site's path.
  // Keep single URLs with ordinary punctuation or a nested redirect parameter.
  const path = candidate.split(/[?#]/, 1)[0];
  if (/[\s,;]https?:\/\//i.test(candidate) || /\/https?:\/\//i.test(path) ||
      /[\r\n\t\\]/.test(candidate)) return null;
  // Punctuation in a query or fragment is common in redirect links.
  // A separate site after whitespace still needs an explicit choice.
  const tokens = confirmed ? [] : [
    ...path.split(/[\s,;]+/).slice(1),
    ...candidate.slice(path.length).split(/\s+/).slice(1),
  ];
  for (const token of tokens) {
    if (!token || !/[.\[:\u3002\uff0e\uff61]/.test(token)) continue;
    let host;
    try { host = new URL('https://' + token).hostname.replace(/\.+$/, ''); }
    catch { continue; }
    if (host.startsWith('[') || /^\d+\.\d+\.\d+\.\d+$/.test(host) ||
        (host.includes('.') && isListedPublicSuffix(host.split('.').pop()))) return null;
  }
  if (!/^https?:\/\/[^/?#\s]/i.test(candidate)) {
    // A scheme with a missing slash must never become an intranet host.
    // A numeric port after a bare hostname is valid, including on localhost.
    if (/^[a-z][a-z0-9+.-]*:/i.test(candidate) &&
        !/^[a-z][a-z0-9+.-]*:\d+(?:[/?#]|$)/i.test(candidate)) return null;
    candidate = `https://${candidate}`;
  }
  try {
    const url = new URL(candidate);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    // A single DNS root dot is valid. Multiple dots can match a different
    // browser rule than the bare hostname shown in Allowed Sites.
    if (url.hostname.endsWith("..")) return null;
    const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    // URL accepts some list separators as literal hostname characters.
    // Preserve parsed IPv6 addresses and single-label local names.
    if (!hostname.startsWith("[") && /[^a-z0-9._-]/.test(hostname)) return null;
    // The worker reserves all-urls and * for the global switch. Chromium
    // can also serialize a wildcard in the hostname as %2a.
    if (hostname === "all-urls" || /[*%]/.test(hostname) || hostname.length > 253 ||
        hostname.split(".").some(label => !label || label.length > 63)) return null;
    return hostname || null;
  } catch (_error) {
    return null;
  }
}
