
import { accessEndMs } from "../js/entitlement-logic.js";

export function t(key, substitutions = []) {
  if (typeof substitutions !== "object" || substitutions === null) {
    substitutions = [substitutions];
  }
  if (!Array.isArray(substitutions)) {
    substitutions = Object.values(substitutions);
  }
  if (typeof chrome !== "undefined" && chrome.i18n && typeof chrome.i18n.getMessage === "function") {
    const result = chrome.i18n.getMessage(key, substitutions);
    if (result) {
      return result;
    }
  }
  if (Array.isArray(substitutions) && substitutions.length) {
    return `${key} ${substitutions.join(" ")}`;
  }
  return key;
}

export function pluralSuffix(count) {
  return Number(count) === 1 ? "" : "s";
}

export function formatTrialRemaining(ms, locale) {
  const unit = (value, name, unitDisplay = "short") => new Intl.NumberFormat(locale, {
    style: "unit", unit: name, unitDisplay, maximumFractionDigits: 0,
  }).format(value);
  const pair = (major, minor) => [major, minor].filter(Boolean).join(" ");
  if (ms >= 86400000) {
    const hours = Math.round(ms / 3600000);
    return pair(unit(Math.floor(hours / 24), "day", "long"),
      hours % 24 ? unit(hours % 24, "hour") : "");
  }
  const minutes = Math.max(1, Math.ceil(ms / 60000));
  if (minutes === 1440) return unit(1, "day", "long");
  return pair(minutes >= 60 ? unit(Math.floor(minutes / 60), "hour") : "",
    minutes % 60 ? unit(minutes % 60, "minute") : "");
}

export function trialStatusText(end, now) {
  if (!end) return t("subscriptionTrial", [t("uiSoon")]);
  if (end - now < 60000) return t("subscriptionTrialLastMinute");
  // Chrome falls back to the packaged English strings for unsupported
  // languages. Get the unit locale from the very same message catalog.
  const remaining = formatTrialRemaining(end - now, t("trialUnitLocale"));
  return t("subscriptionTrial", [remaining]);
}

// One timer per view for trial labels, paid dates and the final access
// deadline. The background still owns expiry and eligibility.
export function createTrialCountdown(element, win = window, onExpire) {
  let end, paidUntil, timer;
  const clear = () => {
    win.clearTimeout(timer);
    timer = undefined;
  };
  const update = () => {
    clear();
    if (end === undefined || !element) return;
    const now = win.Date.now();
    const left = end - now;
    // A suspended page can resume after the deadline without receiving
    // an entitlement broadcast. Consume this deadline before refreshing.
    if (onExpire && end > 0 && left <= 0) {
      end = undefined;
      onExpire();
      return;
    }
    if (paidUntil !== undefined) {
      // During grace the paid-through date is already in the past.
      const future = paidUntil > now;
      element.textContent = future
        ? t("subscriptionPaidUntil", [new Date(paidUntil).toLocaleDateString()])
        : t("subscriptionPaid");
      const next = future ? paidUntil : end;
      if (next > now) {
        timer = win.setTimeout(update, Math.min(next - now, 2147483647));
      } else {
        end = undefined;
      }
      return;
    }
    element.textContent = trialStatusText(end, now);
    if (!Number.isFinite(left)) return;
    if (left < 60000) {
      if (onExpire && left > 0) timer = win.setTimeout(update, left);
      return;
    }
    // Long durations round to the nearest hour. Below a day we round
    // up to whole minutes, then switch to the last-minute message.
    const threshold = left >= 86400000
      ? Math.max(86400000, (Math.round(left / 3600000) - 0.5) * 3600000)
      : (Math.ceil(left / 60000) - 1) * 60000;
    timer = win.setTimeout(update, left - Math.max(60000, threshold) + 1);
  };
  win.addEventListener("pagehide", clear);
  win.addEventListener("pageshow", update);
  win.addEventListener("focus", update);
  win.document.addEventListener("visibilitychange", () => {
    if (!win.document.hidden) update();
  });
  return status => {
    paidUntil = status?.status === "paid" ? Number(status.entitledUntilMs) || 0 : undefined;
    end = paidUntil !== undefined || status?.status === "trial" ? accessEndMs(status) : undefined;
    update();
  };
}
