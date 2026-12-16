# Corpus assets

- `makehuman_male.glb` — the male MakeHuman body (mesh `base`) with its `eyebrow010`, `high-poly`
  (eyes) and `short02` (hair) proxies and the skeleton's joint positions, posed in the file's
  rest pose. Derived from `public/avatar/male.glb` in
  [munhkuu/forma](https://github.com/munhkuu/forma), whose README states its avatars are
  MakeHuman bodies (CC0). MakeHuman's output models and system assets are CC0 1.0. Re-exported
  here (uncompressed, unskinned) by `../gltf.py` to keep the corpus small (~400 KB);
  the original is meshopt-compressed and quantized, which `test_meshopt.py` and the loader cover.
- `side-part_envelope.json` — a silhouette envelope recovered from a turnaround sheet rendered
  from this repository's own side-part groom (`test_hair_from_reference.py` flow).
- `meshopt_fixtures.json.gz` — compressed streams and their decoded bytes, produced by the
  reference encoder and decoder of [meshoptimizer](https://github.com/zeux/meshoptimizer)
  (npm 1.3.0, MIT License, Copyright (c) 2016-2026 Arseny Kapoulkine) from synthetic data.
  Regenerate with `gen_meshopt_fixtures.mjs`.
