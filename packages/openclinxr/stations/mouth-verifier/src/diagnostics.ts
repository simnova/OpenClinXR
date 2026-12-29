/**
 * Diagnostic report probes for the mouth-solver CLI (`evaluate.ts
 * --diagnostics`): drive a fresh scene to one held phoneme through the
 * runtime's own speech path (the same call the verifier tests make) and
 * read the upper-incisor display off it. Kept in the verifier so the CLI
 * wrapper imports only its station entry.
 */
import { applyNamedSpeechVisemes } from "@openclinxr/xr-dialogue/package-viseme";
import { loadHeadlessScene } from "./headless-scene.js";
import { measureUpperIncisorDisplay, type UpperIncisorDisplay } from "./upper-incisor-display.js";

/** Load a fresh scene, drive it to the held phoneme, and measure upper-incisor display. */
export async function probeUpperIncisorDisplay(glbPath: string, phoneme: string): Promise<UpperIncisorDisplay> {
  const scene = await loadHeadlessScene(glbPath);
  applyNamedSpeechVisemes(
    { root: scene.root, activeSpeech: { phonemeSequence: [phoneme], startedAtMs: 0, durationMs: 1000 } },
    500,
  );
  return measureUpperIncisorDisplay(scene);
}
