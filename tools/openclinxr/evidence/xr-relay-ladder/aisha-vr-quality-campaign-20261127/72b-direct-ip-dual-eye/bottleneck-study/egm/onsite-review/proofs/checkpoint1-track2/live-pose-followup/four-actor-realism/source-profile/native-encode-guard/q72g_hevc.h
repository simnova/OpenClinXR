#pragma once
// q72g_hevc.h — Lane 72B guard-crop -> persistent native HEVC adapter (Mac-only).
// Own scope: native-encode-guard only. Smallest reuse of the sibling bridge:
// this adapter compiles the sibling's SEALED encoder source
// (native-encode-bridge/q72e_dualvt.m via -I PIN, no local copy) and the own
// guard gate (q72g_guard.m) plus the own crop kernel (q72g_crop_709.metal).
// It NEVER copies q72b_bridge.m / q72s_async.m: the straight-crop diagnostic
// runtime stays untouched in the sibling lane.
//
// Pipeline (renderer markup FIRST proof path, unchanged from q72g_ward.cjs):
//   composed 3584x1824 guard surface (Ward 3584x1792 blitted 1:1 at y=16,
//   stamps same-canvas same-task in guard rows y=4..11 / parity 1812..1819)
//   -> q72g gate auth (top-guard y=8 samples, cap 1, no CPU map, async)
//   -> private serial crop (atlas_to_nv12_72g, origins L(0,16) R(1792,16))
//   -> sealed dual VT 1792x1792 / 25 Mbps (independent per-eye streams).
// Crop lands in NV12 pixel buffers, never a CPU copy of the atlas. The one
// synchronous GPU wait lives CONFINED on the private crop queue (q72b
// precedent); never the renderer submitter nor a VT callback thread.
//
// Contract:
// - Accepts ONLY the 3584x1824 composed guard surface. Straight 3584x1792
//   is REJECTED (diagnostic sibling path, not eligible for actual view).
// - Depth is sealed at 1 (six exact stim runs, not 90; no paced candidate
//   here). Backpressure returns 1 (offer the next pair), never queues.
// - pair_id = pose_seq = seq (nonzero u32); PTS = strictly monotonic host us
//   (browser time never drives PTS). VT results pair by pair_id only: either
//   eye may complete first, never paired by arrival order.
// - Optical gate for CROPPED pixels (predeclared, coordinator-measured on HW):
//   same-frame  := pair_id == seq on BOTH eyes AND PTS strictly monotonic AND
//                  bytesL > 0 && bytesR > 0 AND eye rasters stay 1792x1792 AND
//                  the same pose views drove the source frame;
//   no-guard   := stale DOM-only NEG_SEQ never authenticates (gate retains the
//                  previous accepted stamp), geometry rejects straight atlas,
//                  dropped-busy offers the next pair without touching the slot.
//   CPU-only worker proof measures GEOMETRY ONLY (border predicates below);
//   exact eye-pixel parity vs the source crop REMAINS UNMEASURED there and the
//   proof CLI says so explicitly. The coordinator optical arm compares one
//   source crop vs decoder output at the exact same pose with full 1792x1792
//   dimensions preserved (no scaling), without staging images automatically
//   and without network.
#include <stdint.h>
#include <stddef.h>
#include "q72g_guard.h"

#ifdef __cplusplus
extern "C" {
#endif

// Sealed live profile pinned for the 6-run claim: depth 1, 25 Mbps floor.
#define Q72G_HEVC_DEPTH 1
#define Q72G_HEVC_BITRATE_MBPS 25
#define Q72G_HEVC_FPS 90

// status: 0 fresh coded pair (both eyes), 1 stale/mismatch (nothing encoded),
// <0 terminal fault (exactly once). bytes/key per eye; spans in
// CLOCK_MONOTONIC_RAW ns; pts_us host-monotonic; pair_id echoes seq.
typedef void (*q72g_hevc_cb)(void *ctx,
                             uint32_t seq,
                             int accepted,
                             uint32_t left, uint32_t right,
                             uint32_t surface_id,
                             uint64_t stamp_submit_ns,
                             uint64_t gate_ready_ns,
                             uint64_t pixels_ready_ns,
                             uint64_t vt_submit_ns,
                             uint64_t cb_l_ns,
                             uint64_t cb_r_ns,
                             int64_t pts_us,
                             uint64_t pair_id,
                             size_t bytes_l,
                             size_t bytes_r,
                             int key_l,
                             int key_r,
                             int status);

typedef struct q72g_hevc *q72g_hevc_t;

int q72g_hevc_create(q72g_hevc_t *out); // CPU-safe: no Metal device, no VT
void q72g_hevc_destroy(q72g_hevc_t e);

// Submit a held composed guard surface. iosurface is IOSurfaceRef (this call
// retains for the gate+crop window). seq must be nonzero. Returns 0 admitted,
// 1 dropped-busy, <0 fatal (bad args / geometry mismatch / HW ensure failed).
int q72g_hevc_submit(q72g_hevc_t e, void *iosurface, uint32_t seq,
                     void *ctx, q72g_hevc_cb cb);

// Pure-CPU predicates (no GPU, no lock, no surface access). Geometry
// delegates to the guard gate so gate and encoder can never disagree.
static inline int q72g_hevc_geometry_ok(int w, int h) {
  return q72g_composed_geometry_ok(w, h);
}
static inline int q72g_hevc_eye_rect_ok(int ex, int ey, int ew, int eh) {
  return q72g_eye_rect_ok(ex, ey, ew, eh);
}
static inline int q72g_hevc_crop_origin_ok(int k, int ox, int oy) {
  return q72g_crop_origin_ok(k, ox, oy);
}
// Sealed live profile: depth exactly 1 (six exact stim runs, not 90);
// 25..30 Mbps accepted (12 Mbps refused by the sealed encoder contract).
static inline int q72g_hevc_depth_ok(int n) { return (n == 1) ? 1 : 0; }
static inline int q72g_hevc_bitrate_ok(int mbps) {
  return (mbps >= 25 && mbps <= 30) ? 1 : 0;
}

#ifdef __cplusplus
}
#endif
