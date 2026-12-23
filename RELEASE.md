## YouTube startup checks for 0.1.29

Compare against the unchanged build on the same browser profile and screen size. Include cold search clicks, direct links, one and two ads, native Skip, natural endings with no Skip button, a missing end event between ads and a prompt start. Record click and handoff times separately through the first visible frame. Check normal quality at frame zero, sustained audio and captions, volume, playback rate, the next video and saved settings on Auto and with a saved 1080p choice. Check continuous playback past the initial buffer and through a subsequent navigation.

Verify that a duplicate lookup cannot occur. Exercise permission loss, pausing, input, tab changes, changed videos, missing APIs, timeouts, error responses and changes in track, quality or ad data. Confirm ordinary behavior for unaccelerated and ad-free starts, playlists, live videos, offsets, custom quality, constrained networks and background tabs. Compare later playback errors with an unchanged build and a clean browser. Require representative signed-in playback and long-session evidence before considering publication.

## Local candidate 0.1.25

Compare the 50 bundled upstream lists, their indexes and shared scriptlets with Chromium `2026.1127.1828`. Exercise the optional Freestar redirect, normal and matching response headers on current and minimum Chromium, and scoped refresh notices for open tabs. Verify that the update preserves unsaved work and that YouTube remains excluded from the shared scriptlets.

Verify that both store packages omit the Peter Lowe main and strict-block
assets. Test an in-place upgrade with the previous defaults and with customized
filters, and check that allowed sites, entitlement state and saved settings
survive. Verify the Stop tracking control and the new rules on third-party
image and frame requests, first-party requests, other paths and direct visits.

## Local candidate 0.1.24

Verify that the default site fixes block the three ad configuration requests on both French Stream hosts and the two popup scripts on their respective hosts. In a fresh browser profile, check the first play action, in-player controls, playback and ordinary navigation with restricted site access. Verify that legitimate scripts, media and unrelated hosts remain available.

## Local candidate 0.1.23

Validate the nine lists recorded in `CURRENT_STATE.md` against Chromium `2026.1116.1650` and the other 42 against `2026.1110.1816`. Exercise saved custom-filter recompilation, valid and invalid cosmetic selectors, picker suggestions and preview cleanup. Verify the eight default rulesets, user-selected lists, Allowed Sites, YouTube exclusions and Talon site fixes across an in-place update. Run both packaged targets on Chrome or Edge as appropriate and on minimum Chromium 122. A performance-qualified rollout also requires the ordinary-page CPU check documented below for 0.1.22.

Local 0.1.22 performance candidate: verify finite and idle scans using native browser traversal; open/closed and late shadow roots; shared consumer release/resume; pre-mutation safety evidence; scoped helper-update reload hints; Allowed Sites, expiration and five-state update preservation. Run Chrome/Edge and minimum-Chromium checks plus the private paired ordinary-page gate. A private benchmark is not a universal performance claim. No source push, Latest promotion or store submission is implied.

The current ordinary-page CPU budget is a blocking performance-qualification requirement, not a warning to suppress: median no more than 1.05 times and p95 no more than 1.10 times the pinned comparator, with preserved blocking and controls. A finite-scan correctness pass alone does not satisfy it. Keep remaining benchmark failures and untested site/lifecycle coverage explicit in the private evidence before any rollout decision.

Local 0.1.21 sports-filter candidate: validate the advertising-link and player-overlay cosmetics, scoped navigation blocks and an exact-URL, script-only detection-probe exception, real stream links, unrelated sites, Allowed Sites and expired protection using the packaged extension. Confirm the original French Stream rules and all YouTube runtime bytes remain intact, then run the existing Chrome/Edge, minimum-browser and entitlement gates. This data update retains the reviewed upstream baseline and adds no permission, runtime hook or remote executable behavior. No source push, Latest promotion or store submission is implied.

# Release

Local 0.1.20 parity candidate: pinned upstream Chromium `2026.1110.1816`,
commit `04195b17ed1b505395ac739a12cd09f65d5cdc0d`. Archive the previous
handoff before importing. Validate shared begin/list/end order in both worlds,
removal of obsolete per-list registrations, retained YouTube exclusions, and
separate French Stream guard registration. Both packaged worlds must retain
their `scriptlet-begin.js` and `scriptlet-end.js` files after pruning. Validate
custom-filter recompilation, trust rejection, backup round trips, permission
grant races, managed exclusions, scoped cosmetic restoration and the current
Chrome/Edge plus minimum-Chromium smoke lanes. The source/package version is
0.1.20; no store submission, public source push or watcher-baseline advance is
implied by these local checks.

Native-config loading candidate: content scripts request the fixed packaged JSON
from a startup-safe background reader. Validate sender rejection, single-flight
and retry behavior, real isolated-world controller readiness on YouTube, and no
unsafe resource-load errors. No new permission or arbitrary-file read is added.

Local YouTube cosmetic candidate: the dedicated mealbar promotion renderer is
hidden under active protection. Validate offer hiding during ads and content,
ordinary-dialog visibility, zero offer clicks, and full restoration on disable.
No player, navigation, or generic dialog selector is added for this rule.

Local layout candidate: the popup is 540 px wide with license actions in the
upper-right column, protection/site details to the left, and reviews below.
Expired warnings and purchase/key steps also use parallel columns. Validate all
locales in paid, trial, paused, expired, device-limit, expanded key-entry, and
error states: content and controls must fit within 600 px without hidden overflow.
No colors, icons, text styling, wording, or licensing behavior are changed.

Local popup review candidate: five keyboard-accessible stars sit beneath the
main controls. The transient YouTube overlay no longer asks for feedback.
Scores 1-3 thank without navigation; 4-5 open the Chrome review page or Edge
listing in a separate tab. Validate all score branches, both destination URLs,
all locales, popup startup latency, and uninterrupted Skip before release. No ratings
are submitted automatically. Selective store routing requires store-policy
review before submission; this local candidate is not a store approval claim.
The popup now persists only a local responded boolean before store navigation;
check both low/high-score persistence and absence of a prompt flash on reopen.

Local popup performance candidate: dependencies preload in parallel and usable
cached state releases the loading lock before worker panel refresh completes.
Validate rapid reopen cycles with a stalled panel response, missing storage,
fresh-install welcome, and newer-state/mutation preservation before release.

Chrome release:
- `npm run release:extension`

Edge release:
- `npm run release:extension:edge`

Both store targets:
- `npm run release:extension:all`

Full release readiness gate:
- `npm run release:gate`

Known-good backup gate:
- before parity or store-submission work, run `npm run release:archive-current`
- the backup script copies the current `../Talon Defender Latest/` Chrome, Edge, and source handoff artifacts into `dist/release-backups/`
- keep the generated `release-backup.json` with the package hashes and rollback notes until the new store rollout is monitored
- Chrome and Edge rollback normally require a new version number and store resubmission; disable signed backend overlays separately through the backend kill switch when needed

uBO Lite parity gate:
- use a private scheduler or backend control plane as the daily tripwire for new stable upstream Chromium releases
- run `npm run parity:audit -- --upstream-dir <path-to-pinned-ubol-chromium>` before importing upstream rulesets or runtime code
- run `npm run parity:status -- --report <audit-report.json>` after the audit to produce a ship/no-ship summary
- the audit is read-only and must classify drift before any import work starts
- ruleset-only PRs must not change runtime code, permissions, entitlement, backend behavior, or user-state migration logic
- YouTube is a Talon-owned exception: parity work must not copy uBO Lite's YouTube scriptlet/runtime method or overwrite `js/scripting/youtube-ad-skip.js`; upstream scriptlets remain excluded from YouTube hosts
- any minimum Chrome version increase, new permission, unknown drift, or Talon-owned path overwrite requires explicit human approval

What each release script does:
- runs `scripts/verify-release.mjs --release --target <store>`: unit tests, both public audits, dependency audits, packaging, MV3 validation, and required artifact-specific browser smoke
- fails when the git working tree is dirty or when the matching `v<manifest.version>` source tag does not point at `HEAD`
- fails if packageable runtime files are untracked or missing from the public-safe release manifest
- packages the extension from source
- validates the unpacked MV3 package
- keeps the Chrome package on the published extension id while the Edge package strips store-specific `key` and `update_url`
- verifies every packaged file against browser-tested SHA-256 evidence immediately before zip creation; missing, stale, tampered, or non-release evidence fails closed
- verifies ZIP entry hashes against the browser-tested directory and public source ZIP entries against the exact public allowlist; records whole package/source ZIP SHA-256 values in release evidence, build info, and source metadata before handoff
- verifies critical packaged files still match source hashes
- verifies compliance files are present in the packaged output
- creates the store zip in `dist/`
- rebuilds the public source archive and `source-release.json`
- syncs current handoff files into `../Talon Defender Latest/`
- pass `-StageOnly` to either PowerShell release entry point to keep the fully verified ZIP/source handoff in `dist/` for review before Latest promotion; it skips only the final sync, and all release/browser/archive checks still run

Current artifact names:
- Chrome zip: `dist/talon-defender-extension.zip`
- Chrome build info: `dist/extension-build-info.json`
- Edge zip: `dist/talon-defender-edge-extension.zip`
- Edge build info: `dist/edge-extension-build-info.json`
- public source archive: `dist/talon-defender-extension-source-v<version>.zip`
- public source manifest: `dist/source-release.json`

Store handoff rule:
- release from this workspace
- commit the release source and create the matching `v<manifest.version>` tag before generating store handoff artifacts
- submit store artifacts from `../Talon Defender Latest/`

Public GitHub rule:
- the public repository is `https://github.com/talondefender/talon-defender`
- this workspace is the source of truth for that repo
- do not create or use a separate GitHub-only working folder
- use `GITHUB_PUBLISHING.md` when updating `main` or the `v<version>` tag

Phase 2A release gate:
- the production API overlay route is additive, so backend rollout may happen first without breaking older store builds
- the next required release step after backend rollout is `npm run release:extension` so the Chrome Web Store package actually contains the overlay-capable extension runtime
- submit the Chrome upload zip from `../Talon Defender Latest/chrome/`
- until that Chrome store rollout is live enough, treat the signed baseline bundle as the required hotfix lane and do not depend on overlay-only fixes for production users

Store-safe public package gate:
- public Chrome and Edge packages and the public source archive must not include tactic interpreter files, tactic registration ids, or public tactic storage keys
- schema `4` community payloads may be verified for signature compatibility, but public store builds ignore tactic entries
- `npm run validate:mv3-package`, `npm run validate:mv3-package:edge`, and `npm run package:public-source` are release blockers for accidental tactic artifact reintroduction

Smoke gate:
- `npm run verify:ci` runs the shared gate on local changes and in public CI; it does not create store handoff artifacts or require a release tag
- `npm run test:chrome-smoke` and `npm run test:edge-smoke` are standalone development checks; the release gate always requires browsers and cannot accept a skip
- browser verification copies the selected unpacked artifact into a disposable profile directory, preserving the hashed package. It checks startup/options, actual popup rendering and trial display, one-time welcome navigation, DNR, entitlement expiry/restoration, worker wake, registration repair, Allowed Sites, quota messaging, and synthetic YouTube early execution, single Skip activation, empty-container handling, unrelated-control exclusions, live teardown, and legacy-document migration
- use `TALON_CHROME_PATH` and `TALON_EDGE_PATH` to select current browser binaries; the shared gate requires an explicit current Chrome path. CI installs official Stable Chrome for Testing and Microsoft Edge
- `TALON_CHROME_MIN_PATH` is mandatory for the shared gate and must point to Chrome for Testing `122.0.6261.128`; the smoke checks the actual browser major, and both store artifacts also run on this minimum Chromium build
- run `scripts/install-minimum-chrome.ps1 -DestinationDirectory <absolute-private-directory>` to download and verify the single version/URL/SHA-256 pin in `scripts/minimum-chrome.json`; the installer prints the executable path. Public and integrated CI use this same installer
- use `scripts/install-current-chrome.ps1 -DestinationDirectory <absolute-private-directory>` for the official current Stable Chrome for Testing; set its returned executable as `TALON_CHROME_PATH`. The installer records the official channel timestamp, version, download URL and archive SHA-256 outside public source. Public CI uses this current-browser installer rather than a bundled Playwright Chromium version
- all smoke pages use local or intercepted synthetic fixtures with external DNS blocked; minimum Chromium testing does not establish historical Edge 122 compatibility. Keep that limitation explicit until an authentic Microsoft binary is available
- development and release evidence includes a digest of the public source tree, so changes at the same HEAD cannot reuse old evidence
- retain `dist/release-verification-chrome.json` and `dist/release-verification-edge.json` with the matching artifact until rollout is monitored

Compatibility and rollout:
- keep the manifest minimum at Chrome 122 and preserve all entitlement, trial, device, custom-filter, and site-mode state
- deploy the shared 4 MiB decoded-body publisher prevalidation before API enforcement and Extension rollout. Existing signed schemas and verification keys are unchanged
- use the store staged rollout controls where available, verify real playback and Allowed Sites in the private browser lab, and expand only after the existing paid/trial and browser gates pass
- legacy YouTube documents keep their old controller until natural navigation; do not force reloads or clear user playback/storage state
- YouTube feedback validation covers the stable expanded protected overlay, native callback activation for controls rejecting software DOM clicks, modern ad surfaces with Skip left available, stationary expired CTA, policy uncertainty, Allowed Sites/backoff suppression, and live protected/expired transitions. Expired tests must retain zero registered dynamic protection scripts. Static presentation code is not a protection-registration exception.
- rollback requires a new higher extension version built from the known-good source and fresh browser evidence. Preserve storage schemas and independently revoke faulty signed overlays through the backend controls

License and trial preservation gate:
- parity releases must preserve `talonEntitlement` and `talonEntitlementSync` state
- paid, grace-period, trial, expired-trial, and unlicensed states must survive extension update without reset
- no store submission is allowed when entitlement, paid status, grace status, trial start, or trial expiry changes unexpectedly
