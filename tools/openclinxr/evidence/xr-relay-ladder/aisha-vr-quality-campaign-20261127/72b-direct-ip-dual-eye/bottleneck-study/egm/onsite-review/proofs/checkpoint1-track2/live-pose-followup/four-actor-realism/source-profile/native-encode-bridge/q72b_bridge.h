#pragma once
// q72b_bridge.h — Lane 72B source->encoder bridge (Mac-only, Stage-2 isolate).
// Own scope: native-encode-bridge only. Reuses staged source facility
// (q72s_async stamp auth on the exact 3584x1792 compositor atlas) and the
// sealed encoder (q72e_dualvt persistent dual HW HEVC, 1792x1792) without
// changing either. Straight atlas crop is DIAGNOSTIC-ONLY: markers at atlas
// rows y=12..20 / y=1772..1780 ride the same accepted bytes the stamp
// validated; production must move markers outside the emitted eye (or
// overwrite guard rows y<24/y>=1768) in a separate arm. This file never
// erases visible pixels and never claims visual equality.
// Contract:
// - Accepts ONLY q72s-authenticated atlases (gateReady accepted=1). No
//   direct JS/CPU map of the atlas, no synchronous GPU wait on the submitter,
//   no callback-order reconstruction (single pending slot matched by seq).
// - Encoder constructed ONCE (q72e raster 1792x1792, sealed 25..30 Mbps;
//   this probe uses 25 = sealed minimum; a 12 Mbps ask is REFUSED by
//   q72e_create by design, documented, never silently lowered).
// - L/R independent per-eye VT completion; one monotonic span per pair:
//   stampSubmit->gateReady->pixelsReady->vtSubmit->cbL/cbR (CLOCK_MONOTONIC_RAW).
// - Real pose/seq/PTS unambiguous: pair_id = pose_seq = seq (nonzero u32),
//   PTS = strictly monotonic host us (browser time never drives PTS).
// - Fail closed on ownership (GO_GPU gate lives in run-bridge.sh/proof CLI,
//   never in this engine) and on backpressure (busy=1, offer the next pair).
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define Q72B_ATLAS_W 3584
#define Q72B_ATLAS_H 1792
#define Q72B_EYE_W 1792
#define Q72B_EYE_H 1792
#define Q72B_BITS 12
#define Q72B_XOR_R 0x800u
#define Q72B_MASK12 0xFFFu
// Sealed encoder floor: q72e_create requires 25..30 Mbps/eye. 12 Mbps is
// refused (rc -1) by the encoder contract; this probe pins 25 and reports
// the refusal instead of forking the encoder.
#define Q72B_BITRATE_MBPS 25
#define Q72B_FPS 90
// In-flight book: bounded slots, depth 1 (sealed live profile, default) or
// exactly 2 (paced 90 candidate). Admission is per-book latest-only BEFORE
// any GPU work or VT submit: when all slots are held the whole pair drops
// with 1 (offer the next pair). Depth1 cannot hold 90 (measured ~18ms/pair
// warmed); the admissible coarse adjustment is drop-busy + offer-next,
// never queue. Stamp/slot/PTS contract preserved at any depth:
// pair_id = pose_seq = seq (nonzero u32), PTS strictly monotonic host us.
// Gate lookup keys the actual 12-bit stamp verified for BOTH eyes
// (left==seq&mask, right==(seq^XOR)&mask); VT results pair by pair_id only,
// never by callback arrival (either eye may complete first).
#define Q72B_MAX_INFLIGHT 2
#define Q72B_DEFAULT_INFLIGHT 1

// status: 0 fresh completed pair (both eyes coded), 1 stale/mismatch
// (stamp rejected, nothing encoded), <0 terminal fault (exactly once).
typedef void (*q72b_cb)(void *ctx,
                        uint32_t seq,
                        int accepted,          // 1 iff fresh pair completed
                        uint32_t left, uint32_t right, // decoded stamp markers (diagnostic)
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

typedef struct q72b *q72b_t;

int q72b_create(q72b_t *out);  // CPU-safe: creates NO Metal device, NO VT session
void q72b_destroy(q72b_t e);

// Depth book control (pre-stream preferred; safe anytime, lock-protected).
// n must be 1 (sealed live profile, default) or 2 (paced-90 candidate).
// Propagates to the sealed encoder via q72e_set_max_inflight when the
// session exists; when called before first submit the depth is pinned and
// applied at ensure time. Returns 0 ok, nonzero refused (nothing changed
// on encoder-refuse; bridge keeps the prior depth).
int q72b_set_max_inflight(q72b_t e, int n);
int q72b_get_max_inflight(q72b_t e); // 1 or 2; 1 when e==NULL (default)

// Pure-CPU predicates for the worker compile/pairing gate (no GPU, no lock,
// no surface access). Depth, geometry, sealed-bitrate, and the exact
// per-eye stamp expectation used by the gate lookup (both eyes verified).
static inline int q72b_depth_ok(int n) {
  return (n == 1 || n == 2) ? 1 : 0;
}

// Submit a held compositor atlas. iosurface is IOSurfaceRef (this call takes
// its own bounded retain for the crop window; q72s takes its own separately).
// seq must be nonzero (pose_seq). Returns 0 admitted, 1 dropped-busy,
// <0 fatal (bad args / geometry mismatch / HW ensure failed).
int q72b_submit_atlas(q72b_t e, void *iosurface, uint32_t seq, void *ctx, q72b_cb cb);

// Pure-CPU geometry predicate. No GPU, no lock, no surface access.
static inline int q72b_geometry_ok(int w, int h) {
  return (w == Q72B_ATLAS_W && h == Q72B_ATLAS_H) ? 1 : 0;
}
// Pure-CPU sealed-bitrate predicate (mirrors q72e 25..30; documents 12 refuse).
static inline int q72b_bitrate_ok(int mbps) {
  return (mbps >= 25 && mbps <= 30) ? 1 : 0;
}
// Exact stamp expectation per eye (both verified before encode admission).
static inline uint32_t q72b_exp_left(uint32_t seq) {
  return seq & Q72B_MASK12;
}
static inline uint32_t q72b_exp_right(uint32_t seq) {
  return (seq ^ Q72B_XOR_R) & Q72B_MASK12;
}

#ifdef __cplusplus
}
#endif
