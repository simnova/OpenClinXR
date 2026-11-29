# Regional detail assets

Build an optional texture payload for a generated room GLB. The payload restores original texture samples on the region of an existing skinned actor. It reuses the room model's skeleton, morph targets, vertex data and animation mixer. Each profile declares one or more regions to let the room builder preserve geometry independently of the chosen textures.

```sh
node packages/openclinxr/stations/humanoid-lod/asset/build.mjs \
  --source /path/to/native.glb --room /path/to/room.glb \
  --profile /path/to/profile.json --region face --out /path/to/output
```

The output contains `receipt.json`, `manifest.json`, and `regional-detail.bin` when the selected materials need a texture upgrade. The bundle stores its manifest in the existing W2F1 format. `build.mjs` also exports `buildRegionDetail` for the station's build entry.

## Author a region

```json
{
  "regions": [{
    "name": "face",
    "min": [-0.18, 1.4, -0.18],
    "max": [0.18, 1.9, 0.31],
    "feather": [0.065, 0.08, 0.035],
    "materialNames": ["body-skin"],
    "fullMaterialNames": ["eyes", "teeth", "tongue", "lashes"]
  }]
}
```

Bounds and feather are expressed on raw glTF mesh-local rest positions. Feather distances apply inward on each of the paired box faces. Use a common local coordinate system or separate region profiles for meshes with different local coordinate systems. Optional `meshNames` limits the blended region to named glTF meshes. Named full materials keep all geometry using those materials and upgrade those surfaces at full weight. Use unique glTF material names. The example W2 and Tara profiles include compatible station room tiers. Tara’s profile raises the denim albedo cap separately from the other room textures. The 512 px denim map passed the 10 ft capture with the other eligible textures at 256 px. The 1024 px denim map passed the 3 ft capture with the other eligible textures at 512 px.

Selected source and room triangles are compared by their oriented corner data, including every retained vertex attribute and sparse or dense morph delta. A region is rejected if its triangles, mesh-to-material assignments, animation keyframe samples, bind matrices, or scene graph differ. The checks allow vertex-row compaction and reject topology changes inside the selected bounds.

## Texture handling

The generator restores changed standard PBR material maps, including color, normal, roughness, metalness, occlusion and emissive. Byte-identical room maps are skipped. Extension maps must already match native in the room GLB. Use the room profile's `textureKeepImageIndices` for those maps.

For compatible PNGs, the generator copies only the source cells touched by selected triangle UV bounds. It combines cells into a lossless atlas when doing so saves allocation and bytes. It preserves the source PNG color metadata and copies a 16-texel apron for mip levels 0–4. The receipt records the separate byte and cell counts. Direct groups deliver original embedded PNG, JPEG or WebP files, with the same spatial blend on shared materials. A direct group can therefore include some off-region source texels. UV transforms, different texture sizes, wrapping and filtering modes, and encoded size determine which path a group uses.

The current builder requires single-file glTF 2.0, indexed or non-indexed triangles, float32 local positions, and one compatible source/room material and rig graph. It decodes embedded core and EXT_meshopt_compression buffer views. Draco geometry, external image URLs, changed KTX textures and changed shader-extension textures require another preparation path.
