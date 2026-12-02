#pragma once
// q72j_wire.h — Staged SOURCE seam: guarded Mac producer (q72gp) VT
// access-unit callbacks => verified q72j2 ordered publication.
//
// SCOPE: native-quest-join only. All q72j2_* files preserved untouched.
// This header + q72j_wire.c + run-publish-preflight.* are the ONLY new
// artifacts (prefix q72j_wire / run-publish-preflight).
//
// What this is: a narrow executable private staged bridge. It NEVER encodes
// or re-encodes, NEVER invents pose, NEVER widens acceptance, adds NO GPU,
// NO browser, NO ADB, NO service, NO provider credentials. Pure C + pthread.
//
// Live path (coordinator runs release):
//   renderer ticket (guard accept, exact full32 seq) retains immutable pose
//     payload (full matrices + sample_ms) keyed by seq
//     -> q72j_wire_submit_guarded(&pose) BEFORE VT submit (binds BGeneration
//        capture fence inside q72j2_admit, depth <= 2, monotonic seq)
//   VT completion threads (either eye first, transient AU/hvcC, exactly once
//     per eye) -> q72j_wire_on_vt(eye, seq=pair_id, is_key, epoch, hvcc, au)
//     which copies into q72j2 and drains in strict admission order via the
//     atomic BSendPairGen fenced path.
// Wide-NAPI fallback (only if the current NAPI seam cannot carry the full
// pose at submit): q72j_wire_submit_seq(seq) reserves, then
// q72j_wire_attach_side(seq, &pose) completes before VT. A VT arrival with
// no (or incomplete) side metadata is fail-closed: counted, never forwarded
// to q72j2 (so one stray completion cannot fault the depth-2 adapter), never
// sent. Pacing overflow (side full or q72j2 busy) returns DROP_BUSY with
// pacing diagnostics, no hidden queue beyond depth 2.
//
// Lifecycle/order: opt-in publish switch (default OFF = diagnostic hold,
// mirrors q72j2). stop/reset clear staged side metadata + q72j2 slots and
// force rekey. request_keyframe sets the adapter IDR gate AND invokes the
// coordinator-linked VT rekey hook (real join must forward to
// q72e_request_keyframe; the adapter cannot bump the VT epoch itself).
// Transport pair bound is obeyed inside q72j2 (atomic BSendPairGen per pair).
//
// Live link (coordinator only): this TU needs BSendPairGen/BGeneration/
// BNeedsRekey from the real Go libtransport.a, plus the coordinator's
// guard/VT session (q72e_dualvt.m, guard gate) and Apple frameworks
// (Foundation/CoreMedia/CoreVideo/VideoToolbox/IOSurface/Metal). The CPU
// proof links transport stubs instead; see run-publish-preflight.sh and the
// proof JSON liveBlocker. Board/live honesty: staged path only, no claim of
// physical publish without the coordinator release arm.
#include <stddef.h>
#include <stdint.h>

#include "q72j2_join.h"

#ifdef __cplusplus
extern "C" {
#endif

#define Q72J_WIRE_SIDE 4  // staged metadata slots (pacing diagnostics only;
                          // admitted to q72j2 max Q72J2_DEPTH=2, never more)
#define Q72J_WIRE_GEN_UNKNOWN (~(uint64_t)0)

// Return codes mirror q72j2 (never invent new success).
#define Q72J_WIRE_OK_ADMITTED 0
#define Q72J_WIRE_OK_SENT 0
#define Q72J_WIRE_OK_HELD 10
#define Q72J_WIRE_DROP_BUSY 1
#define Q72J_WIRE_DROP_STALE 2
#define Q72J_WIRE_ERR_ARGS -1
#define Q72J_WIRE_ERR_TRANSPORT -4
#define Q72J_WIRE_ERR_ENCODER -3
#define Q72J_WIRE_ERR_MISMATCH -5

typedef struct q72j_wire q72j_wire_t;

// Opt-in publish: 0 = diagnostic hold (default, validate+hold, never send).
// 1 = publish via BSendPairGen on stereo-complete drain. Propagates to the
// process-global q72j2 switch.
void q72j_wire_set_publish(int on);
int q72j_wire_get_publish(void);

int q72j_wire_create(q72j_wire_t **out);
void q72j_wire_destroy(q72j_wire_t *w);

// Narrow staged submit: full immutable renderer-ticket payload (exact full32
// seq + matrices + sample_ms) BEFORE VT submit. Copies pose into the staged
// side table AND admits to q72j2 (capture fence). Returns ADMITTED /
// DROP_STALE (dup/old) / DROP_BUSY (side full or q72j2 depth bound) / ERR_*.
int q72j_wire_submit_guarded(q72j_wire_t *w, const q72j2_pose_t *pose);

// Wide-NAPI split option (ONLY if the NAPI seam cannot carry pose at submit):
// reserve seq first, then attach the full side payload keyed by the same seq
// before any VT completion for it. submit_seq takes no pose; attach_side
// validates pose->pose_seq == seq and admits to q72j2. Either step can return
// BUSY/STALE fail-closed; a half-reserved (no-pose) seq never admits.
int q72j_wire_submit_seq(q72j_wire_t *w, uint32_t seq);
int q72j_wire_attach_side(q72j_wire_t *w, uint32_t seq,
                          const q72j2_pose_t *pose);

// VT access-unit completion: feed TRANSIENT AU/hvcC once per eye (either eye
// may arrive first; paired by seq=pair_id, never by arrival order). The
// pointers are copied synchronously into q72j2; caller retains no lifetime.
// Missing/incomplete side metadata => fail-closed ERR_MISMATCH + missing
// diagnostic, q72j2 untouched (no adapter fault), never sent.
int q72j_wire_on_vt(q72j_wire_t *w, int eye, uint32_t seq,
                    int is_key, uint32_t epoch,
                    const uint8_t *hvcc, size_t hvcc_len,
                    const uint8_t *au, size_t au_len, int status);

// Unadmit a reserved-but-not-VT seq (VT drop path). Frees the side slot and
// delegates to q72j2_cancel (encoded-predecessor cancel forces IDR there).
int q72j_wire_cancel(q72j_wire_t *w, uint32_t seq);

// Bounce-safe session boundary (delegates; requires idle, else defers) and
// bounded recovery (clears side table + q72j2 slots, forces rekey). stop is
// reset + publish OFF for a clean coordinator handoff.
void q72j_wire_begin_session(q72j_wire_t *w);
void q72j_wire_reset(q72j_wire_t *w);
void q72j_wire_stop(q72j_wire_t *w);

// Advisory rekey: sets the adapter IDR gate AND invokes the coordinator VT
// hook (real join forwards to q72e_request_keyframe via the bridge). No-op
// without a hook except the adapter gate. Hook runs without locks held.
void q72j_wire_request_keyframe(q72j_wire_t *w);
typedef void (*q72j_wire_rekey_fn)(void *ctx);
void q72j_wire_set_rekey_hook(q72j_wire_t *w, q72j_wire_rekey_fn fn,
                              void *ctx);

typedef struct q72j_wire_stats {
  uint64_t submits, attaches, seq_reserves, vt_calls;
  uint64_t missing_meta_drops, pacing_busy, cancelled, resets, rekey_hooks;
  uint32_t side_used;
  char error[160];
  q72j2_stats_t j2;  // embedded depth-2 adapter snapshot
} q72j_wire_stats_t;
void q72j_wire_stats(q72j_wire_t *w, q72j_wire_stats_t *out);

#ifdef __cplusplus
}
#endif
