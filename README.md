# Talon Defender Extension

This workspace is the browser extension repo and the only Talon Defender workspace that is safe to publish publicly.

Public GitHub repo:
- `https://github.com/talondefender/talon-defender`

It owns:
- MV3 extension runtime code
- extension assets, locales, and bundled rulesets
- extension tests
- Chrome and Edge packaging and validation
- GPL and source-release handoff files
- public-safe documentation for the extension

It does not own:
- website pages or website deploy logic
- backend routes, Stripe, email, or Firestore logic
- nginx, VM, or Cloud Run operations
- private tracking control docs
- business or support operations material

Current product summary:
- Pausing and resuming protection preserves allowed sites. If turning protection back on would remove a parent domain exception, Talon Defender names that domain and asks first, even during a global pause.
- Allowed Sites accepts a single hostname or HTTP or HTTPS address. Settings previews the hostname when an address needs shortening or normalization. If a filename or trailing text looks like a second domain, you can edit the address or confirm the exact hostname separately. It rejects malformed scheme prefixes, common pasted lists of addresses and public suffixes such as `com` and `co.uk`. The popup treats a final dot as part of the same address and identifies sites that Talon Defender always allows.
- Settings shows saved sites during a global pause. Resume protection to edit the list. Adding a URL keeps the entered hostname, including a leading `www.`. IPv6 exceptions match the exact address. Open Settings tabs refresh when the list changes.
- The popup waits for confirmation before showing protection as active. A longer wait shows a checking message. A failed check or timeout shows an unavailable status. Automatic YouTube skips keep keyboard focus in search fields and comments.
- On an extension update, open YouTube tabs can reconnect their ad controls without reloading the video. The current site settings, subscription and daily allowance still apply.
- When YouTube rebuilds both the player and video during the same watch session, Talon Defender checks for fresh ad evidence. The daily offer checks ad positions across the player. Wording and accessibility label changes alone cannot establish a new ad. A fresh native Skip control can qualify after a media change and a countdown reset. The optional automatic review invitation waits through a short gap when the ad count is unknown.
- On watch pages, an early ad indicator alone cannot speed up the movie already playing. The daily offer waits for the ad. If the ad starts first, Talon Defender checks its position and countdown when the label appears. A second ad can reuse an unnumbered badge while its Skip button loads.
- “Hide this ad” uses the store layout. The button sits at the right of the ad area’s control row. On a sticky banner, the row can scroll away while the ad stays visible. Transparent placements and editable regions stay clear. Hiding the last ad in a shared area also removes its dedicated space. Publisher stories and controls remain available.
- When a site refreshes a banner, Talon Defender adjusts the space for the new ad height. If several ads share a label, each button hides the ad directly beneath it.
- When switching videos directly between ads, a shorter new countdown can qualify the daily offer once the new ad and its own Skip button are confirmed. The viewer still has to click.
- The popup and Settings update trial time and paid dates while open. Trial units follow the language of the message, including the English fallback. During grace, both views show that the license is active without listing a past date as the next billing date.
- After the trial expires, Talon Defender centers “Skip Ad for Free” and “Skip Unlimited Ads” in the YouTube watch player while your daily skip is available. If the ad is still loading, press the free button once. Talon Defender waits up to eight seconds for the ad or YouTube’s Skip button. If it cannot confirm the ad, the button returns and your daily skip stays available. One successful skip covers the current break, including a second ad. Later ads show “Restore Talon Defender”. Closing a banner hides it for the current break.
- Talon Defender checks the visible ad countdown when an ad and the video share a stream. An ignored Skip click followed by an ordinary ad ending leaves the free skip available. A successful jump past the last part of an ad can count once playback resumes. Closing the offer or the daily limit notice keeps it hidden through a short gap between paired ads or a rebuild of the player around the same ad.
- Hiding a sponsored recommendation keeps neighboring stories, links and buttons available, including stories added later.
- The automatic status message follows the player handling the ad. The entire free skip card intercepts clicks over an ad. A review invitation can stay open when only the timestamp or fragment changes on the same video.
- Local candidate 0.1.24 adds five network rules to the default site fixes for French Stream and the Vidzy player.
- Local 0.1.25 uses the 50 bundled upstream filter lists and shared scriptlets from uBO Lite Chromium `2026.1127.1828`, plus three Talon default lists. It excludes the Peter Lowe list.
- Version 0.1.23 updates nine filter lists, custom-filter selector validation and element picker selection from uBO Lite Chromium `2026.1116.1650`. The other 42 approved lists and the shared scriptlet framework retain the reviewed November 10 baseline. It carries forward the bounded DOM scanning from 0.1.22 and Talon's YouTube, French Stream and sports protections.
- native heuristics reads packaged configuration through the extension background rather than fetching a dynamic resource URL from the visited page
- active YouTube protection hides mealbar promotional offers while preserving ordinary dialogs and player controls
- the 540 px popup places subscription and license actions beside protection/site details, keeps the CTA visible without scrolling in supported default layouts, and puts optional reviews in the footer; colors, icons, wording, and typography are preserved
- The popup, YouTube and manual banner review cards share one schedule in the browser profile. Selecting 1–3 stars shows a thank-you. Selecting 4–5 also opens the Talon Defender review page in Chrome or listing in Edge. The extension saves no score and posts no store rating.
- After the seven-day trial expires, desktop YouTube watch pages offer a free manual skip each local calendar day. Choose “Skip Ad for Free” once for the current ad break, including back-to-back ads and sponsored end cards with a Skip button. Talon Defender watches for YouTube’s Skip button on each ad. It can briefly speed up and mute each ad while waiting, then restores playback before clicking or returning to your video. The allowance is shared across tabs in the browser profile. Leaving a review has no effect on it. Trial and paid users keep automatic protection.
- An unfinished free skip is available again after a browser restart. A completed skip stays used until local midnight.
- The first YouTube invitation can appear after five automatically handled breaks across at least two local dates or after the first successful free skip. It waits for resumed video progress and reachable controls. A banner invitation can appear after five successful manual hides across at least two local dates. Every third hide remains reserved for the activation message.
- Invitations time out after eight seconds of inactivity. Hover or keyboard focus pauses the countdown. A timeout waits 30 days and “Maybe later” waits 14 days. The next eligible opportunity can come from any of the three locations. Selecting a rating or closing the review invitation stops future requests. Closing an activation message only dismisses that message.
- popup dependencies preload together, and usable saved state unlocks the protection toggle before background panel refresh completes on reopening
- the extension starts a 7-day trial on first use
- it ships default blocker DNR rulesets enabled by default, plus Talon-owned YouTube and site compatibility rulesets
- it also bundles seven non-default annoyance rulesets: one owned by the `Pop-ups` control and six owned by `Extra protection`, with the full family auto-enabled in complete mode
- it also bundles a public-safe regional language ruleset family disabled by default and auto-enables locale-matched entries on untouched profiles
- it now exposes a plain-language `Extra protection` toggle in Settings for the stronger non-default annoyance packs
- it verifies paid licenses against the API
- it falls into paywall mode when entitlement expires
- YouTube respects entitlement, Allowed Sites, and subsystem backoff through policy-scoped persistent document-start registration. Live policy changes stop and restore owned hooks, media state, styles, listeners, and queued work without reloading or seeking. Documents containing the older irreversible guard migrate on their next natural navigation.
- During automatic protection, YouTube displays a centered Talon Defender status message throughout ad acceleration and native Skip handoffs. The message stays expanded until handling ends. Modern in-player ad cards and companion slots stay hidden while Skip remains available. After expiry, automatic protection stays off and only a manual skip can change playback. Site exclusions and temporary protection suspensions still apply.
- YouTube uses a Talon-owned playback guard and narrowed ad-skip lane on YouTube hosts only. The guard leaves YouTube player response ad metadata intact, shields only known playback enforcement/reset signals, keeps playback-wall reload recovery disabled, clicks bounded native Skip/Skip Ads controls when present, and temporarily speeds/mutes detected ad playback without seeking the timeline. uBO Lite scriptlet/runtime parity is intentionally excluded on YouTube hosts so Talon does not copy uBO Lite's YouTube method.
- while entitled, it can fetch signed JSON community data from the API: a baseline bundle plus signed site-keyed overlay hotfixes derived from the same community base URL. The public store package does not fetch or execute remote JavaScript, WASM, or remote command payloads; signed community data can only select packaged DNR rules, packaged redirect resources, packaged cosmetics/heuristics/directives, and packaged scriptlet tokens. The lane uses SHA-256 integrity, Ed25519 signatures, rollback to the last-known-good compiled state, authoritative cleanup when disabled or invalid, Talon-owned first-party host rejection, packaged compatibility exclusions, quota bounds, and retry/negative-cache handling.

Store review notes:
- public Chrome and Edge packages and the public source archive exclude the non-shipped tactic interpreter artifacts
- package and source-release validation fail if tactic interpreter artifacts, runtime registration IDs, or public tactic storage keys appear in public artifacts
- remote community bundles are signed JSON configuration only; they cannot deliver remote JavaScript, WASM, or arbitrary command payloads
- `<all_urls>` is required for the reviewed blocker surface: DNR blocking, cosmetic filtering, strict-block navigation, picker/unpicker, and per-site protection checks on user-visited pages
- picker and unpicker web-accessible overlay pages must claim a one-time background capability before accepting a `MessagePort`
- license keys are stored locally only; sync storage accepts only sync-safe activation token metadata when the API provides it
- `unlimitedStorage` protects versioned compiled cosmetic data and last-known-good rollback generations from Chrome's default local-storage quota; it is not used for browsing history or remote executable code
- `Allowed Sites` is reviewer-visible from the popup for the current tab and from Settings for manually entered hosts; it uses the existing filtering-mode allow-all DNR path and does not require the `cookies` permission

Key commands:
- `npm test`
- `npm run audit:public-content`
- `npm run audit:public-safe` (`public-safe-allowlist.txt` is the exact release manifest)
- `npm run audit:release-hygiene`
- `npm run package:extension`
- `npm run validate:mv3-package`
- `npm run package:extension:edge`
- `npm run validate:mv3-package:edge`
- `npm run package:public-source`
- `npm run verify:ci`
- `npm run test:chrome-smoke`
- `npm run test:edge-smoke`
- `npm run release:gate`
- `npm run release:extension`
- `npm run release:extension:edge`

GitHub rule:
- manage the public GitHub repo from this workspace only
- do not create a separate GitHub-only source folder
- use `GITHUB_PUBLISHING.md` for the public push and tag workflow
- public tests are limited to the explicit release-gate `.test.js` files only

## YouTube playback after pre-roll ads

When the player moves to a different video, Talon Defender restores normal playback and checks for a fresh ad signal. An old ad label that stays on the player cannot accelerate the next video on its own. The main player's Skip button takes priority over previews. Talon Defender ignores disabled buttons and unrelated Skip choices in dialogs, menus and forms. During a daily skip, a timestamp change on the same video can keep the original request. A free skip is tied to the video playing when the offer appeared. If the player replaces an intro with a pre-roll after an early click, Talon Defender checks the new clip before acting. If an opening ad label appears while the video is playing and the two clocks disagree, Talon Defender waits for the ad countdown to advance with playback or for the ad to load. A working YouTube Skip button can still be used.

Talon Defender checks for a new ad when YouTube rebuilds the player or briefly removes an ad indicator. If a second ad has a visible badge and countdown in the same player, the original daily click can still handle its Skip button.

Talon Defender restores the viewer's sound and playback speed as the ad ends. A returning ad marker alone does not authorize speeding up a new content stream during the handoff. If a new Skip button appears on a second ad before it starts responding, automatic protection can try it again while the same ad plays. Both automatic skipping and the daily button handle paired ads. A review invitation can follow the completed break, and leaving a review does not affect the daily allowance.

After an accelerated pre-roll, Talon Defender checks whether the selected watch video is still unstarted at time zero with no media buffered. A single low-priority request for that same YouTube watch page can start during a second accelerated ad or after the handoff. The request stays on the same origin, uses the browser’s existing session and stops after 2.2 seconds or 2 MiB of decoded input. Talon Defender reads the player JSON without executing page code or storing the response.

The existing player can use that response only when the selected video, duration, available resolutions, frame rates, audio tracks and captions match. The original watch navigation is retained. Talon Defender leaves quality selection to the player and preserves the viewer's playback position. Playback progress, navigation, viewer input or policy shutdown cancels pending work. Unsupported situations retain the site’s ordinary behavior and may still have a delay.

## Activation after purchase

Talon Defender gives users whose trial has expired a small “Hide this ad” button on each recognized display ad, including reserved and late-loading slots. Hiding a slot collapses its dedicated layout wrapper until refresh. If Back restores the same cached page and the preview is still available, the slot stays hidden. Every third successful manual hide across sites shows a dismissible message beside the collapsed slot or near the clicked edge for pinned and offset ads with a link to the localized Talon Defender checkout. The browser stores the activation count, capped review progress and a local date until a second day qualifies. Private browsing, Allowed Sites, YouTube, Talon Defender pages and active paid or trial licenses are excluded.

The activation message fades out over 300 milliseconds after eight seconds. The countdown pauses while you point at the message, focus it with the keyboard or switch tabs. You can close it immediately with the × or Escape. With reduced motion enabled, the message disappears without fading.

In Optimal and Complete modes, manual banner detection also uses site-specific ad-container selectors from the browser's enabled bundled cosmetic lists. Once a button is available, a click collapses that placement and its dedicated layout wrapper immediately, even when the background worker is asleep. The placement stays collapsed if the publisher redraws it while you scroll. If the wrapper gains editorial content, Talon Defender restores the publisher's display setting so the story remains visible. Changes to the license or site settings trigger a fresh eligibility check. A banner's hide button stays above the clickable ad in a fixed placement or sponsored tile. The button is checked again when the surrounding page becomes interactive. Automatic network blocking remains part of the active trial and paid experience.

The checkout confirmation page on the official Talon Defender site can activate a paid license in the browser where it is installed. Only a top-level HTTPS confirmation page may use the dedicated readiness and activation messages. Activation uses the existing device verification and limits, preserves an existing different key or synced entitlement, and returns only the result. The popup still supports manual key entry. Chrome and Edge package smoke tests exercise the handoff with an isolated verifier.
