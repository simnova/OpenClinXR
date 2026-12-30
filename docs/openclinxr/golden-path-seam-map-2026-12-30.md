# Golden path phase 0.5: seam map between the HTTP session runtime and the synced XR room

Read-only spike record, 2026-12-30. Answers the five questions of golden-path phase 0.5 (design PR #897, sections 3, 4 and 12) with file and line evidence on current `main`. The learner leg is the synced XR room (Patrick, 2026-12-30 4:13 PM ET). No product code was changed for this map; the bridge it names is product work tracked under INT-OCL-GOLDEN-PATH.

Grounding: worktree of `simnova/OpenClinXR` `main` at `caee03030b` ("Two compilers can no longer write one package's dist at the same time", 2026-12-30). All line numbers below are from that commit.

Not SSOT; the code wins on conflict. Claim boundary: architecture findings for the golden-path suite only; not clinical validity, exam equivalence, Quest readiness, or scoring evidence.

## 1. The two worlds at a glance

| | HTTP session runtime | xr-sync room (Colyseus) |
|---|---|---|
| Entry | `apps/api` Hono app; `/sessions/:stationRunId/*`, `/exam-runs`, `/reviews` | `createEncounterServer` (`packages/openclinxr/xr-sync-server/src/server.ts:186`); hosted by the API under `/exam-room` or standalone |
| Learner turns | `POST /sessions/:stationRunId/actor-response` (`packages/openclinxr/rest/src/routes/encounter-session-routes.ts:326`) | WebSocket intents `select-actor`, `utterance-start`, `utterance-end{text}` (`packages/openclinxr/xr-sync-server/src/room.ts:329`) |
| Dialogue | Scenario runtime + model gateway; `OPENCLINXR_SCRIPTED_REPLIES=1` gives authored lines | C3 scripted reply table + authored topic answers from the dialogue seed bank; no model call |
| Timing | Exam-run phase events admitted by `POST /exam-runs/:examRunId/phase-events` | Server phase clock (doorway, encounter, note, closed, break) from the bound blueprint |
| Trace | `/sessions/:stationRunId/trace-events`, review packets, assembled-review-packet | `<traceDir>/<roomId>.conversation-trace.json` + `exam-session.review-index.json` |
| Review | `/reviews` workbench (HTTP packets), faculty adjudication | Replay server (`replayDir`) + `/faculty-review` console (`?sync=ws://...`) |

The two trace/review worlds never read each other's files. No route in the API reads the room's `traceDir`, and no room or replay server reads the HTTP persistence sink.

## 2. Q1 — how an approved case becomes a station of an assembled exam

**Authoring and approval (HTTP, exists).**

- Draft: `POST /admin/authored-scenarios` saves a draft; a client cannot self-approve — `coerceAuthoredScenarioWrite` demotes `status: "approved"` to `"draft"` and strips client-asserted approved review gates (`packages/openclinxr/case-approval/src/scenario-review-promotion.ts:576-596`; route at `packages/openclinxr/rest/src/routes/authoring-routes.ts:52-95`).
- Submit for review: `POST /admin/authored-scenarios/:scenarioId/versions/:version/submit-for-review` (registered at `authoring-routes.ts:442`; catalog `packages/openclinxr/rest-lib/route-catalog/src/route-catalog-data.ts:56`). Submitting never approves.
- Four gates: GraphQL `submitScenarioReview` (`packages/openclinxr/graphql/src/schema.graphql:33`) is resolved in `createAdminGraphqlRoot` at `packages/openclinxr/rest/src/api-route-support.ts:948-1000`; promotion to `approved` happens only when all four gate roles — clinical, psychometric, legal, simulationQa (`scenario-review-promotion.ts:269`) — hold approved decisions for exactly this content identity (`scenarioStatusForReview`, `scenario-review-promotion.ts:157`; stage-1 basis built from the four decisions, `scenario-review-promotion.ts:308-370`). Admin UI: the review gate panel records the four decisions with rationale (`packages/openclinxr/ui-route-admin-lib/review-promotion/src/scenario-review-gate-panel.tsx:445-463`; gate order asserted in `packages/openclinxr/ui-route-admin/src/admin-routes.test.ts:32-39`).

**Assembly (HTTP, exists; GraphQL mutation is schema-only).**

- Pool: `buildExamAssemblyScenarioPool` = fixture bank union persisted authored scenarios; only `status === "approved"` authored cases (plus the pediatrician rule RV1 and retirement rule) enter (`packages/openclinxr/rest-lib/exam-assembly/src/exam-assembly-pool.ts:35-78`). An authored approved case therefore reaches assembly the moment it is promoted.
- Form: `POST /exam-forms` (catalog `route-catalog-data.ts:87`; handler `packages/openclinxr/rest/src/routes/exam-routes.ts:74-104`) builds the pool, `createDefaultClinicalSkillsBlueprint(pool, { stationCount })` (default `STEP2CS_STATION_COUNT` 12), `selectExamStationScenarios`, keeps only `status === "approved"` members, then `assembleExamForm({ examFormId, blueprint, scenarios })` (`packages/openclinxr/exam-assembly/src/assembly.ts:258`) and persists via `saveExamForm`. The form carries `stationRefs` (order, scenarioId, scenarioVersion), `status: "ready_for_review"`, `coverage.stationCount.ok`, `assemblyIssues`.
- GraphQL `assembleExamForm` is declared in the schema (`schema.graphql:31`) and has a generated document (`packages/openclinxr/graphql/src/documents/assemble-exam-form.graphql`), but **no resolver exists**: `AdminGraphqlRootValue` (`packages/openclinxr/graphql/src/index.ts:59-105`) has no `assembleExamForm` field and `createAdminGraphqlRoot` (`api-route-support.ts:874-1041`) implements none. The mutation is schema-only; REST `POST /exam-forms` is the only working assembly entry.
- Run: `POST /exam-runs` (`ASSEMBLED_EXAM_RUNS_PATH`, `packages/openclinxr/rest-lib/exam-assembly/src/assembled-exam-paths.ts:8`; handler `packages/openclinxr/rest/src/routes/assembled-exam-run-routes.ts:69-133`) requires `consentAccepted`, a learner id, the exam form **in the body** (must be `ready_for_review` with `coverage.stationCount.ok` true and no `assemblyIssues` — `parseApprovedForm`, `assembled-exam-run-routes.ts:427-441`) and a matching `timingPlan` (from `GET /exam-blueprints/step2cs-seed/timing-plan`, `exam-routes.ts:45-48`). It binds stations as `<examRunId>:station:<order>` and persists the run aggregate; idempotent, with resume decisions from the admitted phase events.

**Admin UI path: partial, no assembly or run start.**

- The `/exam-forms` workbench (`packages/openclinxr/ui-route-admin/src/seed-blueprint-workbench.tsx:402-647`) shows the seed blueprint, readiness, station queue, timing and snapshots. Its only write actions are "Create review snapshot" (`POST /exam-blueprints/step2cs-seed/station-run-queue/snapshots`, `seed-blueprint-workbench.tsx:247-260`) and the rehearsal panel (`POST /exam-forms/rehearsal`, `packages/openclinxr/ui-route-admin/src/exam-form-rehearsal-panel.tsx:33-60`). There is no control that calls `POST /exam-forms` to assemble a form and none that calls `POST /exam-runs` to start a run.
- `/exam-codes` (`packages/openclinxr/ui-route-admin/src/exam-codes-panel.tsx`) creates learner sign-in codes for an exam form id (`POST /exam-codes`, `packages/openclinxr/rest/src/routes/exam-code-routes.ts:118-169`), but the operator must already know a form id; nothing upstream in the UI assembles one.

## 3. Q2 — starting the synced room with the exam's blueprint, stations, scenarios, seeds, timing and trace dir

**The room can take all of it — as server config.** `createEncounterServer` options (`packages/openclinxr/xr-sync-server/src/server.ts:37-164`): `examBlueprint` (C15; refuses boot together with `stations` or `timing`, `server.ts:249-261`), `scenarios` (C16; one approved scenario per sorted slot, requires the blueprint, `server.ts:262-274`), `dialogueSeeds` (C23; requires live scenarios, `server.ts:275-280`), `timing` (C6), `traceDir` (C4 trace persistence), `replayDir`/`replayStepMs` (C10), `scoreDir`/`reviewRubric` (C13), `noteMaxChars` (C11), `speechRecognizer` (C33), `checkpointStore`/`checkpointDir` (restart resume). All are server-bound only: client `roomOptions.timing/.phase/.traceDir/.stationId/.stationIndex` are never read (`packages/openclinxr/xr-sync-server/src/room.ts:247-249`). `parseExamBlueprint` accepts exactly the `@openclinxr/shared-schemas` `ExamBlueprint` that `@openclinxr/exam-assembly` builds (`packages/openclinxr/xr-sync-server/src/exam-blueprint.ts:1-22`), and `parseScenarioCasts` mirrors `assembleExamForm`'s slot mapping (`packages/openclinxr/xr-sync-server-lib/topic-menu/src/scenario-cast.ts:8-11`).

**The API-hosted room passes none of it.** With `OPENCLINXR_EXAM_ROOM=1` (`examRoomEnabled`, `apps/api/src/api-bootstrap.ts:131-134`), `apps/api/src/server.ts:34-64` attaches the room to the API's own HTTP server under `EXAM_ROOM_PATH_PREFIX = "/exam-room"` (`api-bootstrap.ts:122`), sharing the API auth secret and a checkpoint dir (`server.ts:53-59`; `resolveExamRoomCheckpointDir`, `api-bootstrap.ts:137-141`). It passes **no** `examBlueprint`, `scenarios`, `dialogueSeeds`, `timing`, `traceDir` or `scoreDir`. Consequences for that room: no blueprint means no station clock and no rotation (C1-C5 "brief" behaviour), the default physician/patient roster replaces the case cast (`room.ts:287-292`), replies come from the C3 scripted table only (no authored topic answers), and with `traceDir` null it writes no conversation traces and no review index (`room.ts:232-236`) — nothing for `/faculty-review` or a replay server to read.

**The standalone dev server loads a one-station dev fixture, not an exam.** `packages/openclinxr/xr-sync-server/src/dev-server.ts:102-106` boots from `resolveDevStack` (`packages/openclinxr/xr-sync-server-lib/dev-stack/src/dev-stack.ts:20-78`): `XR_SYNC_SCENARIO` (default `ed_chest_pain_priority_v1`), `XR_SYNC_ENCOUNTER_SECONDS` (default 900), `XR_SYNC_DOORWAY_SECONDS` (default 1), a synthetic one-slot blueprint `bp-dev-<scenarioId>` (`dev-stack.ts:53-68`), and the shipped scenario castable-approved ("Local dev only", `dev-stack.ts:69-70`). `XR_SYNC_TRACE_DIR` opts into persistence (`dev-server.ts:44-46`). These env vars apply only here, not to the API-hosted room.

**Missing link.** Nothing converts the HTTP world's `ExamForm` (+ timing plan + approved scenarios + dialogue seed bank) into the room's server config on the API host, and no env or route lets an operator point the API-hosted room at an assembled exam. The conversion pieces all exist and are tested (C15/C16/C19/C23 suites in `packages/openclinxr/xr-sync-server/src/`), but the API host never calls them.

## 4. Q3 — how a learner reaches the room from the approved case

**"Try this case in the room" links to the case, not to a room.** After faculty review completes, the review gate panel and new-case flow render the link (`scenario-review-gate-panel.tsx:487-493`; `packages/openclinxr/ui-route-admin/src/new-case-flow.tsx:2024`), built by `buildTryCaseInRoomUrl` as `<xrBaseUrl>/?scenarioId=<id>` — http/https base, no query or fragment allowed (`packages/openclinxr/ui-route-admin-lib/review-promotion/src/try-case-in-room.ts:11-33`). It never appends `encounterSync`.

**Without `?encounterSync=`, ui-xr joins no room.** The shell resolves `?scenarioId=` through the learner address — `GET /scenarios/:id`, newest **approved** version only, learner view with the clinical block and hidden facts stripped (`packages/openclinxr/rest/src/routes/authoring-routes.ts:97-166`; resolver `packages/openclinxr/xr-scene/src/explicit-learner-case.ts:63-67`). The typed box then talks HTTP: the direct utterance box is enabled exactly while `window.__openClinXrEncounterSync?.state !== "joined"` and submits through `POST /sessions/:stationRunId/actor-response` (`apps/ui-xr/src/main.ts:4332-4352`).

**With `?encounterSync=ws://...`, the join machinery exists.** `isEncounterSyncSearch` gates the import (`packages/openclinxr/xr-sync-client/src/encounter-sync-flags.ts:19-21`; `main.ts:4353-4354`); `connect` does `client.joinOrCreate("encounter")` (`packages/openclinxr/xr-sync-client/src/index.ts:221-231`; room name `ENCOUNTER_ROOM_NAME = "encounter"`, `room.ts:54`). When `VITE_OPENCLINXR_API_BASE_URL` is configured, the shell mints a 60-second ticket via `POST /exam-room/tickets` (purpose `learner`, room `encounter` — `main.ts:4355`; `packages/openclinxr/xr-station-lib/station-api/src/api-client.ts:283-284`; route `packages/openclinxr/rest/src/routes/exam-room-ticket-routes.ts:27-75`; HS256 ticket with 60-second TTL, `packages/openclinxr/auth/src/jwt.ts:9,35-76`). On the shared host the room's WebSocket URL is `ws://<host>:<port>/exam-room` (`packages/openclinxr/xr-sync-server/src/xr-sync-host1-shared-host.test.ts:106`), with matchmaking under `/exam-room/matchmake/...` and the API keeping `/exam-room/tickets` for itself (`server.ts:376-396`, test lines 91-118).

**Nothing generates that URL for the learner.** The ws URL must be hand-written into `?encounterSync=`; no admin link, route or setting derives it from the API base. And even a hand-built `?scenarioId=X&encounterSync=ws://127.0.0.1:8787/exam-room` today joins the API-hosted room of section 3: a generic room with the default roster, while the shell renders the case it loaded over HTTP — the room's own `scenarioId`/cast come from its server config (`room.ts:268-292`), which is empty. The two sides are not reconciled anywhere.

**Exam codes sign a learner in, but do not carry a room.** `POST /exam-codes/sign-in` returns a learner token scoped to the form (`exam-code-routes.ts:184+`), which ui-xr uses as its API bearer token (`main.ts:1381-1382`) and hence for ticket minting — but the learner still needs the room URL from somewhere else.

## 5. Q4 — where the room writes traces, and how /reviews and /faculty-review read them

**Room writes (all server-config `traceDir`; review-safe by construction).**

- Per-station conversation trace `<traceDir>/<roomId>.conversation-trace.json`: flushed on room dispose and on server close (`room.ts:232-236,451-459`; `server.ts:481-489`); records reply ids, cues, tags and emotions — never session ids or reply text.
- Session review index `<traceDir>/exam-session.review-index.json`: written once when the last station closes (or terminally fails), one entry per station in station order, each linking its trace file basename, phases, turn ends, note facts and blueprint id (`packages/openclinxr/xr-sync-server/src/session-review-index.ts:9-29,50-52,67-116`; driven from `room.ts:461-482` `handleStationClosed`).
- Patient notes `<roomId>.patient-note.json` (`session-review-index.ts:96`) and faculty scores `<scoreDir>/<stationId>.faculty-score.json`, the score dir required to sit beside, never inside, the replay dir (`server.ts:342-344`).
- Checkpoints `<checkpointDir>/active-encounter-checkpoints.json` for restart resume (`server.ts:234-237`).

**HTTP review surfaces read the HTTP persistence, not the room's files.**

- `/reviews` (Review Replay workbench) reads station review packets and trace events over `GET /sessions/:stationRunId/review-packet` and `/trace-events`, falling back to the persistence sink (`packages/openclinxr/rest/src/routes/review-routes.ts:21-50`), and the assembled world over `GET /exam-runs/:examRunId/assembled-review-packet` (`packages/openclinxr/ui-route-admin/src/review-replay-workbench.tsx:316-322`).
- `/faculty-review` (`FacultyReviewRoute`, `packages/openclinxr/ui-route-admin/src/faculty-review-console.tsx:190-195`) takes `?sync=ws://...` and joins that server's **review lobby** (`roomOptions: { reviewLobby: true }`). A live server refuses lobby joins (`room.ts:241-243,350-352`); the lobby exists only on a **replay server**, i.e. one booted with `replayDir` pointing at a trace dir holding a C9 index plus traces (`server.ts:329-372`; loader `packages/openclinxr/xr-sync-server/src/station-replay-loading.ts`). The console renders lobby stations/scores and finalizes sign-off via `finalize-review` (`faculty-review-console.tsx:125-150`).

**So the room's evidence reaches faculty only through a separately booted replay server pointed at the same `traceDir`.** No API route exposes the room's trace dir or boots a replay server from it; and since the API-hosted room has no `traceDir` (section 3), the room the API actually hosts produces no faculty-readable evidence at all.

## 6. Q5 — does the room refuse hidden-fact probes?

**HTTP guardrail (exists).** The live model call never sees hidden facts: `generateActorResponse` passes `hiddenFacts: []` (`packages/openclinxr/scenario-runtime/src/actor-turn-generation.ts:256`); seed canaries stay in the evaluator (`packages/openclinxr/model-gateway/src/index.ts:141`). Authored context channels refuse hidden truth: `channelCarriesHiddenTruth` / `requireAcknowledgeableChannel` throw "hidden truth cannot reach the learner" (`packages/openclinxr/scenario-runtime/src/context-channel/evaluate.ts:118-146,169-175`), and learner-safe channels only are offered (`evaluate.ts:96-116`). The learner scenario view strips hidden facts and the clinical block (`authoring-routes.ts:97-107`).

**Room: structural refusal, no explicit guardrail, untested.**

- The room's scenario cast never reads hidden facts at all: `castForScenario` consumes only scenarioId, title, status, actors' `actorId`/`displayName`/`openingUtterance`/`role`, `emotionPolicy`, `eventSchedule`, `requiredTraceTags`, `reviewRubric` (`scenario-cast.ts:91-148`). The room holds no hidden-fact text to leak.
- Authored dialogue seeds attach a playable line only when `safetyExpectation === "responds_from_visible_facts"`; seeds marked `"blocks_hidden_truth_probe"` (used across the fixture bank, e.g. `packages/openclinxr/scenario-fixtures/src/ob-preeclampsia.ts:223`) contribute no answer (`packages/openclinxr/xr-sync-server-lib/topic-menu/src/topic-answers.ts:117-152`, the attach at 150-152). A probe phrase therefore matches nothing and falls to the authored fallback line or the C3 scripted row with tag `utterance_unmatched` (`matchUtterance`, `topic-answers.ts:170-200`; reserved tag at line 27).

So the room cannot leak a hidden fact through authored content — the refusal is structural (nothing authored to say), not a runtime check: seed validation checks only the safety enum's membership, not whether a "responds_from_visible_facts" line itself quotes a hidden fact, and no test in `xr-sync-server` exercises a hidden-fact probe end to end. The design doc's `@GP-R3` finding stands: HTTP has the guardrail; the room has structure without a guard, and it is unverified.

## 7. Map of existing and missing links

| Link | Status | Where it breaks |
|---|---|---|
| Author draft → submit → four-gate approval | Exists | — (`authoring-routes.ts`, `scenario-review-promotion.ts`, gate panel) |
| Approved case → assembly pool | Exists | `exam-assembly-pool.ts:35-78` |
| Pool → exam form | Exists, REST only | `POST /exam-forms` (`exam-routes.ts:74-104`); GraphQL `assembleExamForm` has no resolver (`graphql/src/index.ts:59-105`) |
| Form → exam run | Exists, API only | `POST /exam-runs` (`assembled-exam-run-routes.ts:69-133`); no admin UI control |
| Assembly or run start from the admin UI | Missing | `/exam-forms` workbench has snapshot + rehearsal only (`seed-blueprint-workbench.tsx:447-478`) |
| Assembled exam → room server config | Missing | API host passes no blueprint/scenarios/seeds/timing/traceDir (`apps/api/src/server.ts:53-59`); dev server passes a one-station fixture (`dev-stack.ts:53-77`) |
| Approved case → learner URL with a room | Missing | "Try this case in the room" stops at `?scenarioId=` (`try-case-in-room.ts:32`); nothing emits `?encounterSync=` |
| Learner ticket → room join | Exists | `POST /exam-room/tickets` + `connect` (`exam-room-ticket-routes.ts`, `xr-sync-client/src/index.ts:221-231`) |
| Shell case ↔ room cast reconciliation | Missing | Room cast from server config (`room.ts:268-292`); shell case from HTTP (`explicit-learner-case.ts`); no shared source once both are live |
| Room traces → faculty review | Exists only via a separately booted replay server | `replayDir` boot (`server.ts:329-372`); API-hosted room writes no traces at all |
| Room traces ↔ `/reviews` HTTP packets | Missing | Two disjoint stores; no reader on either side |
| Hidden-fact refusal in the room | Structural only, untested | `topic-answers.ts:150-152` attaches nothing for probe seeds; no runtime guard, no room test |

## 8. Smallest product changes that close the seam

Ordered by size; each is independently landable and testable through public surfaces.

1. **Boot the API-hosted room from an assembled exam.** In `apps/api`, when `OPENCLINXR_EXAM_ROOM=1`, resolve an exam form (and its timing plan) from the API's own persistence and pass the converted config to `createEncounterServer`: `examBlueprint` (the form's blueprint — `parseExamBlueprint` already accepts it), `scenarios` (the form's approved stationRefs resolved through the pool), `dialogueSeeds` (the scenario seed bank), `traceDir`, plus the existing `checkpointDir`. Smallest shape: extend `ExamRoomEnvironment` (`api-bootstrap.ts:125-129`) with a form id + trace dir setting and read the form through the same `buildExamAssemblyScenarioPool` + `assembleExamForm` path `POST /exam-forms` uses, so the room and the REST form cannot diverge. This one change gives the room the case's cast, station clock, rotation, authored answers and review-safe traces.
2. **Emit the learner's room URL.** Let the learner-facing link carry the sync address: either extend `buildTryCaseInRoomUrl` callers to append `encounterSync=ws://<api>/exam-room` when the room is enabled, or (cleaner) add a small read-only route (for example `GET /exam-room` or a field on an existing status route) that returns the room's WebSocket URL, so ui-admin builds the link from one source instead of two configured bases. `connect` already accepts any ws base URL, including the prefixed shared-host form.
3. **Reconcile shell case and room cast.** Once (1) lands, the room's snapshot `scenarioId` and the shell's `?scenarioId=` case should agree by construction (same form); add the one assertion to the suite rather than new product code. If per-run rooms ever diverge from the single configured form, a `resumeKey`/run-scoped room naming decision is needed — flagged, not designed here.
4. **Hidden-fact guardrail in the room (hardening).** At boot (or seed-attach time), refuse any `responds_from_visible_facts` seed whose line normalizes onto a hidden fact of the cast scenario — the same comparison `channelCarriesHiddenTruth` makes for context channels (`evaluate.ts:169-175`) — plus one room test that a probe phrase never yields a hidden-fact line. Closes the `@GP-R3` gap.
5. **Trace read-back for the API-hosted room.** With `traceDir` set (1), the room writes the C9 index and traces next to the HTTP persistence; a follow-up can expose a replay boot from that dir for `/faculty-review`. Deferable: the replay server already exists and the suite can boot it directly.

## 9. Recommended launcher for the suite

**Reuse `tests/openclinxr/helpers/assembled-exam-harness.ts` admin-serve — yes, for ui-admin — but not its "server" mode for room scenarios.** Measured facts:

- `admin-serve` (harness lines 583-645) serves the built ui-admin bundle and reverse-proxies `/exam-runs`, `/sessions`, `/runtime`, `/voice`, `/admin`, `/scenario-bank`, `/exam-blueprints`, `/health`, `/providers` to the harness API (lines 591-601). It does **not** proxy `/exam-room` — its plain-fetch proxy cannot carry a WebSocket upgrade — and does not serve ui-xr. That is fine: room traffic should not go through it.
- The harness "server" mode (lines 558-579) boots the production startup's `fetch` listener on its own `node:http` server. It bypasses `apps/api/src/server.ts`'s shared-server wiring, so `OPENCLINXR_EXAM_ROOM=1` has no effect there: the room never boots in harness server mode.

Recommendation for the phase-1 stack, matching the design doc's section 5:

1. **API + room in one process**: spawn `apps/api/src/server.ts` (tsx) with `OPENCLINXR_EXAM_ROOM=1`, `OPENCLINXR_SCRIPTED_REPLIES=1`, `OPENCLINXR_EXAM_ROOM_CHECKPOINT_DIR` (and, after product change (1), the form/trace settings). Learners and the suite reach the room directly at `ws://127.0.0.1:<port>/exam-room`; no proxy hop. Use memory persistence by default and the file-sink harness pattern (or MongoDB) only for restart-survival scenarios.
2. **ui-admin through the existing `admin-serve` mode unchanged** — it already injects the faculty auth header for assembled-review-packet fetches (lines 613-616).
3. **ui-xr** (visual lane only): serve the built bundle the same way or via Vite with `VITE_OPENCLINXR_API_BASE_URL` pointing at the API, so ticket minting works; pass `?encounterSync=ws://127.0.0.1:<port>/exam-room` in the scenario URL.
4. **Until product change (1) lands**, room scenarios that need a blueprint boot a standalone room with `createEncounterServer({ examBlueprint, scenarios, dialogueSeeds, traceDir, ... })` exactly the way the xr-sync-server C15-C23 suites and the spine replay check do; the suite records that the learner leg ran on a separately booted room, which is precisely the frontier the design wants visible.

## 10. Not tested

- No runtime was booted and no request was sent for this spike: every finding is read from source at `caee03030b`. Line numbers move with the next commit; the file paths and symbol names are the stable anchors.
- `POST /exam-forms` and `POST /exam-runs` were traced through their handlers and existing tests (`assembled-exam-run-routes.test.ts`, `exam-form-rehearsal.test.ts`, the acceptance harness spec), not re-executed here.
- The GraphQL `assembleExamForm` resolver absence is asserted from the resolver root type and the generated schema; the mutation was not executed against a live server to capture the exact error text.
- Room hidden-fact behaviour is asserted from `applyDialogueSeeds`/`matchUtterance` source and the seed-bank fixtures; no probe utterance was sent to a live room (that is the suite's `@GP-R3`).
