/**
 * Public interface of @xr-sync-client-lib/actor-voice, a part of @openclinxr/xr-sync-client.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/xr-sync-client` (RI8):
 * the on-device actor voice (mesm-tts synthesis into sink, mouth cues from the
 * audio envelope) moved here; the owner's encounter-turns and browser voice
 * parts consume these names in production. This package is strict under the
 * recursive public-interface rules (absent from the existing-packages manifest
 * in architecture-rules, so automatically new) — every name below must keep a
 * non-test consumer outside this package, and tests import this package only
 * through this public entry. The envelope cue builder, voice resolver,
 * caption-text stripper, error category and mouth-cue types stay in
 * `actor-voice.ts` unpublished; they are exercised through `createActorVoice`.
 */
export type { ActorVoice, SpokenTurnRecord, VoiceEngine, VoiceSink, VoiceSlot } from "./actor-voice.js";
export { createActorVoice } from "./actor-voice.js";
