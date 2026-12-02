#pragma once
// q72o_hevc.h — Lane 72B guard-crop -> native HEVC OPTICAL adapter (Mac-only).
// Own scope: native-encode-optics/stage only. Same pipeline as the pinned
// guard proof (q72g_hevc, referenced read-only, never edited): composed
// 3584x1824 guard surface -> own gate (stage/q72g_guard.m, 3584x1824,
// top-guard y=8, cap 1) -> own crop (stage/q72g_crop_709.metal, origins
// L(0,16) R(1792,16) into NV12 420v 709) -> sealed sibling dual VT encoder
// (compiled from the sibling bridge PIN path, 1792x1792, 25 Mbps floor,
// independent per-eye streams, callback map keyed by pair_id).
//
// OPTICAL difference vs q72g_hevc (the parity gap this closes): q72g drops
// the coded payloads (byte counts only). This adapter, for ONE explicitly
// armed EXAK seq only, retains the per-eye decoder config (hvcC parameter
// sets) + length-prefixed AU delivered on the key-frame VT callback and
// writes per-eye Annex-B .h265 files (parameter sets first, then AU NALs,
// each with a 4-byte start code) under the armed output directory, subject
// to high-water caps. All other seqs behave exactly like q72g (counts only,
// no files). The single wait stays CONFINED to the private serial crop
// queue; the one-shot EXAK file write runs on the completing VT thread and
// never on the renderer submitter.
//
// Contract:
// - Accepts ONLY the 3584x1824 composed guard surface. Straight 3584x1792
//   is REJECTED (diagnostic sibling path, not eligible for actual view).
// - Depth sealed at 1 (latest-only; dropped-busy returns 1, never queues).
// - pair_id = pose_seq = seq (nonzero u32); PTS = strictly monotonic host us
//   (browser time never drives PTS). VT results pair by pair_id only: either
//   eye may complete first, never paired by arrival order.
// - EXAK export gate (predeclared, coordinator-measured on HW): the armed
//   EXAK pair is optically eligible IFF pair_id == EXAK seq on BOTH eyes AND
//   keyL == 1 AND keyR == 1 AND bytesL > 0 AND bytesR > 0 AND both Annex-B
//   files written within caps. Exported artifacts carry identity
//   (seq/pair/PTS/keys/bytes/file hashes) and NO raw metadata tokens
//   (no IOSurface handle bytes, no surface id).
// - CPU-only worker proof measures GEOMETRY + caps + the Annex-B converter
//   on synthetic boxes ONLY; exact eye-pixel parity REMAINS UNMEASURED there
//   and the proof CLI says so explicitly.
#include <stdint.h>
#include <stddef.h>
#include "q72g_guard.h"
#include "q72o_annexb.h"

#ifdef __cplusplus
extern "C" {
#endif

// Sealed live profile pinned for the EXAK claim: depth 1, 25 Mbps floor.
#define Q72O_HEVC_DEPTH 1
#define Q72O_HEVC_BITRATE_MBPS 25
#define Q72O_HEVC_FPS 90

// status: 0 fresh coded pair (both eyes), 1 stale/mismatch (nothing encoded),
// <0 terminal fault (exactly once). bytes/key per eye; spans in
// CLOCK_MONOTONIC_RAW ns; pts_us host-monotonic; pair_id echoes seq.
// exak_wr_l/r: 1 iff this accepted pair is the armed EXAK seq AND the
// corresponding Annex-B file was written within caps (0 otherwise, including
// for every non-EXAK pair, which never writes).
typedef void (*q72o_hevc_cb)(void *ctx,
                             uint32_t seq,
                             int accepted,
                             uint32_t left, uint32_t right,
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
                             int exak_wr_l,
                             int exak_wr_r,
                             int status);

typedef struct q72o_hevc *q72o_hevc_t;

int q72o_hevc_create(q72o_hevc_t *out); // CPU-safe: no Metal device, no VT
void q72o_hevc_destroy(q72o_hevc_t e);

// Arm the single EXAK export. seq must be nonzero; out_dir must be an
// existing directory (verified at arm time). Re-arming replaces the previous
// arm. Returns 0 ok, <0 refused (bad args / not a directory / path too long).
int q72o_hevc_arm_exak(q72o_hevc_t e, uint32_t seq, const char *out_dir);

// Explicit rekey passthrough: bumps the sealed encoder epoch (both eyes)
// and forces the next admitted pair to IDR on both eyes. The runner calls
// this after warm draws and before the EXAK submit so the exported pair is
// a key pair on both eyes (parameter sets present).
void q72o_hevc_request_key(q72o_hevc_t e);

// Submit a held composed guard surface. iosurface is IOSurfaceRef (this call
// retains for the gate+crop window). seq must be nonzero. Returns 0 admitted,
// 1 dropped-busy, <0 fatal (bad args / geometry mismatch / HW ensure failed).
int q72o_hevc_submit(q72o_hevc_t e, void *iosurface, uint32_t seq,
                     void *ctx, q72o_hevc_cb cb);

// Pure-CPU predicates (no GPU, no lock, no surface access). Geometry
// delegates to the guard gate so gate and encoder can never disagree.
static inline int q72o_hevc_geometry_ok(int w, int h) {
  return q72g_composed_geometry_ok(w, h);
}
static inline int q72o_hevc_eye_rect_ok(int ex, int ey, int ew, int eh) {
  return q72g_eye_rect_ok(ex, ey, ew, eh);
}
static inline int q72o_hevc_crop_origin_ok(int k, int ox, int oy) {
  return q72g_crop_origin_ok(k, ox, oy);
}
// Sealed live profile: depth exactly 1; 25..30 Mbps accepted (12 refused).
static inline int q72o_hevc_depth_ok(int n) { return (n == 1) ? 1 : 0; }
static inline int q72o_hevc_bitrate_ok(int mbps) {
  return (mbps >= 25 && mbps <= 30) ? 1 : 0;
}
// EXAK export caps (bytes): hvcc box, single AU, whole per-eye Annex-B file.
static inline int q72o_hevc_exak_caps_ok(void) {
  return (Q72O_HVCC_MAX == 65536u && Q72O_AU_MAX == 8u * 1024u * 1024u &&
          Q72O_EYE_FILE_MAX == 16u * 1024u * 1024u) ? 1 : 0;
}

#ifdef __cplusplus
}
#endif
