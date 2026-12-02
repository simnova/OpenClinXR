#pragma once
// q72g_guard.h — Lane 72B narrow native-input guard-band stage (Mac-only).
// Own scope: native-encode-guard only. Leaves every eye color pixel intact.
//
// Baseline reuse (no copies, referenced by absolute PIN path):
// - Ward natural atlas 3584x1792 + 12-bit stamp X layout from
//   native-capture-spike/q72s_ward_async.cjs (x=eye*1792+12+bit*8, 8x8 squares,
//   R>=128, right = seq ^ 0x800, mask 12-bit, compose2D-positive path).
// - Native encode interface shape from native-encode-bridge/q72b_bridge.h
//   (single in-flight pair, monotonic host PTS, pair_id = pose_seq = seq).
//
// Guard construction (production-candidate input, diagnostic-only output):
// - Ward render canvas stays 3584x1792 natural (exact, untouched).
// - Private Electron offscreen compositor target is 3584x1824
//   (1792 + 16 top guard + 16 bottom guard).
// - Composited 2D canvas (3584x1824) draws the full 3584x1792 Ward image at
//   (0,16) 1:1 with smoothing OFF and no filter change; no scaling.
// - Eye rects emitted to the encoder: L (0,16,1792,1792), R (1792,16,1792,1792).
// - Stamps live ONLY in guard rows: top y=4..11 (8 px), optional bottom
//   y=1812..1819. X layout identical to q72s (per eye x0=eye*1792+12+bit*8).
//   Sample centers: (eye*1792+16+bit*8, 8), R>=128 — same threshold/gate.
// - Marker is painted on the SAME composited canvas in the SAME render task
//   (fillRect after drawImage, before invalidate); never another DOM layer.
//   A DOM-only div control must NOT authenticate (stale control).
// - Encoder Metal source origins: L (0,16), R (1792,16), size 1792x1792.
//   Straight-crop bridge (q72b, markers-included 3584x1792) stays diagnostic;
//   this guard input is what a production arm would feed an encoder.
//
// Contract (worker-enforced, coordinator-verified on HW):
// - Accepts ONLY the 3584x1824 composed guard surface. 3584x1792 straight
//   atlas is REJECTED here (it belongs to the q72s/q72b diagnostic path).
// - No IOSurface/CVPixelBuffer CPU map of the composed surface in the paced
//   path, no per-frame CPU hashes, no atlas in JS values, no synchronous GPU
//   wait on the submitter, no callback-order reconstruction (single slot
//   matched by masked seq). Bounded cap 1: excess drops return 1.
// - Timing is submit->completion interval only (CLOCK_MONOTONIC_RAW).
// - Optical control (predeclared, diagnostic): fixed same-source Ward input
//   (constant seq/pose) vs recovered decoded L/R tokens; pair_id == seq and
//   PTS strictly monotonic host us independently verify pose/PTS. No visual
//   equality claim; no diagnostic-stamp frame is eligible for actual view.
// - Stale control (predeclared): DOM-only paint (no render issued) must not
//   authenticate NEG_SEQ; the gate must retain the previous accepted stamp.
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define Q72G_WARD_W 3584
#define Q72G_WARD_H 1792
#define Q72G_COMPOSED_W 3584
#define Q72G_COMPOSED_H 1824
#define Q72G_GUARD_TOP 16
#define Q72G_GUARD_BOT 16
#define Q72G_EYE_W 1792
#define Q72G_EYE_H 1792
#define Q72G_EYE_Y0 16
#define Q72G_BITS 12
#define Q72G_XOR_R 0x800u
#define Q72G_MASK12 0xFFFu
#define Q72G_STAMP_X0 12
#define Q72G_STAMP_SQ 8
#define Q72G_STAMP_Y_TOP 4
#define Q72G_STAMP_Y_BOT 1812
#define Q72G_SAMPLE_Y_TOP 8
#define Q72G_MAX_INFLIGHT 1

// status: 0 validated (accepted matches seq), 1 stale/mismatch (rejected),
// <0 terminal fault (import path failed, never a live-frame claim).
typedef void (*q72g_cb)(void *ctx, uint32_t seq, int accepted,
                        uint32_t left, uint32_t right, uint32_t surface_id,
                        uint64_t submit_ns, uint64_t complete_ns, int status);

typedef struct q72g *q72g_t;

int q72g_create(q72g_t *out);   // 0 ok; creates NO Metal device (lazy on first submit, hardware path only)
void q72g_destroy(q72g_t e);

// Submit a held composed guard surface. iosurface is IOSurfaceRef (this call
// retains until async completion). Returns 0 admitted, 1 dropped-busy,
// <0 fatal (bad args / geometry mismatch / no device on hardware path).
int q72g_submit(q72g_t e, void *iosurface, uint32_t seq,
                uint32_t expected_right_xor, void *ctx, q72g_cb cb);

// Pure-CPU geometry predicates. No GPU, no lock, no surface access.
static inline int q72g_composed_geometry_ok(int w, int h) {
  return (w == Q72G_COMPOSED_W && h == Q72G_COMPOSED_H) ? 1 : 0;
}
// Eye rect (ex,ey,ew,eh) must equal exactly one emitted eye: full 1792x1792
// at y=16, x=0 (L) or x=1792 (R).
static inline int q72g_eye_rect_ok(int ex, int ey, int ew, int eh) {
  if (ew != Q72G_EYE_W || eh != Q72G_EYE_H || ey != Q72G_EYE_Y0) return 0;
  return (ex == 0 || ex == Q72G_EYE_W) ? 1 : 0;
}
// Stamp square index bit (0..11), eye (0/1) -> origin; must sit fully inside
// a guard band and never touch the eye rows [16,1808).
static inline int q72g_stamp_origin_ok(int eye, int bit, int y0) {
  if (eye < 0 || eye > 1 || bit < 0 || bit >= Q72G_BITS) return 0;
  int x0 = eye * Q72G_EYE_W + Q72G_STAMP_X0 + bit * Q72G_STAMP_SQ;
  if (x0 < 0 || x0 + Q72G_STAMP_SQ > Q72G_COMPOSED_W) return 0;
  if (y0 == Q72G_STAMP_Y_TOP)
    return (y0 >= 0 && y0 + Q72G_STAMP_SQ <= Q72G_GUARD_TOP) ? 1 : 0;
  if (y0 == Q72G_STAMP_Y_BOT)
    return (y0 >= Q72G_EYE_Y0 + Q72G_EYE_H &&
            y0 + Q72G_STAMP_SQ <= Q72G_COMPOSED_H) ? 1 : 0;
  return 0;
}
// Crop origin for eye k (0=L,1=R): must equal (k*1792,16) so the 1792x1792
// crop never samples guard rows.
static inline int q72g_crop_origin_ok(int k, int ox, int oy) {
  if (k < 0 || k > 1) return 0;
  return (ox == k * Q72G_EYE_W && oy == Q72G_EYE_Y0) ? 1 : 0;
}

#ifdef __cplusplus
}
#endif
