# Live humanoid LOD preview

Run from the research worktree with the generated `w2-qualified` and `tara-final` catalogs in the station evidence directory.

```sh
node packages/openclinxr/stations/humanoid-lod/preview/serve.mjs
```

The server prints a loopback URL. W2 starts animated at 10 ft with the room GLB. Click 3 ft for the approach tier, then 1 ft or 3 in for regional face detail on the room body. **Face** and **Full** pin the requested detail. **Auto** returns to distance-based selection. Select **Tara** to compare the second actor or **55°** to turn the view. The footer shows completed asset body transfers for the current browser page.

The preview uses the real application skin loader and the station catalogs. Three.js provides the WebXR button when the browser has an immersive VR runtime. Immersive mode starts on the tracked floor 10 ft from the actor, facing their head. Walk closer or use the left Touch thumbstick to move forward, back or sideways at up to 0.65 m/s. Push the right thumbstick left or right for a 30° turn. Let it return to center before turning again. Physical movement stays tied to the headset pose. Approach starts within 1.10 m horizontally and releases beyond 1.30 m. Face detail starts at 0.52 m and releases beyond 0.68 m when eye height is within 0.65 m of the face. The immersive framebuffer scale is 0.8 and fixed foveation is 0.5 where supported. The preview keeps one shadow-casting key with live fill and rim lights. The **Exit VR** control floats at the upper right of the view. Aim the right controller at it and pull the right trigger, or press **B**. Exiting restores the 10 ft desktop view and enables **Enter VR** again. The controller layout follows [Meta’s IWSDK interaction guide](https://developers.meta.com/vr/documentation/iwsdk/guides/06-built-in-interactions/). The server binds only to the workstation’s loopback interface, so a separate device needs its own approved connection. The desktop capture covers WebGL on the workstation.

Run the real-browser smoke test against the running preview to verify visible pixels, network requests, tier switches, and the live animation clock.

```sh
node packages/openclinxr/stations/humanoid-lod/preview/smoke.mjs
```

The server receipt and smoke results are under `.openclinxr/evidence/makehuman-meshopt-study/humanoid-lod-station/preview/`.

Run `node packages/openclinxr/stations/humanoid-lod/preview/xr-smoke.mjs <loopback-url>` to exercise the immersive path with IWER Quest 3 emulation. The test records the tracked eye height, distances, tier selection, requests, hysteresis, controller movement, snap turning, both exit paths and re-entry in `xr-smoke.json`.
