# MPFB skin material models (official docs)

- URLs: https://static.makehumancommunity.org/mpfb/docs/materials.html ; https://static.makehumancommunity.org/mpfb/docs/materials/skinv1.html ; https://static.makehumancommunity.org/mpfb/docs/characters/skin.html
- Retrieved: 2026-11-20
- Answers: RQ3

## Extract (paraphrased)

- Enhanced ("procedural skin"): "mostly texture based, but adds some procedural bumps"; adjusts diffuse colours in the shader; variants with and without SSS. Default in MPFB until 2024. One material instance per body section.
- Layered ("multilayered skin"): mostly procedural, often uses diffuse and normal maps; adds colour variation, procedural bump, roughness variation, and distinguishes body regions (fingernails vs lips). "mostly focused on rendered still images", "mostly unsuitable for animation".
- Each added level of procedural detail raises render cost.
- The pages do not describe baking these procedural layers to texture; for game export the docs point to the GameEngine material.
- Sources disagree on the current default (overview page says enhanced; materials page implies layered since 2024).

## Facts established

1. MPFB already ships procedural skin colour variation, bump, and roughness variation as Blender node setups, region-aware on the MakeHuman layout.
2. The detail lives in shader nodes. INFERRED: to reach a GLB/WebXR runtime it must be baked to image textures in Blender (Cycles bake), a standard but unverified step for these node groups.
3. Procedural noise is layout-aware only by region masks; it cannot invent eyes or lips. INFERRED: this removes the invented-structure failure class by construction.
