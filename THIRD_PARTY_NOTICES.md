## Third-Party Notices

Last updated: 2026-11-14

Talon Defender is distributed under `GPL-3.0-or-later` and includes third-party code and data.

## Core Code And Assets

### uBlock Origin / uBlock Origin Lite derived code
- Source:
  - https://github.com/gorhill/uBlock
  - https://github.com/uBlockOrigin/uBOL-home
- License: GPL-3.0-or-later
- Notes:
  - GPL notices are preserved in relevant source files.

### CodeMirror bundle (`lib/codemirror/cm6.bundle.ubol.min.js`)
- Source: `lib/codemirror/README.md`
- License: MIT

### CSS Tree (`lib/csstree/css-tree.js`)
- Source package: `css-tree`
- License: MIT

### RegexAnalyzer (`lib/regexanalyzer/regex.js`)
- Source and license note: `lib/regexanalyzer/README.md`
- Notes:
  - Used by the packaged uBO Lite offscreen custom-filter compiler.

### Inter font (`css/fonts/Inter`)
- Source: https://github.com/rsms/inter
- License: SIL Open Font License 1.1

### Country flags (`img/flags-of-the-world/*`)
- Source: https://flagpedia.net/
- License note: public-domain/commercial-use statement in `img/flags-of-the-world/README`

## Bundled Filter Lists In Distributed Extension Packages

Compiled rulesets bundled in release packages are the manifest-backed set in `manifest.json`:
- the five default upstream rulesets and three Talon-authored default rulesets
- additional non-default privacy, mobile, LAN, and annoyance rulesets
- the public-safe regional language rulesets declared for locale auto-enable
- documented upstream exclusions in `rulesets/ruleset-license-policy.json` are not bundled

The reviewed `2026.820.1159` uBO Lite source adds CERT Polska's `pol-3`
warning-list dataset. Talon does not bundle it because explicit redistribution
and commercial-use terms for the data feed were not found; the BSD-3-Clause
license on the related tooling repository does not establish a license for the
dataset itself.

The Peter Lowe list is excluded from this package. Its publisher lists the
McRae General Public License at https://pgl.yoyo.org/license/.

The authoritative upstream source and license map for every bundled ruleset is:
- `rulesets/ruleset-license-policy.json`

The local 0.1.20 candidate uses the reviewed Chromium `2026.1110.1816`
compiled data. The `kor-1` source changed from List-KR Classic to
FilteringDev/filterslists-KO; its GNU GPLv3 license and source are recorded
in that map. Existing excluded lists remain excluded. Upstream redirect
descriptors `freestar_pubfig.js` and `google-ima-dai.js` have no resource files
in the pinned build, so the custom compiler rejects them as unpackageable
targets rather than creating broken redirects.

License-policy gate file: `rulesets/ruleset-license-policy.json`

## Corresponding Source

For every released extension version `X.Y.Z`, corresponding source is published at:
- `https://github.com/talondefender/talon-defender/tree/vX.Y.Z`
- `https://github.com/talondefender/talon-defender/archive/refs/tags/vX.Y.Z.tar.gz`
