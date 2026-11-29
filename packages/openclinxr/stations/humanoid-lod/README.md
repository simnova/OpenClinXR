# Humanoid LOD station

Build a portable set of room, approach, and full-detail assets from a skinned humanoid GLB. An optional anatomy profile adds independently downloadable detail for named regions. The station keeps the source rig and animation bindings and preserves the original GLB as the full tier.

## Build a catalog

```sh
pnpm --filter @openclinxr/station-humanoid-lod build:asset \
  --source /path/to/actor.glb \
  --profile /path/to/profile.json \
  --out /path/to/new-output
```

Omit `--profile` for a texture-only ladder with the source triangle count. That catalog has no anatomical regions. The default texture limits are 512 px for room and 2048 px for approach. A tier whose transforms produce no changes uses the original bytes. Use `--profile w2` or `--profile tara` with the matching source actor to reproduce the authored examples.

The station takes glTF 2.0 binary mesh assets with embedded buffers and images. It publishes the new output directory after the builder receipts and output hashes agree. Output includes `manifest.json`, `tiers/{room,approach,full}.glb`, and a receipt recording the transforms actually applied. Regional bundles are `regions/<name>.bin` with a payload manifest and receipt. The catalog’s asset URLs resolve relative to its own URL, so the entire directory can move to a different web path.

## Describe the anatomy

An anatomy profile lists named volumes in the raw glTF mesh position coordinates. Use the matching [W2 profile](asset/profiles/w2.json) or [Tara profile](asset/profiles/tara.json) as a template. Each `regions` entry has a name, three-component `min` and `max`, and an optional per-axis inward `feather`. Use `meshNames` or `materialNames` to select source primitives. Use `fullMaterialNames` for materials wholly inside the region, such as eyes or teeth. Geometry in the selected volume and named materials stays protected while the room builder attempts to simplify eligible geometry elsewhere.

Tier settings accept `textureMax`, `retainRatio`, `errorLimit`, and optional `decimateMaterialNames`, `textureKeepImageIndices`, and per-image `textureMaxByImage` overrides. For example, `"textureMaxByImage": {"14": 512}` sets a 512 px limit for image index 14 in the source glTF. A zero cap keeps that image at source resolution. When the builder cannot verify a reduction, the receipt records the geometry or source fallback it used. A region whose textures already match the source is listed under `roomSatisfiedRegions`. A regional build that cannot preserve its inputs is listed under `unavailableRegions` with the full tier as its inspection fallback. For rendering evidence, measure an authored profile and its selected camera distances separately.

## Load in a renderer

The compiled browser API uses Three.js r184. Serve the catalog with its tiers and regions under the same HTTP path. Fetch the catalog once and resolve the selected tier or named inspection region. Resolution only constructs URLs.

```ts
import {
  applyRegionalUpgrade,
  loadHumanoidLodCatalog,
  resolveHumanoidLodSelection,
} from "@openclinxr/station-humanoid-lod"

const { catalog, url } = await loadHumanoidLodCatalog("/actors/patient/manifest.json")
const room = resolveHumanoidLodSelection(catalog, url)
const actor = await appGLTFLoader.loadAsync(room.asset.url.href)

// Call only when a face upgrade is requested by distance or exam intent.
const face = resolveHumanoidLodSelection(catalog, url, { region: "face" })
if (face.regional) {
  const upgrade = await applyRegionalUpgrade(actor, face.regional.url, {
    expectedSha256: face.regional.sha256,
    signal: approachAbort.signal,
  })
  // Keep this handle for the retreat or next regional selection.
  releaseDetail = upgrade.dispose
}
```

Apply a regional bundle only to the catalog's room tier. Keep the current actor and its animation active during loading. The optional `prepare` callback receives the incoming textures and a synchronous `withMaterials` helper for staging the renderer’s compilation before activation. The [live preview](preview/README.md) demonstrates per-frame uploads, asynchronous compile, first-draw readiness, cancellation, retreat and reuse of the same actor. One named bundle is active per actor. Call the release handle before switching regions. A whole-body exam selects `{ tier: "full" }` explicitly. For a requested region without a usable bundle, honor the tier returned by the resolver, which may be the full actor.

Validate the renderer's shader and sampler budget with the station’s active lights before enabling inspection. The Tara verification fixture uses a shadow-casting key plus live fill and rim and tests both key directions. If the renderer detects a prewarm failure, let the `prepare` callback reject to retain the room materials. If the first draw fails after activation, call `dispose()` and keep the last supported tier or explicitly request the native fallback. The station loader leaves the inspection readiness decision with the renderer.
