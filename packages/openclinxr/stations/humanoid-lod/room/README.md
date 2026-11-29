# Build room and approach GLBs

Run the station command for a complete actor package. This builder is independently executable for geometry and texture qualification.

```bash
node packages/openclinxr/stations/humanoid-lod/room/build.mjs \
  --source actor.glb --profile actor-profile.json --output tiers
```

The builder writes `room.glb`, `approach.glb` and `room-receipt.json`. The receipt records source and output hashes, texture changes, per-primitive triangle counts, protected triangle counts and the applied strategy. An identical input fallback is identified by its source hash. With small or fully protected actors `distinctTiers` can be false.

Supply a GLB 2.0 with an embedded buffer and at least one skinned mesh. Embedded Meshopt views and uncompressed views are supported. The builder preserves node, primitive and material ordering, joint hierarchy, inverse bind matrices, animation samples, morph target ordering and texture bindings. Unsupported primitive encodings, interleaved/shared geometry and Draco primitives can retain their original geometry. Unsupported embedded image encodings remain at original resolution. Inputs with external resources or unknown buffer extension semantics are rejected before output.

## Profile

- `regions[]` defines named rest-local boxes using three-axis `min` and `max` arrays. `meshNames` or `materialNames` limits the test to those glTF names. `fullMaterialNames` holds matching primitives at their original geometry across the asset. Triangle bounding boxes overlapping a selected box are preserved exactly, including winding. Optional regional patching metadata such as `feather` is owned by the detail builder and uses the same outer bounds.
- `tiers.room` and `tiers.approach` accept `textureMax` in pixels along the longest edge, `textureMaxByImage` for overrides keyed by glTF image index, `textureKeepImageIndices`, `retainRatio` in (0,1], `errorLimit` in asset local units, and optional `decimateMaterialNames`. A texture cap of zero keeps native images. A per-image cap can also be zero, and the keep list takes precedence. The default profile keeps all triangles and attempts 512 px and 2048 px texture caps at room and approach respectively.
- Geometry edits retain the original rows for surviving positions, normals, UVs, joints and weights. All active morph rows stay represented. If a candidate removes a protected source triangle or vertex, the primitive is kept at source geometry. When compaction is supported, old triangle corners must round-trip through the vertex remap, and sparse morph keys are remapped to the same binary delta values.
- Supported PNG and JPEG roles are resized within bounds. Color maps use sRGB transfer functions and exact area weights. Masked and blended color also weights RGB by alpha, while opaque materials preserve RGB independently. Tangent normals are renormalized and scalar data maps retain numeric channels. Unknown and mixed material roles keep source images. A resized image must reduce payload bytes to be selected.

| Actor | Source bytes | Room bytes and triangles | Approach bytes and triangles |
| --- | ---: | --- | --- |
| W2 | 60,060,284 | 19,591,116 and 341,776 | 23,775,768 and 484,188 |
| Tara | 15,791,300 | 7,285,036 and 73,012 | 8,383,420 and 73,012 |

W2 used geometry plus textures. Tara used the texture-only fallback in both tiers because its skin indices share one compressed buffer view with other primitives. The W2 geometry boxes differ from the original prototype. Its four decoded albedo maps matched the previously tested 256 px images exactly, and its eight normal and roughness maps differed by at most one 8-bit channel value. The room builder verifies file structure and protected data. The station's playback and visual checks determine which tiers to use at each distance.

An independent uncompressed W2 input exercised the geometry path with the same triangle counts as the Meshopt W2 outputs. The builder retains the input compression mode.
