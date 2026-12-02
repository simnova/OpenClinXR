#pragma once
// q72j_join.h — Native Ward => existing Quest transport first seam (OWN scope only).
//
// Dedicated native ENCODED publication adapter. Takes ALREADY-ENCODED Ward
// dual-VT outputs (AU + hvcC + key + epoch per eye, paired by pair_id) and
// publishes them as WIRE Q72F records via Go BSendPairGen. It NEVER encodes,
// NEVER re-encodes, NEVER invents pose, NEVER widens acceptance.
//
// Why not q72n_submit_nv12_pair: that entry re-encodes NV12 through a second
// VT session and owns exactly one pending slot. Substituting it blindly would
// add an encode, add depth, and claim equivalence without proof. This adapter
// reuses the exact q72e_wire_header byte layout (176B Q72F) and the exact
// BSendPairGen atomic fenced path, with the same guards as q72n_link.m:
//   session generation captured with exact pose, monotonic accepted sequence,
//   reference previous (prev_sent per eye), independent clocks (host PTS is
//   ordering-adjacent only; browser sample_ms rides the wire, never drives
//   PTS), synchronized epoch/rekey, both eyes atomic, no key leakage.
// Existing WebGL comparison control is untouched (this adapter never touches
// the WebGL bank; Q72J publish defaults OFF).
//
// CPU-safe: pure C, no Metal/VT/IOSurface/Go. Live join needs the coordinator
// to retain AU bytes + full pose at VT completion (q72b_on_vt currently drops
// them) and link against the real Go libtransport.a. See switch + blocker.
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define Q72J_WIRE_HDR 176
#define Q72J_WIRE_HVCC_MAX 16384
#define Q72J_WIRE_AU_MAX 2097152
#define Q72J_REC_MAX (Q72J_WIRE_HDR + Q72J_WIRE_HVCC_MAX + Q72J_WIRE_AU_MAX)
#define Q72J_POSE_LEN 280
#define Q72J_ASYM_KEY_MAX_AU 500000
#define Q72J_GEN_UNKNOWN (~(uint64_t)0)

// Return codes (mirror q72n where applicable; never invent new success).
#define Q72J_OK_ADMITTED 0
#define Q72J_OK_SENT 0
#define Q72J_OK_HELD 10     // publish switch OFF: validated + held, never sent
#define Q72J_DROP_BUSY 1
#define Q72J_DROP_STALE 2
#define Q72J_ERR_ARGS -1
#define Q72J_ERR_TRANSPORT -4
#define Q72J_ERR_ENCODER -3
#define Q72J_ERR_MISMATCH -5

typedef struct q72j_pose {
  uint32_t pose_seq;   // WIRE poseSeq, starts at 1, strictly increasing
  double sample_ms;    // ORIGINAL browser sample ms (wire only, never PTS)
  float left_cw[16];
  float left_proj[16];
  float right_cw[16];
  float right_proj[16];
} q72j_pose_t;

typedef struct q72j q72j_t;

// Publish switch: 0 = diagnostic only (default, validate+hold, never send;
// preserves current q72b behavior + WebGL control). 1 = publish via
// BSendPairGen on stereo-complete. Coordinator flips explicitly per run.
void q72j_set_publish(int on);
int q72j_get_publish(void);

int q72j_create(q72j_t **out);
void q72j_destroy(q72j_t *j);

// Admit one fresh Ward pair BEFORE VT completes. Binds BGeneration() at admit
// (capture fence), copies pose immutably, enforces monotonic pose_seq.
// Returns ADMITTED / DROP_STALE / DROP_BUSY / ERR_*.
int q72j_admit(q72j_t *j, const q72j_pose_t *pose);

// Per-eye encoded completion (call exactly once per eye per admitted pair,
// either eye may arrive first; paired by pose_seq, never by arrival order).
// hvcc/au are COPIED into scratch immediately (no retention of caller bufs).
// Returns 0 on accept (second eye may trigger atomic send), DROP/BUSY/ERR.
int q72j_on_encoded(q72j_t *j, int eye, uint32_t pose_seq,
                    int is_key, uint32_t epoch,
                    const uint8_t *hvcc, size_t hvcc_len,
                    const uint8_t *au, size_t au_len, int status);

// Bounce-safe session boundary: requires slot idle; clears seq/history,
// forces synchronized rekey, preserves no browser clock. No-op on fault.
void q72j_begin_session(q72j_t *j);
// Advisory rekey: adapter cannot bump the Ward VT epoch itself; the real
// join must ALSO forward to q72e_request_keyframe via the bridge. Here we
// set need_rekey + rekey_epoch = last_epoch+1 so deltas are suppressed until
// fresh keys on both eyes.
void q72j_request_keyframe(q72j_t *j);

typedef struct q72j_stats {
  uint64_t admitted, dropped_busy, dropped_stale;
  uint64_t sent_pairs, held_pairs;
  uint64_t dropped_send, dropped_rekey, faults, rekeys;
  uint32_t epoch_last, epoch_rekey;
  uint32_t last_pose_seq, prev_sent[2];
  uint64_t transport_gen;
  int need_rekey, fault;
  char error[160];
} q72j_stats_t;
void q72j_stats(q72j_t *j, q72j_stats_t *out);

// Pure-CPU wire predicate (no lock, no transport): byte-identical layout to
// sealed q72e_wire_header (Q72F magic, seq/prev/eye/key/sample_ms/raster/
// hvcc_len/au_len/epoch/fourCC/matrices). Returns HDR len or 0 on cap breach.
size_t q72j_wire_header(uint8_t out[Q72J_WIRE_HDR],
                        uint32_t pose_seq, uint32_t prev_encoded_seq,
                        int eye, int is_key, double sample_ms,
                        uint16_t coded_w, uint16_t coded_h,
                        uint32_t hvcc_len, uint32_t au_len,
                        uint32_t codec_epoch,
                        const float cam_to_world[16],
                        const float projection[16]);

#ifdef __cplusplus
}
#endif
