#pragma once
// q72j2_join.h — Native Ward => Quest transport depth-2 publication adapter.
// ISOLATED EVOLUTION of q72j (single slot). All q72j_* files are preserved
// untouched; this file + q72j2_join.c + q72j2_proof.c + build-depth2.sh are the
// ONLY new artifacts under native-quest-join (parallel code elsewhere).
//
// Purpose: preserve exactly two pending encoded pairs and ordered downstream
// publication. Mac producer 89.21/120s was verified only with real ready
// slots=2; q72j depth-1 loses that capacity, q72n_submit_nv12_pair re-encodes
// and loses depth. This adapter NEVER encodes/re-encodes, NEVER invents pose,
// NEVER widens acceptance. It takes ALREADY-ENCODED Ward dual-VT outputs
// (AU + hvcC + key + epoch per eye, paired by pose_seq) and publishes WIRE
// Q72F records via Go BSendPairGen, reusing the exact q72e_wire_header byte
// layout (176B) and the exact BSendPairGen atomic fenced path.
//
// Guards (mirrors q72n_link.m + q72j):
//   session generation captured with exact pose at admit (capture fence),
//   monotonic accepted sequence, reference previous (prev_sent per eye,
//   computed at DRAIN time so pipelined N+1 deltas get exact prev),
//   independent clocks (host PTS ordering-adjacent only; browser sample_ms
//   rides the wire, never drives PTS/ordering), synchronized epoch/rekey,
//   both eyes atomic per pair, no key leakage, strict admission-order drain.
//
// CPU-safe: pure C, no Metal/VT/IOSurface/Go. Live join needs the coordinator
// to retain AU bytes + full pose at VT completion and link the real Go
// libtransport.a. See switch + connector seams below.
//
// Connector seams (opt-in, all default OFF/safe):
//   q72j2_set_publish(1)  — publish via BSendPairGen on stereo-complete drain.
//                           Default 0 = diagnostic hold (validate + hold).
//   q72j2_cancel(seq)     — unadmit reserved-but-not-VT (VT dropped frame).
//   q72j2_begin_session() — bounce-safe boundary, requires idle (else defers).
//   q72j2_reset()         — bounded recovery: drop pending, force rekey.
//   q72j2_request_keyframe() — advisory rekey (coordinator must ALSO forward
//                           to q72e_request_keyframe via the bridge; adapter
//                           cannot bump the Ward VT epoch itself).
//   q72j2_stats() / q72j2_wire_header() — introspection + pure-CPU predicate.
//
// Limits (explicit, not hidden):
//   Q72J2_DEPTH is exactly 2 (no tuning, no unbounded queue; 3rd admit BUSY).
//   Per-slot per-eye bounded storage Q72J2_REC_MAX (HDR+16K hvcc+2M AU).
//   No malloc in admit/on_encoded/cancel hot paths (preallocated at create).
//   Drain holds the adapter lock across <=2 bounded BSendPairGen calls so
//   cross-pair interleavings cannot corrupt references (documented).
//   Mixed key/delta, epoch mismatch, stale gen, double callback => fail-closed
//   drop + need_rekey (IDR regeneration), never partial send.
//   Dropping an encoded predecessor forces rekey so successor deltas cannot
//   reference a never-sent seq. Dropping a bare reservation (no encoded eyes)
//   does NOT force rekey and must not strand the earlier slot.
//   Transport gen fence per slot (cap at admit vs cur at drain); any mismatch
//   drops the head, forces rekey, never ambiguous stale.
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define Q72J2_WIRE_HDR 176
#define Q72J2_WIRE_HVCC_MAX 16384
#define Q72J2_WIRE_AU_MAX 2097152
#define Q72J2_REC_MAX (Q72J2_WIRE_HDR + Q72J2_WIRE_HVCC_MAX + Q72J2_WIRE_AU_MAX)
#define Q72J2_POSE_LEN 280
#define Q72J2_ASYM_KEY_MAX_AU 500000
#define Q72J2_DEPTH 2
#define Q72J2_GEN_UNKNOWN (~(uint64_t)0)

// Return codes (mirror q72j/q72n; never invent new success).
#define Q72J2_OK_ADMITTED 0
#define Q72J2_OK_SENT 0
#define Q72J2_OK_HELD 10     // publish switch OFF: validated + held, never sent
#define Q72J2_DROP_BUSY 1
#define Q72J2_DROP_STALE 2
#define Q72J2_ERR_ARGS -1
#define Q72J2_ERR_TRANSPORT -4
#define Q72J2_ERR_ENCODER -3
#define Q72J2_ERR_MISMATCH -5

typedef struct q72j2_pose {
  uint32_t pose_seq;   // WIRE poseSeq, starts at 1, strictly increasing
  double sample_ms;    // ORIGINAL browser sample ms (wire only, never PTS)
  float left_cw[16];
  float left_proj[16];
  float right_cw[16];
  float right_proj[16];
} q72j2_pose_t;

typedef struct q72j2 q72j2_t;

// Publish switch: 0 = diagnostic only (default, validate+hold, never send).
// 1 = publish via BSendPairGen on stereo-complete drain, strict admit order.
void q72j2_set_publish(int on);
int q72j2_get_publish(void);

int q72j2_create(q72j2_t **out);
void q72j2_destroy(q72j2_t *j);

// Admit one fresh Ward pair BEFORE VT completes. Binds BGeneration() at admit
// (capture fence), copies pose immutably, enforces monotonic pose_seq.
// Up to Q72J2_DEPTH pending; further admits => DROP_BUSY (bounded overflow).
// Returns ADMITTED / DROP_STALE / DROP_BUSY / ERR_*.
int q72j2_admit(q72j2_t *j, const q72j2_pose_t *pose);

// Per-eye encoded completion (call exactly once per eye per admitted pair,
// either eye may arrive first; paired by pose_seq, never by arrival order).
// hvcc/au are COPIED into per-slot bounded storage immediately (no retention
// of caller bufs). Wire headers are built at DRAIN time so pipelined N+1
// deltas get exact prev. A stereo-complete successor whose predecessor is
// still incomplete is HELD (returns 0, no send) until the predecessor
// drains; drain then emits in strict admission order (atomic BSendPairGen
// per pair). Double callback for the same eye+seq => ERR_MISMATCH, that slot
// marked failed (dropped at drain with IDR regeneration), other slot intact.
// Returns 0 on accept-or-sent (check transport counters for send), HELD when
// diagnostic hold drained, DROP/BUSY/ERR otherwise.
int q72j2_on_encoded(q72j2_t *j, int eye, uint32_t pose_seq,
                     int is_key, uint32_t epoch,
                     const uint8_t *hvcc, size_t hvcc_len,
                     const uint8_t *au, size_t au_len, int status);

// Unadmit a reserved-but-not-VT pair (realistic VT drop: admitted but VT
// never completes, or coordinator must abandon). Must not strand the earlier
// slot: cancelling the tail leaves the head drainable; cancelling the head
// promotes the tail. If the cancelled slot had any encoded eyes AND a
// successor remains pending, forces need_rekey (IDR regeneration) so
// successor deltas cannot reference a never-sent seq. Bare reservations
// (no encoded eyes) never force rekey. Returns 0 on cancel, DROP_STALE if no
// such pending seq, ERR_ARGS on null.
int q72j2_cancel(q72j2_t *j, uint32_t pose_seq);

// Bounce-safe session boundary: requires fully idle (no pending slots);
// clears seq/history, forces synchronized rekey, preserves no browser clock.
// Defers (no-op + error note) when pending. No-op on fault.
void q72j2_begin_session(q72j2_t *j);
// Bounded recovery: drop all pending (counted), clear seq/history, force
// rekey, clear fault/error. For use after fault or test teardown.
void q72j2_reset(q72j2_t *j);
// Advisory rekey: adapter cannot bump the Ward VT epoch itself; the real
// join must ALSO forward to q72e_request_keyframe via the bridge. Here we
// set need_rekey + rekey_epoch = last_epoch+1 so deltas are suppressed until
// fresh keys on both eyes.
void q72j2_request_keyframe(q72j2_t *j);

typedef struct q72j2_stats {
  uint64_t admitted, dropped_busy, dropped_stale;
  uint64_t sent_pairs, held_pairs;
  uint64_t dropped_send, dropped_rekey, faults, rekeys, cancelled;
  uint32_t epoch_last, epoch_rekey;
  uint32_t last_pose_seq, prev_sent[2];
  uint32_t pending_slots, head_seq;
  uint64_t transport_gen;
  int need_rekey, fault;
  char error[160];
} q72j2_stats_t;
void q72j2_stats(q72j2_t *j, q72j2_stats_t *out);

// Pure-CPU wire predicate (no lock, no transport): byte-identical layout to
// sealed q72e_wire_header (Q72F magic, seq/prev/eye/key/sample_ms/raster/
// hvcc_len/au_len/epoch/fourCC/matrices). Returns HDR len or 0 on cap breach.
size_t q72j2_wire_header(uint8_t out[Q72J2_WIRE_HDR],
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
