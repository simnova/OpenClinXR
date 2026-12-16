# Automated Asset Generation Pipeline (Historical Context)

**Note (2026-06 post reorg/purge):** Superseded by active snapshots (UI-XR consumer + peds materialization in AUTONOMOUS/PROJECT/worker, factory/ generators like encounter-materialization-*.ts + 05-28 evidence JSONs, M1 Max, gates false). See current-ref asset-pipeline.md, garment-*-2026-05-27.md, AGENTS.md. This long plan retained as current-ref for background only; trimmed for succinct/relevant (original exhaustive guidance now in code + artifacts + worker ownership).

Date: 2026-05-06 (original)
Status: Historical development-team guidance

## Goal (Historical)

Create station-specific 3D characters, clothing, room environments, props, equipment, speech/audio, gesture clips, and optimized runtime bundles in a repeatable way. The pipeline should maximize open and permissive technology while isolating copyleft or commercial tools behind non-runtime boundaries.

## Pipeline Overview (Historical)

```mermaid
flowchart LR
  Case["Scenario Case Spec"]
  Manifest["Asset Manifest"]
  Human["Human Generator"]
  Clothes["Clothing Authoring"]
  Skin["Skin/Texture Authoring"]
  Rig["Rigging And Retargeting"]
  Anim["Animation Clips"]
  Env["Environment Kit"]
  Optimize["Optimization Bake"]
  QA["Visual/Performance/License QA"]
  Registry["Asset Registry"]
  Runtime["Quest 3 WebXR Runtime"]

  Case --> Manifest
  Manifest --> Human
  Manifest --> Env
  Human --> Clothes
  Human --> Skin
  Clothes --> Rig
  Skin --> Rig
  Rig --> Anim
  Env --> Optimize
  Anim --> Optimize
  Optimize --> QA
  QA --> Registry
  Registry --> Runtime
```

## Internal Job Facade

Internal asset-generation jobs are exposed through the main API facade:

- `POST /internal/capabilities/:capabilityId/jobs`
- `GET /internal/capabilities/:capabilityId/jobs/:jobId`

Current zero-spend deterministic capabilities routed through this endpoint implementation:

- `character-generation`
- `medical-equipment-generation`
- `voice-asset-generation`
- `animation-generation`
- `asset-bake`

Worker placement rule:

- The default contract stays deterministic and zero-spend, and Python/native workers remain behind the main API tunnel/facade and stay separate from interactive provider swaps.
- `asset-capability-job-evidence` now records both declared worker artifact paths and whether those files are materialized in the local workspace. A deterministic contract pass can keep `readyForProductionAssets: false` while showing `allArtifactFilesMaterialized: false`, so aggregate gates do not mistake contract-only output locations for artifact-backed production assets.

## Queue Stages, Retry Checkpoints, And Shared Library Reuse

The queue tool now emits deterministic operational notes alongside each worker execution. Those notes are intended for offline review and do not imply any live provider, cloud worker, or production readiness claim.

- Stage flow is still `queued -> running -> succeeded | failed | review_blocked`.
- `queued_to_running` marks the handoff into the durable stage checkpoint.
- `running_to_succeeded` means the stage can advance after its checkpoint is written.
- `running_to_failed` keeps the stage retryable from the durable checkpoint.
- `running_to_review_blocked` pauses the stage at a human review gate instead of auto-retrying.
- Shared library hits use `reuse_cached_asset` and skip regeneration.
- Shared library misses use `regenerate_shared_asset`, and LRU-eviction misses use `regenerate_after_lru_eviction`.
- The execution payload surfaces these notes in `operationalNotes.stageNotes` and `operationalNotes.sharedLibraryNotes` so queue operators can see the retry boundary without consulting live provider state.

## Asset Manifest

Every station should produce an `asset_manifest` before any modeling work starts.

First implementation status:

- `packages/openclinxr/asset-registry` implements `AssetManifest`, `InMemoryAssetRegistry`, `evaluateAssetManifest`, `createEdChestPainPlaceholderManifests`, and `createScenarioPlaceholderManifests`.
- The first registry gate blocks assets with `copyleft_blocked`, `unknown`, or review-required license posture.
- The first registry gate blocks assets that have not reached `qa_ready`.
- The registry sums triangle, texture-memory and draw-call totals for each station and reports them. Neither per-asset nor station totals gate readiness: rendering runs server-side through OpenCloudXR (operator order 2026-12-16), so Quest 3 headset limits do not apply. An incomplete set of measured triangle counts still blocks (`station_triangle_measurements_incomplete`).
- ED chest pain placeholder manifests now cover the patient character, nurse character, and ED exam bay environment.
- The generic placeholder-manifest factory can materialize dev-ready, production-blocked manifests from every seed-bank scenario `assetNeeds` entry, allowing all 12 stations to be checked for readiness before real asset generation.
- These placeholders are runtime scaffolding only; they are not production clinical realism assets.
- The registry now includes a machine-checkable authoring tool matrix for Anny, Blender, MakeHuman outputs, Mesh2Motion, SkinTokens/TokenRig, StableGen, and Audio2Face. The matrix keeps authoring-time tools out of the production runtime, marks SkinTokens as a reviewed GPU sidecar candidate, and blocks StableGen until an explicit license exception exists.

```json
{
  "scenario_id": "ed_chest_pain_priority_v1",
  "asset_manifest_version": 1,
  "target_device": "quest_3_webxr",
  "license_policy": "permissive-runtime-only",
  "characters": [
    {
      "actor_id": "patient_robert_hayes_v1",
      "role": "patient",
      "age": 54,
      "body": { "height_cm": 178, "weight_kg": 92, "build": "stocky", "mobility": "limited_by_pain" },
      "skin": { "tone": "medium", "features": ["sweat", "mild_flushing", "stubble"] },
      "hair": { "style": "short", "color": "salt_and_pepper" },
      "clothing": ["hospital_gown", "non_slip_socks"],
      "emotion_profile": ["anxious", "pain", "guarded"],
      "animation_set": ["idle_pain", "clutch_chest", "short_breath", "look_to_family", "answer_question"],
      "voice_profile": "middle_aged_male_anxious_en_us"
    }
  ],
  "environment": {
    "environment_id": "ed_bay_v1",
    "room_kit": ["stretcher", "monitor", "iv_pole", "ecg_cart", "privacy_curtain", "wall_oxygen"],
    "lighting": "baked_fluorescent_ed",
    "audio_bed": ["ed_ambient_low", "distant_monitor_beep"]
  }
}
```

## Character Generation

Primary path:

1. Generate base body with Anny.
2. Export neutral mesh and shape metadata.
3. Map to the OpenClinXR canonical skeleton.
4. Apply age/body/mobility constraints from the asset manifest.
5. Export a neutral GLB and a source archive.

Fallback path:

1. Use MakeHuman/MPFB/MakeHuman CC0 assets where output licensing is verified.
2. Keep AGPL/GPL authoring code outside OpenClinXR.
3. Do not embed or distribute MakeHuman source code as part of the runtime.

Minimum character variants for the first 12-case bank:

- Adult male.
- Adult female.
- Older adult.
- Adolescent.
- Child.
- Pregnant or postpartum adult.
- Nurse.
- Physician/consultant.
- Family/caregiver.
- Interpreter/social worker.

## Skin And Texture Authoring

Preferred runtime-safe texture sources:

- Hand-authored Blender/PBR textures.
- CC0/CC-BY texture libraries with provenance.
- Anny/MakeHuman-compatible CC0 materials.

Optional isolated path:

- StableGen can be evaluated for offline texture generation only because it is GPL-3.0.
- Generated texture output must receive license review and provenance capture before entering the asset registry.
- StableGen code must not be embedded into OpenClinXR runtime, backend, or distributed tools.

Texture rules:

- Use KTX2/Basis compression for runtime textures.
- Use 2K max for hero characters in Quest 3 runtime.
- Use 1K for secondary actors.
- Use 512 or atlas tiles for props and background equipment.
- Add mipmaps for all runtime textures.
- Avoid transparent layered hair and complex alpha materials unless performance tested.

## Clothing Pipeline

Inputs:

- Role-specific clothing requirements from case specs.
- Institutional style guide for scrubs, coats, gowns, PPE, clinic clothing, and family clothing.
- Per-asset license metadata.

Recommended tools:

- MakeClothes for MakeHuman-compatible clothing where MIT plugin licensing and asset output are acceptable.
- Blender native cloth modeling for custom clothing.
- CC0/CC-BY clothing meshes only after provenance review.

Runtime rules:

- Bake cloth simulation into static meshes or clips.
- Avoid live cloth physics on Quest 3.
- Combine material slots aggressively.
- Produce LOD variants and collider simplifications.

## Rigging And Animation

Baseline:

- Use a canonical OpenClinXR humanoid skeleton.
- Retarget all body clips to this skeleton.
- Use blendshape targets for facial expressions and visemes.
- Store rig metadata in the asset registry.

Permissive tools:

- Mesh2Motion for browser-based rigging/animation export where it passes QA.
- SkinTokens/TokenRig as an offline research candidate for learned skeleton and skin-weight generation. Its documented local prerequisites are Python 3.11, CUDA, flash-attn, and an NVIDIA GPU with at least 14 GB memory, so it belongs in a GPU-backed asset worker or separate research environment, not the M4/Quest runtime path.
- Blender Rigify for authoring when output licensing is clean.

Machine-readable guard:

- `recommendedAssetPipelineTools` in `packages/openclinxr/asset-registry` records license posture, runtime placement, approval blockers, required output evidence, and prohibited uses for rigging and related asset tools.
- `evaluateAssetPipelineToolMatrix()` currently authorizes Anny, Blender, MakeHuman outputs, and Mesh2Motion for reviewed authoring output; keeps SkinTokens/TokenRig and Audio2Face as sidecar candidates; blocks StableGen without a legal exception; and allows no asset-generation tool as a production runtime dependency.

Commercial adapters:

- NVIDIA ACE/Audio2Face can be evaluated for facial animation and emotion-driven lip sync.
- Treat it as an optional adapter with vendor terms, not an open-source baseline.

Animation clip groups:

- Idle: neutral, anxious, pain, fatigued, guarded, confused, angry.
- Conversation: listen, answer, hesitate, look away, look to family, look to nurse.
- Clinical reaction: cough, shortness of breath, abdominal guarding, flinch, dizziness, tremor, crying.
- Team action: nurse enters, nurse points to monitor, consultant asks for summary, family interrupts.
- Environment: monitor alarm, door curtain movement, phone ringing, staff passing outside.

Runtime animation rules:

- Prefer pre-baked clips and lightweight blend trees.
- Drive only small emotion/gaze/viseme deltas at runtime.
- Do not generate body motion on the headset.
- Use audio-driven facial motion only after deterministic station performance passes.

## Environment And Equipment Kits

Each environment should be a kit of optimized reusable modules:

- ED bay.
- Inpatient ward room.
- Outpatient clinic room.
- Pediatrics exam room.
- ICU/rapid response bay.
- Telehealth station.
- Hallway handoff.
- Waiting room.

Clinical equipment library:

- Stretcher/bed with rails.
- Wall monitor.
- ECG machine and leads.
- IV pole and pumps.
- Oxygen cannula/mask.
- Stethoscope.
- Blood pressure cuff.
- Pulse oximeter.
- Thermometer.
- Crash cart.
- Medication cart.
- Laptop/EHR terminal.
- Hand sanitizer and PPE.
- Whiteboard.
- Exam stool and chairs.
- Curtains/doors/privacy divider.

All equipment must include:

- Asset ID and version.
- License.
- Triangle count.
- Material count.
- Collider type.
- Interaction zones.
- Clinical affordances.
- Whether it can appear in learner trace events.

## Optimization Bake

Use a deterministic build script around Blender and a permissive GLB conversion/construction path. The current legacy pinned local CLI is `gltf-pipeline` 4.3.1 (Apache-2.0), but the `@gltf-transform/core` Node API resolved at 4.3.0 is now the preferred replacement candidate for deterministic source-smoke evidence and runtime capability checks. Blender 5.1.1 is installed locally as GPL-licensed workstation tooling, and `pnpm asset:blender:bake` proves a headless clinical fixture GLB bake can run without external assets. Treat the `gltf-transform` CLI path as review-gated because its native Sharp/libvips dependency path remains license-sensitive.

Suggested build phases:

```text
1. validate-manifest
2. import-source-assets
3. normalize-scale-and-origins
4. assign-canonical-skeleton
5. bake-materials-and-lightmaps
6. generate-lod0-lod1-lod2
7. simplify-colliders
8. atlas-materials
9. compress-textures-ktx2
10. compress-geometry-meshopt
11. prune-unused-nodes
12. package-station-bundle
13. generate-qa-report
```

Legacy optimization command shape:

```bash
gltf-pipeline -i input.gltf -o output.glb -b
```

The preferred replacement smoke is:

```bash
pnpm asset:gltf-transform:smoke -- --output .agent-factory/gltf-transform-smoke-current.json
```

The legacy executable local smoke remains available until the removal/isolation decision is complete:

```bash
pnpm asset:gltf:smoke -- --output docs/openclinxr/gltf-pipeline-smoke-2026-05-03.json
```

Do not treat a successful conversion command as proof of runtime readiness. Runtime readiness requires headset FPS, memory, interaction, visual checks, and later compression/texture-bake evidence.

## Production Asset Evidence Ladder

Current machine-readable production-asset evidence:

- `pnpm asset:gltf:smoke:validate`
- `pnpm asset:gltf-transform:smoke:validate`
- `pnpm asset:blender:bake:validate`
- `pnpm asset:production:readiness -- --use-local-asset-evidence-fixture --output .agent-factory/asset-production-readiness-current.json`

Point-in-time smoke and benchmark outputs are disposable by default. Promote them into `docs/openclinxr` only when they are current evidence for an active product slice or a reusable template.
- `pnpm asset:capability:evidence:validate`
- `pnpm asset:production:readiness:validate`
- `pnpm asset:production:ladder -- --readiness .agent-factory/asset-production-readiness-fixture.json --output .agent-factory/asset-production-evidence-ladder-fixture.json`
- `pnpm asset:production:ladder:validate`
- `pnpm asset:production:artifact-evidence -- --output docs/openclinxr/asset-production-artifact-evidence-2026-05-06.json`
- `pnpm asset:production:artifact-evidence:validate`

The current readiness benchmark, ladder, and artifact-evidence manifest are intentionally blocked. They validate that the evidence shape exists, but the local asset fixture is contract-only evidence and is not artifact-backed production asset proof.

The ladder tracks these proof lanes:

- Generated human rigging.
- Skin and clothing provenance.
- Medical equipment library.
- Animation retargeting.
- LOD, texture, and collider budget.
- Multi-actor Quest 3 station budget.
- Artifact-backed production asset evidence.

All production asset readiness claims remain blocked until those lanes are backed by reviewed generated clinical character and equipment artifacts, provenance records, visual QA, and Quest budget evidence tied to those artifacts.

The artifact-evidence manifest defines the expected local proof paths under `.openclinxr/asset-production/ed-chest-pain/**` for neutral generated humans, skeleton binding, skin-weight QA, skin/clothing provenance, equipment GLBs, animation retargeting, LOD/texture/collider budgets, and Quest station budgets. The committed report uses the `reviewed_local_clinical_asset_fixture` tier and keeps every lane non-artifact-backed until those files exist and are reviewed production-source evidence.

The aggregate benchmark gate also loads the latest ladder and artifact-evidence reports, then surfaces lane blockers under `asset_production:ladder:*` and `asset_production:artifact_evidence:*`. This prevents placeholder Blender bake evidence or local fixture slots from satisfying production asset debt.

## QA Gates

Every station bundle must pass:

- License manifest complete.
- Source provenance complete.
- GLB loads in desktop browser.
- GLB loads on Quest 3 browser.
- Scene enters immersive WebXR mode.
- Minimum 72 FPS in station idle.
- No frame spikes above threshold during actor response.
- No missing textures.
- No oversized textures.
- No more than allowed draw calls.
- Colliders match visible objects.
- Text panels remain readable.
- Actor mouth/gesture sync acceptable in deterministic clips.
- Replay can reconstruct actor positions and environment state.

## Asset Registry Additions

Add these fields to `assets` or a dedicated `asset_versions` collection:

```json
{
  "asset_id": "patient_robert_hayes_v1_lod0",
  "asset_family": "patient_robert_hayes",
  "asset_type": "character",
  "source_tools": ["anny", "blender", "mesh2motion", "@gltf-transform/core", "gltf-pipeline-legacy"],
  "source_license_ids": ["apache-2.0", "cc0", "mit"],
  "forbidden_runtime_dependencies": ["stablegen-gpl3"],
  "gltf_url": "https://cdn.openclinxr.local/assets/patient_robert_hayes_v1_lod0.glb",
  "lods": [
    { "level": 0, "triangles": 42000, "distance_m": 0 },
    { "level": 1, "triangles": 18000, "distance_m": 3 },
    { "level": 2, "triangles": 6000, "distance_m": 7 }
  ],
  "textures": [
    { "id": "patient_robert_skin_2k", "format": "ktx2", "max_size": 2048 }
  ],
  "animation_clips": ["idle_pain", "clutch_chest", "answer_question"],
  "qa_status": "passed",
  "qa_report_id": "asset_qa_patient_robert_hayes_v1",
  "created_at": "ISODate"
}
```

## Runtime Loading Strategy

Station runtime should load in tiers:

1. Essential environment shell, lighting, and colliders.
2. Hero patient and primary nurse/family actors.
3. Equipment needed for traceable interactions.
4. Audio beds and animation clips.
5. Secondary props.

Quest 3 should never block the station on nonessential props. If an asset misses a performance or network deadline, load a simplified placeholder and record an asset degradation event.

## Apple Silicon 64 GB Local Workstation Mode (Current Target: M1 Max)

The current target workstation (Apple M1 Max with 64 GB RAM, this host machine) should be treated as:

- Asset generation workstation.
- Local LLM/ASR/TTS experimentation host.
- End-to-end demo server for one learner.
- Blender/ComfyUI or alternative animation experimentation machine.

M4 Max / M4 Pro 64 GB profiles are higher-end future workstations for heavier concurrent loads.

This (and similar Apple Silicon 64 GB class) should not define production infrastructure. Production should rely on pre-baked assets, managed storage/CDN, external model APIs or separately scaled inference, and lightweight orchestration.

## Sources

- `src-anny-github-2026`
- `src-makehuman-community-license-2026`
- `src-makehuman-makeclothes-github-2026`
- `src-blender-license-2026`
- `src-stablegen-github-2026`
- `src-mesh2motion-2026`
- `src-skintokens-github-2026`
- `src-nvidia-ace-audio2face-2026`
- `src-mdn-webxr-performance-2026`
- `src-npm-stack-metadata-2026-05-03`

## 2026-05-21 ED bay environment artifact checkpoint

The ED chest-pain station now has a local repo-authored environment evidence bundle generated by `pnpm asset:environment:generate` and validated by `pnpm asset:environment:validate`.

Outputs:
- `.openclinxr/asset-production/ed-chest-pain/environment/ed-exam-bay-shell.glb`
- `.openclinxr/asset-production/ed-chest-pain/environment/ed-exam-bay-layout.json`
- `.openclinxr/asset-production/ed-chest-pain/environment/equipment-placement-manifest.json`
- `.openclinxr/asset-production/ed-chest-pain/environment/quest-environment-budget.json`
- `docs/openclinxr/environment-artifacts-YYYY-MM-DD.json`

The WebXR app serves the shell at `/xr-assets/environment/ed-exam-bay-shell.glb` and loads it as `openclinxr.ed-chest-pain.environment-shell.generated-glb`, included in copied `sceneAssetEvidence`. This is local fixture evidence for visual iteration only; it is not production environment readiness, Quest readiness, clinical visual validity, or scoring evidence.


## Historical GLB migration 20261029

Archive contains 10 unique GLBs under 11 logical paths (ten canonical
entries plus one alias).
Manifest: `tools/openclinxr/evidence/asset-store/historical-glb-migration-20261029.json`.

### Retrieval

Byte consumers call `readHistoricalBytes(logicalPath, manifest)`.
The committed manifest maps the logical path to `storeRef`
(`store:<sha256>/<basename>`). Actual bytes load through the existing
SHA-verifying store reader and fail closed on missing or corrupt content.

### Configuration

Store root precedence: explicit `options.storeRoot`, then
`process.env.OPENCLINXR_ASSET_STORE`, then `manifest.storeRoot`.
Unit tests pass a temp fixture root. The manifest default is a
local-development default only; deployed/CI consumers must supply an
accessible content store explicitly
(`options.storeRoot` or `OPENCLINXR_ASSET_STORE`).

### Cold checkout

A checkout without the external store can validate mapping structure
without binary bytes, with an explicit external-unavailable note. Byte
reads fail RED until the store is mounted. This does not claim the whole
citation gate or CI is green: actual original-78 missing references remain.
Hosted CI availability of the store is not claimed here.

### Citation overlay

Eleven exact paths resolve (ten canonical entries plus one alias).
Unrelated missing cited paths remain RED. No broad exclusion added.

## Tara factory-finish GLB archival 20261102

Per the 2026-11-02 operator decision the four GLBs from run
`tara-20261009T211555Z` are NOT repaired and NOT allowlisted. They are
archived unrepaired to the local content store through the existing
SHA-verifying store reader (`store:<sha256>/<basename>`, resolved by
`tools/openclinxr/evidence/asset-store/resolve-store-ref.ts`).
Manifest: `tools/openclinxr/evidence/asset-store/historical-glb-migration-20261102.json`.
Store root: `/Volumes/files/openclinxr-assets/store/redtara-20261102`.

Original path mapping (deleted paths on the left, store bytes on the right):

- `tools/openclinxr/asset-pipeline/skin/factory-finish/runs/tara-20261009T211555Z/attempt/final-rest-source.glb`
  -> `store:f97822ba39813b8e301398b8fb3eb2594270b0a0e0d6d7c226009035055ca481/final-rest-source.glb` (39399712 bytes)
- `tools/openclinxr/asset-pipeline/skin/factory-finish/runs/tara-20261009T211555Z/mpfb-peds-parent-aisha.glb`
  -> `store:f6656b88fe8c61644f2f7f07e0a04e1b334b858284b099ae2ce620b4f820ec92/mpfb-peds-parent-aisha.glb` (39300204 bytes)
- `tools/openclinxr/asset-pipeline/skin/factory-finish/runs/tara-20261009T211555Z/attempt/finished.glb` and
  `tools/openclinxr/asset-pipeline/skin/factory-finish/runs/tara-20261009T211555Z/mpfb-peds-parent-aisha.motion-bind.glb`
  are byte-identical (`cmp`; both sha256 `d6a36ce29e5430763f04554d6352a9df525c8f72c0c92ed7d3d048148ec6beeb`, 45477004 bytes).
  The manifest records the motion-bind basename as canonical and `finished.glb`
  as its alias, mirroring the duplicate-alias shape of the 20261029 migration.

All four `sourceCommit` values are `780d9f85c9104b0f105f337edeb7b9b4d377f63f`
(`git log -1 --format=%H` on each path). The historical ledgers under
`tools/openclinxr/evidence/factory-skin-publication-result/` keep their
original path text as history; no test or code reads those files through the
deleted paths, so no store overlay was added to them.

## Store-held runtime assets 20261216

Operator 2026-12-16: "large assets should be stored in asset store". Every file over 5 MiB that
git tracked on that date (62 GLBs, 1,967,132,696 bytes: cast GLBs, body-LOD tiers, room shells,
candidates, cagematch and TRELLIS evidence) left the tree. History is unchanged.

Git keeps, per asset, the entry in `tools/openclinxr/asset-store/runtime-assets.json`
(path, sha256, bytes, git blob id, provenance sidecar, recipe files), the provenance sidecar and
the recipe. Only the bytes move. `pnpm assets:check` and the spine `assets` check refuse an entry
whose provenance or recipe is untracked or missing, whose bytes are tracked, or whose path is not
in the generated `.gitignore` block.

Bytes live at `<store>/sha256/<sha256>/<basename>` (`<store>` = `OPENCLINXR_ASSET_STORE` or
`/Volumes/files/openclinxr-assets/store`), read through the 0cbf775dd reader
(`resolve-store-ref.ts`), which re-hashes.

| command | does |
|---|---|
| `pnpm assets:materialize` | writes each manifest path from the store (APFS clone, no extra space), else from the git blob; verifies sha256; never overwrites a file that differs unless `--force`. Runs as root `postinstall` with `--offline`. |
| `pnpm assets:ingest <path>... [--provenance f] [--recipe f]` | records rebuilt bytes in the store and manifest; new paths need `--provenance`. `pnpm lod:rebuild` calls it for the source and both tiers. |
| `pnpm assets:check` | the recipe/provenance and untracked checks above. |
| `pnpm assets:publish-ci <path>...` | pushes `refs/openclinxr-assets/<blob id>` so CI can fetch bytes that were never committed. |

CI has no store. `.github/workflows/ci.yml` runs `pnpm assets:materialize --from git --strict`:
the partial clone fetches each blob from origin by the id the manifest records. The 62 assets
moved on 2026-12-16 are all in history, so they need no publishing. Bytes ingested later are not
in any commit; run `pnpm assets:publish-ci` for them before pushing, or CI fails at that step.

The large-file guard refuses any staged file over 5 MiB; no allowlist entry exempts it. Its fix
line names `pnpm assets:ingest`.
