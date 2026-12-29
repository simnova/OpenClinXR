# Security Audit Exceptions

Date: 2026-05-21
Status: No active security audit exceptions; active package-manager overrides and version-pinned license inventory normalizations are recorded below.

## Policy

OpenClinXR runs `pnpm audit --audit-level=high` as part of `pnpm verify`. Production-only and dev-only checks are available through `pnpm security:audit:prod` and `pnpm security:audit:dev`.

`pnpm security:audit-policy` validates that the hard audit scripts remain in the default verification path and that any future high or critical audit exception is recorded in a machine-checkable form before it is allowed to coexist with audit evidence.

To preserve a point-in-time audit evidence artifact, run:

```bash
pnpm security:audit:snapshot
```

or run manually:

```bash
pnpm audit --json > docs/openclinxr/security-audit-YYYY-MM-DD.json
pnpm security:audit-policy -- --audit-json docs/openclinxr/security-audit-YYYY-MM-DD.json --output docs/openclinxr/security-audit-policy-YYYY-MM-DD.json
```

Current retained snapshot: `docs/openclinxr/security-audit-2026-08-02.json` + `docs/openclinxr/security-audit-policy-2026-08-02.json` (high+ critical clear; low/moderate only). Re-run `pnpm security:audit:snapshot` after dependency/lockfile changes or before release milestones.

## Audit Cadence (Backlog-Tracked)

Run a recurring point-in-time snapshot at least weekly (or after any dependency lockfile change) and keep evidence in `docs/openclinxr/`.

Recommended cadence:

- **Weekly baseline:** after dependency reviews, or at least every Tuesday.
- **Post-change snapshot:** immediately after any dependency update that changed lockfile inputs.
- **Before major milestones:** run one extra snapshot before any proposal handoff that changes verification posture.

Command:

```bash
pnpm audit --audit-level=high --json > docs/openclinxr/security-audit-YYYY-MM-DD.json
pnpm security:audit-policy -- --audit-json docs/openclinxr/security-audit-YYYY-MM-DD.json --output docs/openclinxr/security-audit-policy-YYYY-MM-DD.json
```

Update both the timestamped file references in this document and the validation worker matrix when a newer snapshot replaces the prior one.

Detailed cadence steps also live in:

- [docs/openclinxr/security-audit-cadence.md](security-audit-cadence.md)

Exceptions are allowed only when all of the following are recorded here:

- Advisory ID or GHSA.
- Affected package and dependency path.
- Why upgrade, removal, replacement, or pnpm override is not immediately feasible.
- Compensating control or blast-radius note.
- Owner.
- Review-by date.
- Planned removal condition.

If any active exception is needed, replace `None.` under Active Exceptions with this table shape:

| Advisory | Package | Severity | Affected | Fixed | Rationale | Owner | Review-by | Removal condition |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |

Any pnpm audit ignore must link back to an exception entry in this file. Any package-manager override must be recorded under Active Package Manager Overrides.

## License Policy Gate

OpenClinXR runs:

```bash
pnpm security:licenses
```

The gate reads `pnpm licenses list --json`, fails on AGPL/GPL/LGPL/SSPL/non-commercial/proprietary/unknown/unlicensed dependency records, applies only version-pinned license-file normalizations recorded in this file, and reports review-only licenses separately. Historical license reports are not retained as active evidence by default; rerun `pnpm security:licenses` for current posture.

## Active Exceptions

None.

## Active Package Manager Overrides

| Package | Pinned version | Rationale | Owner | Review-by | Removal condition |
| --- | --- | --- | --- | --- | --- |
| `"@drawcall/uikitml"` | `0.1.10` | IWSDK 1.2.0 (and 1.3.0-rc.0) pins `@drawcall/uikitml` 0.1.8, published without a licence. Upstream relicensed to MIT on 2026-11-18 and 0.1.10 (same dependencies) declares it. Sidecar only (apps/arena/ui-xr-iwsdk-spike). | security-posture-steward | 2027-03-18 | Remove when the IWSDK sidecar resolves `@drawcall/uikitml >=0.1.10` without a root override or the sidecar spike is removed. |
| `brace-expansion` | `5.0.12` | Force transitive minimatch users onto the patched 5.x line that resolves brace-expansion DoS advisories (GHSA-q2hr-2g5m-vwhr / GHSA-qhr7-859c-m2p7 / GHSA-6j4f-fj2g-mc7p; compatible floor >=5.0.11 high, 5.0.12 also clears moderate 1240103). | security-posture-steward | 2026-10-21 | Remove when all lockfile paths resolve `brace-expansion >=5.0.12` without a root override. |
| `minimatch@9>brace-expansion` | `2.1.7` | Path-specific pin for minimatch 9 (glob/@donmccurdy/caporal) onto brace-expansion 2.1.7 while the default override remains on the 5.x line (GHSA-q2hr / GHSA-qhr7 / GHSA-6j4f on the 2.x line; floor >=2.1.6 high, 2.1.7 also clears moderate 1240101). | security-posture-steward | 2026-10-21 | Remove when minimatch 9 consumers resolve `brace-expansion >=2.1.7` without a path override. |
| `fast-uri` | `3.1.9` | Force AJV's transitive URI parser onto the patched 3.x line (GHSA-7p8r host confusion; GHSA-5jgf / GHSA-f65p / GHSA-fph4 / GHSA-jqff SSRF and host-confusion; GHSA-qw65 authority injection; floor >=3.1.7 high, 3.1.8 also clears moderate GHSA-hrr3; stay 3.x not 4.x). | security-posture-steward | 2026-10-21 | Remove when `ajv` or the lockfile resolves `fast-uri >=3.1.8` without a root override. |
| `form-data` | `4.0.7` | Force transitive form-data (gltf-transform / node-fetch types) onto the CRLF-injection fix. | security-posture-steward | 2026-09-01 | Remove when all lockfile paths resolve `form-data >=4.0.6` without a root override. |
| `hono` | `4.13.28` | Keep API and mock voice server on the patched Hono release for GHSA-88fw. | security-posture-steward | 2026-09-01 | Remove when every workspace package and transitive path resolves `hono >=4.12.25` without a root override. |
| `immutable` | `5.2.1` | Force graphql-codegen / relay-compiler transitive immutable onto the patched 5.1.8 line. | security-posture-steward | 2026-09-01 | Remove when codegen paths resolve `immutable >=5.1.8` without a root override. |
| `ip-address` | `10.7.7` | Force express-rate-limit transitive resolution in the IWSDK dev-tool spike onto the patched release (GHSA-mwp4-54f8-5fhr; compatible floor >=10.3.1 high; moderates up to 10.7.1 remain follow-up) while preserving the isolated sidecar evaluation. | security-posture-steward | 2026-10-21 | Remove when the IWSDK dev-tool path resolves `ip-address >=10.3.1` without a root override or the sidecar spike is removed. |
| `js-yaml` | `4.3.3` | Force cosmiconfig / graphql-codegen transitive js-yaml onto the patched 4.x line (GHSA-5p4m-2wfm-xmqj; GHSA-2883-xcg3-v3hh; floor >=4.3.2; stay 4.x not 5.x). | security-posture-steward | 2026-10-21 | Remove when all lockfile paths resolve `js-yaml >=4.3.2` without a root override. |
| `postcss` | `8.5.35` | Force Vite/Vitest transitive postcss onto the source-map path traversal fix (floor >=8.5.18); Vite 8.4.6 requires ^8.5.35. | security-posture-steward | 2027-03-18 | Remove when all lockfile paths resolve `postcss >=8.5.18` without a root override. |
| `protobufjs` | `8.8.1` | Force Cesium/gltf-pipeline transitive protobufjs onto the patched release. | security-posture-steward | 2026-09-01 | Remove when `gltf-pipeline` is removed/isolated or remaining GLTF tooling resolves `protobufjs >=8.4.1` without a root override. |
| `qs` | `6.17.2` | Force transitive Express/MCP/IWSDK dev-tool resolution onto the patched release that resolves the qs prototype pollution advisory. | security-posture-steward | 2026-09-01 | Remove when all lockfile paths resolve `qs >=6.15.2` without a root override. |
| `react-router` | `8.5.5` | Align ui-admin and any transitive react-router consumers on the smallest 8.x fixed line for the Dec 2026 advisories (audit 1250825 GHSA-2rq8-3rm6-2w8f and 1250827 GHSA-qhgm-jj2j-75wj high floor >=8.5.1; also clears 1251042 GHSA-x8j4-g9rr-8j87 high floor >=8.3.1 and moderates floor >=8.4.0). Requires React >=19.2.7. | security-posture-steward | 2027-06-19 | Remove when ui-admin declares `react-router >=8.5.1` without a root override. |
| `sharp` | `0.35.5` | Force gltf-transform CLI and IWSDK dev-tool sharp onto the libvips advisory floor >=0.35.5 (GHSA-rgj7-g3m4-5g8c patched >=0.35.4; GHSA-wq5f-xc86-pv6w / CVE-2026-96889 patched >=0.35.5) while those tools remain local/dev-only. | security-posture-steward | 2026-09-01 | Remove when `@gltf-transform/*` and IWSDK paths resolve `sharp >=0.35.5` without a root override, or sharp is isolated behind a capability gate. |
| `parse5` | `8.1.1` | Force jsdom (vitest) and `@pmndrs/uikitml` transitive parse5 onto the smallest patched release (GHSA-wp8c-jm64-5g84 high low-surrogate pairing DoS; floor >=8.1.1; no patched 7.x exists). | security-posture-steward | 2027-06-19 | Remove when jsdom and `@pmndrs/uikitml` resolve `parse5 >=8.1.1` without a root override. |
| `shell-quote` | `1.11.0` | Force graphql-codegen transitive shell-quote onto the patched release for the critical newline-escape advisory (GHSA-pqg4-j6r4-53mv audit 1241332; floor >=1.11.0). | security-posture-steward | 2026-10-21 | Remove when codegen paths resolve `shell-quote >=1.11.0` without a root override. |
| `three` | `0.184.0` | Keep IWSDK sidecar and production XR packages on one reviewed Three.js version while `@iwsdk/core` permits a broad Three.js range. | frontend-platform-lead | 2026-09-01 | Remove when all workspace packages declare the same exact Three.js version without a root override. |
| `undici` | `7.30.5` | Force vitest/jsdom transitive undici onto the patched 7.30.x line (prior GHSA-4cwx cache disclosure; GHSA-rfgv DoS; GHSA-w293 TLS bypass; fresh HIGH GHSA-xjj6-f33q-929c excessive content-encodings DoS floor >=7.30.1). | security-posture-steward | 2026-11-24 | Remove when vitest/jsdom paths resolve `undici >=7.30.1` without a root override. |
| `vite` | `8.4.6` | Keep workspace Vite (apps + vitest) on one version above the patched 8.1.6 floor (GHSA-587h-7wmj-h5pm high plus GHSA-698v / GHSA-r825 moderates). Vite 8.4.6 resolves its own `rolldown ~1.6.0`. | security-posture-steward | 2027-03-18 | Remove when all workspace packages and vitest resolve `vite >=8.1.6` to one version without a root override. |
| `ws` | `8.23.4` | Keep mock realtime voice server and transitive GraphQL/IWSDK WebSocket paths on the smallest fixed 8.x line (audit 1251030 GHSA-37g9-w4hg-h9qr high unbounded automatic pong memory exhaustion floor >=8.23.0). | security-posture-steward | 2027-06-19 | Remove when all workspace packages and transitive lockfile paths resolve `ws >=8.23.0` without a root override. |
| `"@fastify/busboy@3"` | `3.2.7` | Scoped pin for @whatwg-node/node-fetch transitive @fastify/busboy onto the patched 3.2.x line (GHSA-xjh9-v7x6-24jw multipart boundary DoS; GHSA-x8mw-p69m-v3mx prototype-named part DoS; floor >=3.2.1). | security-posture-steward | 2026-10-21 | Remove when codegen loader paths resolve `@fastify/busboy >=3.2.1` without a scoped override. |
| `browserslist@4` | `4.28.7` | Scoped pin for babel/helper-compilation-targets transitive browserslist onto the patched 4.28.x line (GHSA-c83g-rgw3-j3cx OOM; GHSA-73wf-gq98-2v4g stats crash; floor >=4.28.7). | security-posture-steward | 2026-10-21 | Remove when toolchain paths resolve `browserslist >=4.28.7` without a scoped override. |
| `follow-redirects@1` | `1.16.2` | Scoped pin for mongodb-memory-server-core transitive follow-redirects onto the smallest patched 1.16.x line (audit 1244003 GHSA-mrwp-f3q8-3g9p high cross-realm sensitiveHeaders bypass floor >=1.16.2; supersedes 1.16.1 pins for GHSA-q3jh-wrc6-jgq8 / GHSA-8r9p-f939-6h3c). | security-posture-steward | 2027-06-19 | Remove when data-source paths resolve `follow-redirects >=1.16.2` without a scoped override. |
| `cross-spawn@7` | `7.1.1` | Scoped pin for @gltf-transform/cli > caporal > glob > foreground-child transitive cross-spawn onto the smallest patched 7.x line (audit 1250823 GHSA-ghv9-86vm-4v8m critical batch-file command injection floor >=7.1.0; 1251581 GHSA-w3gc-668g-rf8f high floor >=7.1.1; 1251546 GHSA-m6qr-m48x-3xhh high floor >=7.1.0). Parent range ^7.0.6 admits 7.1.1, but the lockfile pin kept 7.0.6 and `pnpm update cross-spawn` resolves latest 7.1.2, so the scoped override pins the smallest fixed version. | security-posture-steward | 2027-06-19 | Remove when gltf-transform CLI paths resolve `cross-spawn >=7.1.1` without a scoped override. |
| `nanoid@3` | `3.3.18` | Scoped pin for vite/postcss transitive nanoid onto the patched 3.3.x line (GHSA-28wg-ghj8-5hjv negative-size loop; GHSA-2v37-7h3g-55p8 zero-size loop; floor >=3.3.18; stay 3.x not 6.x). | security-posture-steward | 2026-10-21 | Remove when build paths resolve `nanoid >=3.3.18` without a scoped override. |
| `smol-toml@1` | `1.9.1` | Scoped pin for knip transitive smol-toml onto the patched 1.7.x line (GHSA-7w5x-hrqm-74c2 malformed TOML DoS; floor >=1.7.1 minor 1.6->1.7 dev-only). | security-posture-steward | 2026-10-21 | Remove when hygiene paths resolve `smol-toml >=1.7.1` without a scoped override. |
| `source-map-js@1` | `1.2.2` | Scoped pin for vite/postcss transitive source-map-js onto the patched 1.2.x line (GHSA-68fv-2mgg-jv7q indexed source-map section DoS; floor >=1.2.2). | security-posture-steward | 2026-10-21 | Remove when build paths resolve `source-map-js >=1.2.2` without a scoped override. |
| `"@graphql-tools/executor-legacy-ws@1"` | `1.1.36` | Scoped pin for @graphql-tools/url-loader transitive executor-legacy-ws onto the smallest patched 1.x line (audit 1243659 GHSA-434m-5hcj-pxf3 high per-request connection parameters persist into later authentications floor >=1.1.36; also clears moderate 1243660 GHSA-mp66-8ww2-pcwm; supersedes 1.1.35 pin for GHSA-6fw5-9hq8-w87g). | security-posture-steward | 2027-06-19 | Remove when codegen url-loader paths resolve `executor-legacy-ws >=1.1.36` without a scoped override. |
| `"@graphql-tools/utils@11"` | `12.0.2` | Scoped pin for @graphql-codegen/cli transitive @graphql-tools/utils onto the 12.x line (prior GHSA-7mx3-vvmw-hjmv mergeDeep prototype pollution; fresh HIGH GHSA-c4qx-w738-7hr3 mergeIncrementalResult prototype pollution floor >=12.0.2). | security-posture-steward | 2026-11-24 | Remove when codegen paths resolve `@graphql-tools/utils >=12.0.2` without a scoped override, or upstream codegen supports the utils 12 line natively. |
| `"@graphql-tools/utils@12"` | `12.0.2` | Scoped pin for graphql-codegen url-loader->executor-legacy-ws transitive @graphql-tools/utils 12.x onto the patched 12.0.2 line (fresh HIGH GHSA-c4qx-w738-7hr3 mergeIncrementalResult prototype pollution floor >=12.0.2; direct 12.x path stays on 12.0.1 without this override). | security-posture-steward | 2026-11-24 | Remove when url-loader paths resolve `@graphql-tools/utils >=12.0.2` without a scoped override. |
| `body-parser@2` | `2.4.0` | Scoped pin for Express transitive body-parser 2.x onto the patched 2.4.0 line (fresh HIGH GHSA-27r3-jxmh-p828 compressed trailing-bytes DoS floor >=2.4.0; stay 2.x, no major upgrade). | security-posture-steward | 2026-11-24 | Remove when Express paths resolve `body-parser >=2.4.0` without a scoped override. |
| `dompurify` | `3.5.2` | Force transitive dompurify (cesium via gltf-pipeline) onto the smallest patched 3.x line (audit 1251537 GHSA-hrxw-jjj6-2g2j high SAFE_FOR_TEMPLATES nested-form bypass floor >=3.5.0; also clears moderate 1251466 GHSA-qm7q-q8h9-jg8q floor >=3.4.18 and supersedes 3.4.17 pin for GHSA-mrv2-3pqr-j5jr). | security-posture-steward | 2027-06-19 | Remove when lockfile paths resolve `dompurify >=3.5.0` without a root override. |
| `zod@4` | `4.6.6` | Scoped pin for transitive zod 4.x onto the patched 4.6.6 line (fresh HIGH GHSA-mrhx-c7xc-m3w5 oversized-collection memory floor >=4.6.6; stay 4.x, no major upgrade). | security-posture-steward | 2026-11-24 | Remove when lockfile paths resolve `zod@4 >=4.6.6` without a scoped override. |

## Active License Inventory Normalizations

These are not copyleft, vulnerability, or audit-ignore exceptions. They normalize package records where `pnpm licenses list --json` reports `Unknown` because `package.json` says `SEE LICENSE IN LICENSE`, while the installed package contains MIT license text and the upstream repository records the same MIT license text.

| Package | Version | Reported by pnpm | Effective license | Evidence | Removal condition |
| --- | ---: | --- | --- | --- | --- |
| `@pmndrs/handle` | `6.6.29` | `Unknown` | MIT | Installed `LICENSE`; [pmndrs/xr LICENSE](https://github.com/pmndrs/xr/blob/main/LICENSE) | Remove when pnpm reports MIT or package metadata uses a standard SPDX license. |
| `@pmndrs/pointer-events` | `6.6.29` | `Unknown` | MIT | Installed `LICENSE`; [pmndrs/xr LICENSE](https://github.com/pmndrs/xr/blob/main/LICENSE) | Remove when pnpm reports MIT or package metadata uses a standard SPDX license. |
| `@pmndrs/uikit` | `1.0.64` | `Unknown` | MIT | Installed `LICENSE`; [pmndrs/uikit LICENSE](https://github.com/pmndrs/uikit/blob/main/LICENSE) | Remove when pnpm reports MIT or package metadata uses a standard SPDX license. |
| `@pmndrs/uikit` | `1.0.66` | `Unknown` | MIT | Installed `LICENSE`; [UIKitML sidecar evidence](uikitml-spatial-text-sidecar-2026-05-05.md); [pmndrs/uikit LICENSE](https://github.com/pmndrs/uikit/blob/main/LICENSE) | Remove when pnpm reports MIT, package metadata uses a standard SPDX license, or the UIKitML sidecar spike is removed. |

## Active Review-Only License Findings

These are not blockers and are not audit exceptions. They remain visible because they carry terms that are acceptable for local sidecar evaluation but should be revisited before production packaging.

| Package | Version | Reported by pnpm | Evidence | Removal condition |
| --- | ---: | --- | --- | --- |
| `@pmndrs/msdfonts` | `1.0.66` | `SIL OPEN FONT LICENSE Version 1.1 OR OFL` | Installed `LICENSE`; [UIKitML sidecar evidence](uikitml-spatial-text-sidecar-2026-05-05.md) records Roboto under Apache-2.0 and listed Google Fonts under SIL OFL 1.1. | Remove when UIKitML sidecar spike is removed, or replace with a narrower reviewed font subset before production spatial UI adoption. |

## Dependency Pinning Gate

As of 2026-05-03, every OpenClinXR package manifest uses exact external dependency versions or explicit local workspace/file/link protocols. This is enforced by:

```bash
pnpm agent:pins
```

Supporting checks run during the decision:

- `pnpm audit --audit-level=high`: no known vulnerabilities found.
- `pnpm licenses list --json`: license inventory generated for local dependencies; no active AGPL/GPL runtime exception was added.
- `pnpm security:licenses -- --output docs/openclinxr/dependency-license-policy-2026-05-03.json`: 493 dependency license records checked, 0 blockers, 7 review-only findings.
- `pnpm knip --version`: `6.11.0`.
- `pnpm e18e-cli --version`: `0.5.0`.

## Dependency Decisions With No Exception

- `@gltf-transform/cli@4.3.0` remains dev-only and review-gated because its CLI dependency path installs `sharp@0.34.x` and native `@img/sharp-libvips-*` packages. Do not promote the CLI path into production/runtime adoption without an explicit license review.
- `@gltf-transform/core` resolved at `4.3.0` is the preferred local Node API replacement candidate for deterministic GLB source-smoke evidence. It avoids relying on the blocked GLTF Transform CLI path and is already used by humanoid/asset tooling.
- `gltf-pipeline@4.3.1` remains the legacy pinned local GLB conversion/optimization CLI because it is Apache-2.0 and passes the current license gate. Do not remove it until `pnpm hygiene:e18e:summary`, `pnpm peers check`, and `pnpm hooks:strict` show that removal or isolation is safe and beneficial.

## Build Script Approval Notes

No dependency build scripts have been explicitly approved through `pnpm approve-builds` in this slice. pnpm reported ignored build scripts for development dependencies such as `esbuild`, `mongodb-memory-server`, and `protobufjs`; those remain package-manager defaults rather than local allow-list exceptions.

## Historical Exceptions

None.
