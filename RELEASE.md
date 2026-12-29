## Playback and site exception checks

- Open the popup repeatedly during a trial and a subscription. Check that fast startup shows the verified status directly. Delay the reply, fail registration, then recover. Confirm a neutral wait, a real unavailable state and recovery. Check a paused profile separately.
- With an expired trial, update while watching a video and again during an ad. Keep the page open. Verify one visible offer on the first ad and after navigating to the next video. Confirm no playback change before the click, one daily use after success and the used offer after restart. Repeat with a prior site exception and with automatic protection active.

- Start a short first ad just before “Ad 1 of 2” appears. Try a missing countdown, a countdown five seconds late and a matching countdown added immediately after the free click. Check automatic handling and a separate expired trial. Verify the centered free action on the first ad, unchanged playback until clicked, one click for the pair, a single daily use and normal sound and speed afterward. Leave the first offer untouched and check the second ad separately.
- Check the free offer, in-progress message and used banner in both large and small players. Keep each centered with room for YouTube’s Skip. Try a working native Skip without a numbered badge, then a hidden or disabled control. Repeat with a premature ad marker over an established video and verify normal playback.

- Compare the button with the store build in a wide column with a narrow ad, a sticky rail with an advertisement label and a clipped fixed-height slot. Keep the row right-aligned when the creative changes width. Confirm the row above a sticky slot scrolls away with the page and returns to its original position. Check access to the native ad controls and the following story.
- Resize a banner from 250 to 90 to 350 pixels in a clipped rail. Check the bottom of the ad and the next story. Copy a grid cell twice and verify the button stays in one row and the original margin returns after a hide. Add a second ad to a shared label while the first button is focused. Check focus, Tab order, independent hides and the disappearance of the button when the site hides its slot.
- Hide two neighboring ads one at a time. Keep the second available until both are hidden, then check that the space closes. Insert a link and verify it can be used without restoring either ad.
- Switch directly from a long ad to a shorter pre-roll on another watch video. Check a new, working Skip and moving clock allow playback handling, which requires a new click. Repeat with a frozen clock and a carried button and verify no click is authorized.

- In an isolated test profile, keep the toolbar, Settings and a watch page open through paid expiry and a separate grace deadline. Verify the views update and automatic protection stops before the daily offer appears. Leave the offer untouched and verify normal speed, normal sound, no Skip click and no allowance use. Repeat after a worker restart and with a trial still active.
- Renew while Settings is open. Confirm both dates change without a reload, grace never presents a past date as upcoming, and a renewal supersedes the earlier deadline.
- Close the free and used banners separately. Rebuild the player and video together while keeping the source and playback position. The message should stay closed. Check a new video and a later break independently. Neither a request nor a click should transfer to new media.

- Let a 121-second or 180-second first ad play for half a second before showing its badge and moving countdown. Check automatic acceleration and the daily offer before the native Skip button appears. Only a click should start daily skipping. Repeat with a frozen countdown and a moving eight-second ad clock over a five-minute program. Check that neither changes playback or consumes a free skip.
- Keep the toolbar popup open across the trial deadline with Settings open, then repeat after stopping the worker. Confirm the popup agrees with Settings without reopening. A stale trial response must not restore the active label. Check that activation before the deadline cancels the trial refresh.

- Compare a 30-second ad announced at the start of a 30-second program and about two seconds into a 32-second program. Hold the countdown still until the source changes. In automatic and daily modes verify normal video speed and sound, then confirm the actual ad can be skipped. Repeat with a genuine pre-roll whose clock advances.
- Keep Settings open while the trial expires. Repeat with a worker restart, a second Settings tab and a resumed page. Check the subscription message and filter controls agree with current access before reloading. Activate before expiry and check the old deadline cannot undo the activation.
- Put a 640 × 90 banner inside a 672 × 114 static slot with symmetric padding. Check block, grid and flex layouts. Verify the Hide button works, the page stays within its original width, and a scrollable wrapper gains no overflow.

- Announce a 30-second ad just after a 20-second video starts. Keep the original video running for a second before switching sources. Check speed and sound on both sources, then repeat with the daily action.
- In a 90-pixel banner with explicit static positioning, compare a grid with 90-pixel tracks and horizontal and vertical flex layouts. Check the frame bounds, Hide button and headline click before and after the control appears.
- Stop the background worker and visit Settings before a reminder is due. Check the deadline stays fixed. Simulate a failed save after a successful opening. Verify the original seven-day or 30-day deadline survives a worker restart and storage recovery.
- Compare the free and used banners at 960 × 540. Reduce the player to 300 × 165 and introduce or raise the native Skip button while each banner is visible. Verify the native button, close button and primary action remain reachable with translated text. Repeat with a paused ad and the in-progress message.
- Show an eight-second ad clock 230 milliseconds into a five-minute video. Wait a second before switching to the ad. Check speed, sound and position before the switch, then check automatic skipping, a clicked daily offer and an untouched offer separately. Repeat with no clock, a delayed clock, a shorter program and a genuine short ad already marked at startup.
- Try the top-right and bottom controls of a clipped ad with Hide this ad visible. Switch between block, grid and flex layouts while keeping the ad dimensions constant. Verify that the adjacent article keeps its position and width. Click the headline directly below a 90-pixel grid row with visible overflow. Check pinning and unpinning an existing placement by class and by viewport width.
- Try adding a site with repeated trailing periods in Settings and from the popup. Check that no entry is saved. A single final period should still work.

- In an expired tab with a daily skip, show a plain ad label before the ad is ready. Keep the same centered free button through a late countdown, a brief marker loss, buffering and a second ad. Check keyboard focus and dismissal. Click early and confirm that a late native Skip works once. Repeat without confirmation for eight seconds and verify the free button returns with no reservation, review or playback change. Test a tab switch, a different watch video, and a reservation in another tab. Show the used banner only after a successful skip.
- Play a short video and show the first numbered ad label with a stationary, conflicting countdown before switching sources. Verify that the movie stays audible at its original speed and the daily action waits for the actual ad. Compare a separate countdown advancing with playback and a real native Skip button.
- Click a control at the bottom of a full-height frame in a clipped fixed, sticky or absolute ad. Resize across a media query that moves the ad without resizing it, then resize back. Check the Hide button, the third-hide message and its dismissal on a scrolled page with relative and absolute offsets.
- Start with an interactive feedback label. Hide the ad, then remove the action without changing anything else. Verify the empty reservation closes and repeat with a persistent link that must stay usable.
- Start a new ad clip and delay the first numbered label and clock until the clip is playing. Compare a late pre-roll and a midroll, a rewind, an inconsistent clock, and a paused or hidden button. Keep the movie at the viewer's speed and require a user click in daily mode.
- Pin a banner after the page loads without resizing it. Check both inline styles and CSS classes. Compare a fixed ad inside a zero-height wrapper, a sticky wrapper and a wrapper with display set to contents. Hide the ad, then add and remove a click action on the feedback label. The action should be reachable while present and leave no space once removed.
- Start with ordinary playback already in progress. Announce an ad before switching media and reverse the order. Check that the main video keeps its speed and sound and the first actual ad receives the daily action. Verify the daily count and review after playback resumes.
- Keep an unnumbered badge across a media change. Reset the ad clock and introduce the second Skip button after the usual break delay. Confirm one gesture handles both ads, with no early invitation. Repeat with a stale badge and no new ad.
- Scroll past a sticky ad in both grid and block layouts. Hide it and dismiss the message inside a sponsor with capture listeners. Check the publisher receives no activation and window release handlers still run.
- Hide a placement surrounded by a minimum-height container and nested ad feedback. Verify the following story moves up and remains readable. Add a real link or story to the collapsed container and check that it reappears while the ad stays hidden.

- During the transition to actual content, change the ad caption, the accessibility label and the text of a countdown. Verify sound, playback speed, daily allowance and review history stay unchanged. Compare a new ad with the position in a separate player label and one with a reset clock and a new native Skip button.
- Compare starting the daily skip on the first and second ads. The first click should cover the pair. With no first click, the second offer should wait for a gesture.
- Hide three banners. Dismiss the message inside linked and clickable sponsor containers and confirm the page stays put. Check fixed placements above and below the current scroll position. Verify both controls are reachable, Escape works from the keyboard and the link opens the localized trial-expired page with `source=banner_expired_overlay`.
- Verify the activation message remains fully visible for eight seconds of activity in the foreground and fades for 300 ms without leaving a gap. Hover, focus and background the tab to pause the timer. Check that pointer entry during the fade restores the message, reduced motion skips animation, and dismissal or replacement cancels the old timer. Confirm the ad stays hidden and the review schedule stays unchanged.
- Confirm the YouTube upgrade and Restore links open that same language path with `source=youtube_expired_overlay`. The free action stays on the video. Verify the scheduled reminder retains its own source and version. Check a two-minute first delay, one seven-day follow-up, repeated 30-day intervals, an existing profile without a follow-up flag, early alarms, failed tab openings and cancellation on reactivation.

- Replace both watch player and video with the old ad indicators still present. Try removing and hiding the old player. Verify sound, speed and the daily allowance stay unchanged. Compare a new ad with fresh indicators.
- Return a previously detached native Skip control after a media change and countdown reset. Check late native controls with a Skip ID and a button slot. Compare a stale or disabled control. Verify the daily offer requires a click.
- Leave 1.8 seconds between unnumbered ads and check that a single eligible invitation appears only after the final ad. Compare a numbered pair and a single ad.
- Fade an ad or its parent using CSS keyframes and Web Animations. Check click delivery after the fade and Hide after cancellation. Compare empty, true and plaintext-only editing hosts.
- Submit a URL ending in a comma and a filename such as `backup.zip`. Check that editing cancels the confirmation and only explicit confirmation saves the displayed hostname. Repeat with a second site after a query or fragment. Verify an unrelated domain stays protected.

- Leave a hidden former watch player connected and move its video into a replacement. Rebuild a badge with the same text and a stale countdown over ordinary playback. Verify normal speed and sound, no daily charge and no review. Compare a real second ad whose marker, countdown and native Skip button appear late.
- Compare automatic and daily activation with a browser click when an ancestor capture listener, a one-time listener or an onclick property cancels the action.
- Make a banner or its container transparent. Verify the first click reaches the page, no hide is counted and Hide works when the banner returns.
- Paste a second domain after a URL path using a space, comma or semicolon. Verify the entry stays editable and no exception is saved. Compare the hostname preview and saved site for a single URL containing a redirect.

- Rebuild the watch player around the same video while an old ad marker persists. Check automatic and daily modes immediately and after a delay. Blink the old marker over playing content, then compare a new pre-roll and a second ad with its own badge, countdown and Skip button.
- Check the center of Hide against full-size links and iframes in fixed placements and sponsored tiles. Toggle inert, dialog and editable attributes on the container. Confirm that Hide returns when eligible and that a click hides only that slot.
- Submit a malformed scheme and multiple web addresses in Allowed Sites. Check the input, saved exceptions and browser rules. Compare single URLs with ports, punctuation and redirect parameters.

- Replace the media under a daily offer and keep the old ad class for 550 ms. Test with the same and a different watch ID. Try the offer before the next check. Verify ordinary speed, sound, unchanged allowance and no review. Compare a fresh pre-roll.
- Remove a paired badge and reattach it with the second ad number, new media and a countdown. Compare a badge hidden in place, a new badge and an unchanged lingering label. Check for one daily action and a review only after content resumes.
- Compare both skip modes with real clicks. Test an unrelated dialog, a disabled fieldset, capture listeners and immediate cancellation. Keep plain Skip controls in the correct ad surface working.
- Hide a banner, follow a link and use Back. Confirm that the same cached page retains the hide without another counted click. Verify that a reload restores the ad and that a site which becomes exempt has no preview.

- On an unnumbered second ad, make a new Skip button ignore its first click. Verify one automatic retry on the same advancing stream. Compare a stalled player, a changed source and a missing ad marker.
- Carry the old ad marker across a watch change, clear it briefly, then start another source with a fresh badge and countdown. Check speed and sound on the main video and acceleration on the new ad.
- In both modes, skip the last second of an inline ad. Hide the button or remove it after a short delay. Check that a short jump followed by playback qualifies once. Compare a natural ending, stalled seek and unrelated seek.
- Cover the review with a modal or clip the player. Verify no impression was recorded and that another eligible skip can show the invitation. Check an unobstructed invitation still respects dismissal and deferral.
- Hide the last sponsored recommendation beside a plain article, a button or direct text. Check that an ad-only row collapses and that a story added later reopens it without restoring the hidden ad.

- Change the watch ID and media while the old ad class or badge remains visible. Check normal speed and sound from the first frame, then verify a fresh ad still accelerates. Test a preview with an ignored Skip before the main player in document order.
- Compare working and ignored last-second clicks with a visible ad countdown on continuous media in both modes. Check allowance and invitation history. Remove listeners during a click and while a recycled button has no Skip class. Rebuild the player around the same media after closing each daily notice.
- Start with an allowed subdomain. Pause globally, enable the subdomain and its parent, then resume. Check actual request rules and filtering on both the subdomain and a sibling. Change a collapsed ad label in place to article text or a control and verify that the ad stays hidden while the new content is accessible.

- Add and remove a bracketed IPv6 address in Allowed Sites. Check the address, an unrelated site and a new YouTube tab after another settings change. Verify script registration, popup status and recovery from a failed registration.
- Test returning markers after acceleration without a Skip button. Check real playback speed, sound and review timing. For a new ad source, detach and reattach Skip or disable its parent during the transition. Type in a search field during a delegated skip.
- Navigate after a successful same-stream seek, then compare an ignored click. Rebuild a sponsored card without changing its countdown. Only a confirmed skip should use the allowance or qualify for a review.

- Test a Skip that seeks past the ad within a single stream. Let the marker return after 270 ms and wait at least 3.5 seconds. Verify sound and normal speed. Compare a different watch ID on the same player with an immediate pre-roll.
- Test a reused native button that disappears during a marker gap and one with only a visible badge. Verify both skip modes. Confirm a continuously visible old button remains ineligible. Compare an unchanged lingering badge with a new badge.
- Run a sponsored end card on an independent timer. Compare an ignored button with about five seconds left, an ignored button with one second left, no interaction and a successful dismissal. Only the success should consume the allowance or request a review. Test navigation start and finish with an unchanged video ID, a changed ID and a changed source.
- While paused, protect a shop, allow it again and protect its parent. Verify the popup, main-frame rule matches and content script exclusions on the exact shop, its child, its parent and a sibling. Resume and verify the temporary exceptions are gone. Check that a failed rule update restores the previous rules.
- Try internal browser URLs, FTP and comma-separated lists in Settings. Compare valid sites, IP addresses and web URLs. Add a paragraph, link and button to a publisher container both before and after hiding its banner.

- Test a returning ad marker on a new content clip in both modes. Check normal speed and sound and compare with a genuine second ad. Exercise direct and delegated Skip actions, including a separate click counter. Verify that only the watch player's visible ad badge can trigger the daily offer.
- Compare an ignored end-card button with a working one while the sponsored label flickers. Check the daily allowance and review history. Compare stalled media at time zero with a short accelerated clip. A labeled pair with a gap of 1.7 seconds should count once and show any invitation after the break.
- Pause protection and enable a parent domain. Try allowing a child, cancel and verify that siblings remain protected. Repeat with confirmation and verify the chosen domain after resume. Also check a single site with no parent override. Opening Settings must leave site actions disabled.
- Place an article beside an ad in a shared publisher container. Hide the ad and check that the article and its links remain available.

## YouTube startup checks for 0.1.29

Test a 190 ms loss of the ad marker on the same stream after an ignored click. Check the allowance and review history after natural completion. Compare a working early jump to the end and a successful two-ad break. Verify the review remains on timestamp or fragment changes and closes on a different video. Test localized ad positions both with and without a media change.

Place a hidden or visible preview before the watch player and check the automatic message on each player separately. Click the headline, logo and close button on the daily card over a local click counter. The counter must remain at zero.

Try adding `com` and `co.uk` in Settings and through both filtering mode messages. Check the network rules for unrelated sites. Remove a pre-existing suffix and verify the other entries survive. Compare a hostname with and without a final dot and check built-in exclusions. With a saved parent exception and a global pause, cancel and then approve the scope dialog. Verify protection after resume.

Compare an ignored Skip near the end of real timed media with a working Skip and accelerated playback. Check that an ordinary ending leaves the allowance available and shows no invitation. Change only a timestamp, playlist or fragment during the countdown and confirm one activation. Switch videos and confirm cancellation. Dismiss both daily messages separately and check a one-second gap between ads, a longer return to content and a new video.

Delay an edit from a second Settings tab while replacing an allowed subdomain with its parent. Confirm the newer entry survives. Check a pending addition across global pause, the saved list and disabled controls while paused, and editing after resume. Compare a URL with a leading `www.` in both views. Leave the trial views open through the final minute and expiry.

For the local follow-up, test a continuous two-ad break with no ordinal. Reuse one native button after a hidden or disabled countdown. Verify two activations, one user request for the daily mode, one completed allowance and normal content playback. A stale visible button must receive no second activation. Check a minimal player with a sponsored label, a reused notification container and a hidden preview alongside the main player.

Allow two sites and cycle global protection off and on. Verify both exclusions after a reload. Cancel and then accept a parent-domain confirmation. A concurrent settings change must invalidate an older confirmation. Compare the popup and Settings countdown at the start and in the last minute of a trial, including a browser language with English fallback.

For the local follow-up build, check startup with English, Czech, Thai and Lithuanian browser settings. The packaged inventory must validate in each language and a changed file digest must still fail validation.

On an isolated player, verify that an unrelated button containing “Skip ads”, a link and a “Learn more” action in the Skip container receive zero clicks. Exercise the genuine Skip control next to them. Delay ad marker removal past the retry interval for both a reused and a replaced video source. Check normal speed and audio, and verify that a confirmed second ad still works.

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

Daily skip checks for 0.1.30. Verify automatic trial and paid
behavior, then expire the trial in a disposable profile. Confirm that a
visible playing ad on a desktop YouTube watch page offers “Skip Ad for Free”.
In each locale, check the “Skip Unlimited Ads” link on the free offer and
the centered “Restore Talon Defender” banner after a successful skip.
Check the accessible labels and the usage explanation. At 300 × 165, verify
that the explanation and both actions fit and the native Skip remains clickable.
Check a direct visit and a video opened from the home page without a reload.
Visit Shorts and return to the watch page in the same document. Test
click and keyboard activation, synthetic clicks, pausing, dismissal, native
Skip and temporary acceleration. Test controls that are initially disabled
or added later. Confirm one press handles the countdown, retries an ignored
activation and covers both ads in a pair. Test a continuous ad indicator,
a new video source, a sponsored end card with an inactive player and a
brief return to the video between ads. Check
restoration of the original speed and mute setting before activation, during
the gap and on interruption. No second click or early review should occur.
Check refunds for failed attempts. Verify the limit across tabs, reloads,
worker restart and local midnight. Close the disposable browser during a
reservation and verify availability on reopening. Repeat after a completed
break and verify the used state. Confirm the first successful free skip
can show “Back to your video!” after one second of resumed playback, only
if shared review history allows it. Check that failed attempts and the gap
between ads never prompt. Verify that responding
or declining leaves the same daily allowance. Check private browsing,
Allowed Sites, backoff and zero dynamic registrations while expired.

Review invitation checks for 0.1.30. Verify the popup and separate post-ad card
on both stores in trial and paid states. Confirm that no review appears during
ads, on stalled playback, in fullscreen or on live video, Shorts or opted-out
pages. Exercise immediate Skip, delayed Skip, multi-ad breaks, acceleration,
navigation, policy changes and two active windows. Check five breaks on two
dates, one second of content progress, the eight-second hover/focus timer,
close, repeated 30-day timeouts and 14-day deferrals without a further skip threshold.
Exercise a fifth successful manual hide on a second local date and the next
activation message on hide six. Verify a single visible invitation across tabs,
no empty ad space after it closes and no change to the daily skip allowance.
Check that closing an upgrade offer has no effect on review eligibility.
Confirm shared suppression on reopen and upgrade. Check all locales and scores.
Verify that the YouTube and banner cards use the same localized invitation
for both the visible text and the star group label. Check the English fallback
“Support Talon Defender with a quick rating.” and test narrow banner layouts.
Pause after approval but before display. Verify that the card is absent,
the popup is still eligible and the next qualifying break can display the card.
Scores 1–3 thank locally. Scores 4–5 also open the fixed store destination.
The extension never submits a rating. Selective routing requires store-policy
review before submission.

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
- YouTube feedback validation covers the stable expanded protected overlay, native callback activation for controls rejecting software DOM clicks, modern ad surfaces with Skip left available, expired daily skip and upgrade controls, policy uncertainty, Allowed Sites/backoff suppression, and live protected/expired transitions. Expired tests must retain zero registered dynamic protection scripts. Verify that manual activation targets only the requesting document.
- rollback requires a new higher extension version built from the known-good source and fresh browser evidence. Preserve storage schemas and independently revoke faulty signed overlays through the backend controls

License and trial preservation gate:
- parity releases must preserve `talonEntitlement` and `talonEntitlementSync` state
- paid, grace-period, trial, expired-trial, and unlicensed states must survive extension update without reset
- no store submission is allowed when entitlement, paid status, grace status, trial start, or trial expiry changes unexpectedly
