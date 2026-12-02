#pragma once
// q72s_async.h — Lane 72B async stamped-atlas validator (Stage-1 isolate).
// Mac-only private adapter. Fixed geometry: 3584x1792 compositor atlas,
// two 1792x1792 logical eyes side-by-side. 12-bit sequence stamp per eye,
// painted as 8x8 white/black squares (origin x=eye*1792+12+bit*8, y=12 and
// y=1792-20); sampled at texel centers (x=+16, y=16, R>=128).
// Contract (user plan prohibitions enforced by check.mjs greps):
// - No IOSurface CPU pixel lock, no per-frame hash, no polling, no guessed
//   timestamps, no gate bypass. Timing is submit->completion interval only
//   (CLOCK_MONOTONIC_RAW), never a wall-clock PTS.
// - Runtime path never waits on the GPU (no waitUntilCompleted). Completion
//   is delivered via Metal addCompletedHandler on a Metal-owned thread.
// - Bounded ownership: Q72S_MAX_INFLIGHT retained IOSurfaces; excess submits
//   drop with return 1 (offer the next atlas). No malloc in the steady-state
//   hot path beyond one small per-submit readback buffer (6144 B, freed on
//   completion) and one retained surface (released on completion).
// Reuse note: stamp coordinates match rate-study/iosurface-stamp/probe.m
// (referenced by absolute PIN path, not copied). Crop/BT.709 conversion math
// lives in q72s_crop_709.metal (same video-range BT.709 gains as
// encoder/metal_bgra_nv12_72b.metal, plus per-eye atlas source offset).
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define Q72S_ATLAS_W 3584
#define Q72S_ATLAS_H 1792
#define Q72S_EYE_W 1792
#define Q72S_EYE_H 1792
#define Q72S_BITS 12
#define Q72S_MAX_INFLIGHT 4

// status: 0 validated (accepted matches seq), 1 stale/mismatch (rejected),
// <0 terminal fault (import/encode path failed, never a live-frame claim).
typedef void (*q72s_cb)(void *ctx, uint32_t seq, int accepted,
                        uint32_t left, uint32_t right, uint32_t surface_id,
                        uint64_t submit_ns, uint64_t complete_ns, int status);

typedef struct q72s *q72s_t;

int q72s_create(q72s_t *out);   // 0 ok; does NOT create a Metal device (lazy on first submit, hardware path only)
void q72s_destroy(q72s_t e);

// Submit a retained-compositor atlas. iosurface is IOSurfaceRef (not retained
// by caller requirement; this call retains until async completion).
// expected_right_xor: typically 0x800 (right = seq ^ 0x800, per ward-proof).
// Returns 0 admitted, 1 dropped-busy (in-flight cap), <0 fatal (bad args /
// geometry mismatch / no device on hardware path).
int q72s_submit(q72s_t e, void *iosurface, uint32_t seq,
                uint32_t expected_right_xor, void *ctx, q72s_cb cb);

// Pure-CPU geometry predicate. No GPU, no lock, no surface access.
static inline int q72s_geometry_ok(int w, int h) {
  return (w == Q72S_ATLAS_W && h == Q72S_ATLAS_H) ? 1 : 0;
}

#ifdef __cplusplus
}
#endif
