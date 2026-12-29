/** Public interface of @xr-capacity-lib/browser-probes, a part of @openclinxr/xr-capacity. */
export type { AudioStressHandle } from "./browser/audio-stress.js";
export { startAudioStress } from "./browser/audio-stress.js";
export { startCampaignScene } from "./browser/campaign-scene.js";
export { browserIdentity } from "./browser/identity.js";
export type { BrowserSuite, CapabilityManifest } from "./browser/probes.js";
export { checkAbort, collectCapabilities, createDesktopRun, hashManifest, runAudioProbe, runBrowserProbe } from "./browser/probes.js";
export { localEndpoint } from "./browser/transport-probes-state.js";
export type { ActiveTransportProbe, TransportEndpoints, TransportProtocol } from "./browser/transport-probes.js";
export { startTransportProbe } from "./browser/transport-probes.js";
