// q72wp_coordinator_link.m — STAGED coordinator-only join seam (NOT compiled
// by the worker). Links the guarded full32 q72gp producer to the verified
// q72j_wire depth-2 ordered publication adapter and the sealed Go transport.
//
// COORDINATOR ONLY. Requires Apple frameworks (Foundation/CoreMedia/
// CoreVideo/VideoToolbox/IOSurface/Metal), the sealed Go libtransport.a
// (BSendPairGen/BGeneration/BNeedsRekey/BReadPose/BStart/BStop), q72e_wire.c
// for the wire ABI, q72e_dualvt.m sessions, and the guarded q72gp producer.
// The worker never compiles this file: no GPU/browser/ADB/service on worker,
// no readback/CLI networking outside the authorized local process.
//
// Inert by default: q72j_wire publish switch defaults OFF (diagnostic hold,
// validate+hold, never send). The coordinator flips it ON explicitly per run
// (q72wp_set_publish) and back OFF on stop. Crop/pacing settings are
// preserved verbatim from the guarded producer: eye rects L(0,16) R(1792,16)
// 1792x1792, 3584x1824 composed surface, depth book exactly 2, no second VT,
// NEVER q72n_submit_nv12_pair (it would re-encode and lose depth).
//
// First-trial pose binding (two explicitly-local options, never headset-live
// unless the coordinator runs a real viewer session):
//   A) Synthetic FIXTURE matrices + sampled phase passed as the full pose
//      packet from JS through the scoped NAPI args below (pose_seq,
//      sample_ms, 4x16 floats). Label FIXTURE in every log/receipt.
//   B) Actual BReadPose zero-copy pull (280-byte Q72P) + passed full pose
//      packet from JS; renderer-issued views are already known-live, so bind
//      the actual captured sample_ms at submit.
// NEVER label a fixture run headset-live. Exact guard match (full32 seq)
// happens BEFORE adapter admit; success send happens only after authentic AU
// (both eyes, status 0) via q72j_wire_on_vt.
//
// Order: renderer ticket (guard accept, exact full32 seq) retains immutable
// pose payload keyed by seq -> q72wp_submit_pose() BEFORE VT submit (binds
// BGeneration capture fence inside q72j2_admit, depth <= 2, monotonic seq)
// -> VT completion threads (either eye first, transient AU/hvcC, exactly once
// per eye) -> q72wp_on_vt_eye() (copies into q72j2, drains in strict
// admission order via the atomic BSendPairGen fenced path).
// Wide-NAPI fallback (only if the NAPI seam cannot carry the full pose at
// submit): q72j_wire_submit_seq reserve + q72j_wire_attach_side before VT.
// A VT arrival with no side metadata is fail-closed (counted, never sent).
// Pacing overflow returns DROP_BUSY (offer the next pair, never queue).
// Lifecycle: stop/reset clear side metadata + slots and force rekey.
// q72wp_request_keyframe sets the adapter IDR gate AND forwards to
// q72e_request_keyframe via the rekey hook (the adapter cannot bump VT
// epoch itself). Transport pair bound is obeyed inside q72j2.
#import <Foundation/Foundation.h>
#include <stdint.h>
#include <stddef.h>

// Verified adapter + depth-2 publication seam (compiled from this dir).
#include "q72j_wire.h"
#include "q72j2_join.h"

// Sealed contracts (read-only; declarations must match verbatim):
// - transport/bridge/bridge.h: BStart/BReadPose/BSendPair/BSendPairGen/
//   BGeneration/BNeedsRekey/BEyeDrops/BStop
// - native-link/q72n_transport.h: same signatures (remap point only)
// - encoder/q72e_wire.h + q72e_wire.c: Q72F 176B header layout
// - encoder/q72e_dualvt.h: q72e_create/q72e_submit_*/q72e_request_keyframe
int BStart(const char *addr, const char *certFile, const char *keyFile,
           const char *allowedOriginsCSV);
int BReadPose(unsigned char *out, int outLen);
int BSendPairGen(unsigned long long capGen,
                 const unsigned char *ldata, int llen,
                 const unsigned char *rdata, int rlen);
unsigned long long BGeneration(void);
int BNeedsRekey(void);
int BStop(void);
void q72e_request_keyframe(void *e); // real signature lives in q72e_dualvt.h

// Process-global staged handle. Single instance: the guarded producer owns
// exactly one depth-2 publication seam per process.
static q72j_wire_t *g_wp = NULL;
static void *g_vt = NULL; // q72e_t *, set by coordinator at session create
static void q72wp_vt_rekey(void *ctx) {
  (void)ctx;
  if (g_vt) q72e_request_keyframe(g_vt); // coordinator VT epoch bump
}

// Coordinator session bring-up (call once per process before any submit).
// publish: 0 = diagnostic hold (default, safe), 1 = publish via BSendPairGen.
// Returns 0 on ok, <0 on args.
int q72wp_open(int publish) {
  if (g_wp) return 0;
  if (q72j_wire_create(&g_wp) != 0 || !g_wp) return -1;
  q72j_wire_set_rekey_hook(g_wp, q72wp_vt_rekey, NULL);
  q72j_wire_set_publish(publish ? 1 : 0);
  return 0;
}

// Bind the live VT handle for the rekey hook (q72e_t * from q72e_create).
void q72wp_bind_vt(void *vt) { g_vt = vt; }

// Scoped NAPI pose submit: full immutable renderer-ticket payload BEFORE VT.
// pose_seq: exact full32 (starts at 1, monotonic). sample_ms: ORIGINAL
// browser sample ms (wire-only, never PTS); pass the actual captured time on
// a live run, sampled phase on a FIXTURE run. Matrices: column-major WebXR.
// Returns ADMITTED(0)/DROP_BUSY(1)/DROP_STALE(2)/ERR_* (same code space).
int q72wp_submit_pose(uint32_t pose_seq, double sample_ms,
                      const float left_cw[16], const float left_proj[16],
                      const float right_cw[16], const float right_proj[16]) {
  if (!g_wp) return Q72J_WIRE_ERR_ARGS;
  q72j2_pose_t p;
  memset(&p, 0, sizeof(p));
  p.pose_seq = pose_seq;
  p.sample_ms = sample_ms;
  if (left_cw) memcpy(p.left_cw, left_cw, sizeof(p.left_cw));
  if (left_proj) memcpy(p.left_proj, left_proj, sizeof(p.left_proj));
  if (right_cw) memcpy(p.right_cw, right_cw, sizeof(p.right_cw));
  if (right_proj) memcpy(p.right_proj, right_proj, sizeof(p.right_proj));
  // Exact guard match is enforced inside q72j2_admit (monotonic full32);
  // the caller must only invoke this after the q72g guard accept for the
  // same seq. A mismatch returns STALE/BUSY fail-closed, never admitted.
  return q72j_wire_submit_guarded(g_wp, &p);
}

// VT access-unit completion: feed TRANSIENT AU/hvcC once per eye (either eye
// first, paired by seq). Pointers are copied synchronously; caller retains
// no lifetime. Missing side metadata => ERR_MISMATCH fail-closed, never sent.
int q72wp_on_vt_eye(int eye, uint32_t seq, int is_key, uint32_t epoch,
                    const uint8_t *hvcc, size_t hvcc_len,
                    const uint8_t *au, size_t au_len, int status) {
  if (!g_wp) return Q72J_WIRE_ERR_ARGS;
  return q72j_wire_on_vt(g_wp, eye, seq, is_key, epoch,
                         hvcc, hvcc_len, au, au_len, status);
}

// VT drop path: unadmit a reserved-but-not-VT seq. Frees side state, never
// strands the earlier slot; encoded-predecessor cancel forces IDR via q72j2.
int q72wp_cancel(uint32_t seq) {
  if (!g_wp) return Q72J_WIRE_ERR_ARGS;
  return q72j_wire_cancel(g_wp, seq);
}

// Advisory rekey: adapter IDR gate + coordinator VT hook above.
void q72wp_request_keyframe(void) {
  if (g_wp) q72j_wire_request_keyframe(g_wp);
}

// Explicit opt-in publish flip per run (default OFF). Propagates to q72j2.
void q72wp_set_publish(int on) { q72j_wire_set_publish(on); }

// Bounded recovery + clean handoff (stop returns to diagnostic hold).
void q72wp_reset(void) { if (g_wp) q72j_wire_reset(g_wp); }
void q72wp_stop(void) { if (g_wp) q72j_wire_stop(g_wp); }
void q72wp_close(void) {
  if (g_wp) { q72j_wire_destroy(g_wp); g_wp = NULL; }
  g_vt = NULL;
}
