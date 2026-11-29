# Reusable humanoid LOD station

Package the W2 prototype as a local OpenClinXR build station. The station accepts a rigged humanoid GLB and an optional description of anatomy and protected detail. It returns distance tiers, regional texture bundles and a manifest suitable for the runtime. Each output must identify the source and the profile that produced it.

1. Build room tiers from the original asset and verify skeleton, animation, skin weights and morph targets. Use conservative texture-only output where the available geometry cannot be simplified safely.
2. Retain the geometry of any region advertised as a texture-only upgrade. Build bundles from that actor's own textures. Validate material and UV support before advertising regional capability.
3. Load outputs in the real Three.js skin loader and compare them with each actor's own native GLB at matched views. Test far, medium and close framing, motion and blink where authored, and make sure the region can load without fetching the full actor. The existing W2 texture and visual cutoffs are starting references. Choose or report independent results for the second actor.
4. Surface both actors in Model Vetting with the source images, tested tiers and limits. Record the transferable input contract, failed variants, and per-actor evidence in Markdown, JSONL and BothyBoard.

The earlier W2 distance ladder and face-region trials remain in the local research checkout.

The second actor is Tara from the local full-detail transfer bake. Tara has a different texture/material layout and facial motion setup. BothyBoard record `tsk_fe3206cda2642562`.
