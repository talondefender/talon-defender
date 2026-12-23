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
- Local candidate 0.1.24 adds five network rules to the default site fixes for French Stream and the Vidzy player.
- Local 0.1.25 uses the 50 bundled upstream filter lists and shared scriptlets from uBO Lite Chromium `2026.1127.1828`, plus three Talon default lists. It excludes the Peter Lowe list.
- Version 0.1.23 updates nine filter lists, custom-filter selector validation and element picker selection from uBO Lite Chromium `2026.1116.1650`. The other 42 approved lists and the shared scriptlet framework retain the reviewed November 10 baseline. It carries forward the bounded DOM scanning from 0.1.22 and Talon's YouTube, French Stream and sports protections.
- native heuristics reads packaged configuration through the extension background rather than fetching a dynamic resource URL from the visited page
- active YouTube protection hides mealbar promotional offers while preserving ordinary dialogs and player controls
- the 540 px popup places subscription and license actions beside protection/site details, keeps the CTA visible without scrolling in supported default layouts, and puts optional reviews in the footer; colors, icons, wording, and typography are preserved
- the popup offers localized 1-5-star feedback below its main controls: 1-3 thanks the user, while 4-5 opens Talon's appropriate store page in a new tab; a local responded flag hides the card on subsequent openings without saving the score or submitting a store rating
- popup dependencies preload together, and usable saved state unlocks the protection toggle before background panel refresh completes on reopening
- the extension starts a 7-day trial on first use
- it ships default blocker DNR rulesets enabled by default, plus Talon-owned YouTube and site compatibility rulesets
- it also bundles seven non-default annoyance rulesets: one owned by the `Pop-ups` control and six owned by `Extra protection`, with the full family auto-enabled in complete mode
- it also bundles a public-safe regional language ruleset family disabled by default and auto-enables locale-matched entries on untouched profiles
- it now exposes a plain-language `Extra protection` toggle in Settings for the stronger non-default annoyance packs
- it verifies paid licenses against the API
- it falls into paywall mode when entitlement expires
- YouTube respects entitlement, Allowed Sites, and subsystem backoff through policy-scoped persistent document-start registration. Live policy changes stop and restore owned hooks, media state, styles, listeners, and queued work without reloading or seeking. Documents containing the older irreversible guard migrate on their next natural navigation.
- YouTube displays a centered Talon status message throughout ad acceleration and native Skip handoffs, keeps its expanded layout until handling ends, and hides modern in-player ad cards and companion slots without hiding Skip. A presentation-only expired-protection message remains subject to authoritative site and entitlement policy; it never enables ad blocking or changes playback while protection is expired.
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

After an accelerated pre-roll, Talon Defender checks whether the selected watch video is still unstarted at time zero with no media buffered. A single low-priority request for that same YouTube watch page can start during a second accelerated ad or after the handoff. The request stays on the same origin, uses the browser’s existing session and stops after 2.2 seconds or 2 MiB of decoded input. Talon Defender reads the player JSON without executing page code or storing the response.

The existing player can use that response only when the selected video, duration, available resolutions, frame rates, audio tracks and captions match. The original watch navigation is retained. Talon Defender leaves quality selection to the player and preserves the viewer's playback position. Playback progress, navigation, viewer input or policy shutdown cancels pending work. Unsupported situations retain the site’s ordinary behavior and may still have a delay.

## Activation after purchase

The local banner experiment gives expired users a small “Hide this ad” button on each recognized display ad, including reserved and late-loading slots. Hiding a slot collapses its dedicated layout wrapper until refresh. Every third successful manual hide across sites shows a dismissible message beside the collapsed slot with a link to Talon's localized checkout. The browser stores only the count toward the next message. Private browsing, Allowed Sites, YouTube, Talon pages and active paid or trial licenses are excluded.

In Optimal and Complete modes, manual banner detection also uses site-specific ad-container selectors from the browser's enabled bundled cosmetic lists. Once a button is available, a click collapses that placement and its dedicated layout wrapper immediately, even when the background worker is asleep. The placement stays collapsed if the publisher redraws it while you scroll. If the wrapper gains editorial content, Talon restores the publisher's display setting so the story remains visible. Changes to the license or site settings trigger a fresh eligibility check. Automatic network blocking remains part of the active trial and paid experience.

The checkout confirmation page on the official Talon Defender site can activate a paid license in the browser where it is installed. Only a top-level HTTPS confirmation page may use the dedicated readiness and activation messages. Activation uses the existing device verification and limits, preserves an existing different key or synced entitlement, and returns only the result. The popup still supports manual key entry. Chrome and Edge package smoke tests exercise the handoff with an isolated verifier.
