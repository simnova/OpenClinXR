// q72j_wire.c — Staged SOURCE seam: guarded producer VT AU callbacks =>
// verified q72j2 ordered publication. Pure C, no GPU/service. Own scope:
// native-quest-join only; q72j2_* untouched. Lock order is ALWAYS wire lock
// -> q72j2 lock (via calls); no reverse path exists (q72j2 never calls back
// into wire). No malloc on submit/VT paths (side table preallocated in the
// handle; q72j2 preallocates its own stores at create).
#include "q72j_wire.h"

#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <pthread.h>

typedef struct {
  int used;
  int has_pose;      // 0 = seq-only reservation (wide-NAPI half), 1 = full payload
  uint32_t seq;
  q72j2_pose_t pose; // immutable renderer-ticket copy (full matrices/time)
} wire_side_t;

struct q72j_wire {
  pthread_mutex_t lock;
  q72j2_t *j;
  wire_side_t side[Q72J_WIRE_SIDE];
  uint64_t submits, attaches, seq_reserves, vt_calls;
  uint64_t missing_meta_drops, pacing_busy, cancelled, resets, rekey_hooks;
  q72j_wire_rekey_fn rekey_fn;
  void *rekey_ctx;
  char error[160];
};

void q72j_wire_set_publish(int on) { q72j2_set_publish(on); }
int q72j_wire_get_publish(void) { return q72j2_get_publish(); }

int q72j_wire_create(q72j_wire_t **out) {
  if (out) *out = NULL;
  if (!out) return Q72J_WIRE_ERR_ARGS;
  q72j_wire_t *w = (q72j_wire_t *)calloc(1, sizeof(*w));
  if (!w) return Q72J_WIRE_ERR_ARGS;
  pthread_mutex_init(&w->lock, NULL);
  if (q72j2_create(&w->j) != Q72J2_OK_ADMITTED || !w->j) {
    pthread_mutex_destroy(&w->lock);
    free(w);
    return Q72J_WIRE_ERR_ARGS;
  }
  *out = w;
  return Q72J_WIRE_OK_ADMITTED;
}

void q72j_wire_destroy(q72j_wire_t *w) {
  if (!w) return;
  q72j2_destroy(w->j);
  pthread_mutex_destroy(&w->lock);
  memset(w, 0, sizeof(*w));
  free(w);
}

static int side_find(q72j_wire_t *w, uint32_t seq) {
  for (int i = 0; i < Q72J_WIRE_SIDE; i++)
    if (w->side[i].used && w->side[i].seq == seq) return i;
  return -1;
}

static int side_free(q72j_wire_t *w) {
  for (int i = 0; i < Q72J_WIRE_SIDE; i++)
    if (!w->side[i].used) return i;
  return -1;
}

// Caller holds w->lock. Prunes staged side entries retired inside q72j2 by a
// drain (send or fail-closed drop): seqs at/below the sent frontier are gone;
// with pending>0 any full-payload entry below the head seq is retired; with
// pending==0 every admitted (has_pose) entry is retired. Seq-only
// reservations (has_pose==0, never admitted) are never pruned here.
static void prune_locked(q72j_wire_t *w) {
  q72j2_stats_t js;
  // q72j2_stats takes the adapter lock: wire->adapter order, always safe.
  q72j2_stats(w->j, &js);
  for (int i = 0; i < Q72J_WIRE_SIDE; i++) {
    if (!w->side[i].used || !w->side[i].has_pose) continue;
    uint32_t sq = w->side[i].seq;
    if (js.prev_sent[0] != 0 && sq <= js.prev_sent[0]) {
      memset(&w->side[i], 0, sizeof(w->side[i]));
      continue;
    }
    if (js.pending_slots == 0) {
      memset(&w->side[i], 0, sizeof(w->side[i]));
      continue;
    }
    if (sq < js.head_seq) memset(&w->side[i], 0, sizeof(w->side[i]));
  }
}

static void wire_note(q72j_wire_t *w, const char *msg) {
  snprintf(w->error, sizeof(w->error), "%.159s", msg ? msg : "wire");
}

int q72j_wire_submit_guarded(q72j_wire_t *w, const q72j2_pose_t *pose) {
  if (!w || !pose || pose->pose_seq == 0) return Q72J_WIRE_ERR_ARGS;
  uint32_t seq = pose->pose_seq;
  pthread_mutex_lock(&w->lock);
  if (side_find(w, seq) >= 0) {
    w->pacing_busy++;
    wire_note(w, "duplicate guarded submit");
    pthread_mutex_unlock(&w->lock);
    return Q72J_WIRE_DROP_STALE;
  }
  int fi = side_free(w);
  if (fi < 0) {
    w->pacing_busy++;
    wire_note(w, "side staging full (pacing)");
    pthread_mutex_unlock(&w->lock);
    return Q72J_WIRE_DROP_BUSY;
  }
  w->side[fi].used = 1;
  w->side[fi].has_pose = 1;
  w->side[fi].seq = seq;
  memcpy(&w->side[fi].pose, pose, sizeof(*pose));
  w->submits++;
  pthread_mutex_unlock(&w->lock);

  // Admit to depth-2 (binds BGeneration capture fence, monotonic seq).
  int rc = q72j2_admit(w->j, pose);
  if (rc != Q72J2_OK_ADMITTED) {
    pthread_mutex_lock(&w->lock);
    int si = side_find(w, seq);
    if (si >= 0) memset(&w->side[si], 0, sizeof(w->side[si]));
    if (rc == Q72J2_DROP_BUSY) {
      w->pacing_busy++;
      wire_note(w, "q72j2 depth bound (pacing: offer next pair)");
    } else {
      wire_note(w, "guarded submit not admitted (stale/transport)");
    }
    pthread_mutex_unlock(&w->lock);
  }
  if (rc == Q72J2_OK_ADMITTED) return Q72J_WIRE_OK_ADMITTED;
  if (rc == Q72J2_DROP_BUSY) return Q72J_WIRE_DROP_BUSY;
  if (rc == Q72J2_DROP_STALE) return Q72J_WIRE_DROP_STALE;
  return rc; // ERR_* passthrough (same code space)
}

int q72j_wire_submit_seq(q72j_wire_t *w, uint32_t seq) {
  if (!w || seq == 0) return Q72J_WIRE_ERR_ARGS;
  pthread_mutex_lock(&w->lock);
  if (side_find(w, seq) >= 0) {
    w->pacing_busy++;
    wire_note(w, "duplicate seq reservation");
    pthread_mutex_unlock(&w->lock);
    return Q72J_WIRE_DROP_STALE;
  }
  int fi = side_free(w);
  if (fi < 0) {
    w->pacing_busy++;
    wire_note(w, "side staging full (pacing)");
    pthread_mutex_unlock(&w->lock);
    return Q72J_WIRE_DROP_BUSY;
  }
  w->side[fi].used = 1;
  w->side[fi].has_pose = 0; // pose arrives via attach_side
  w->side[fi].seq = seq;
  memset(&w->side[fi].pose, 0, sizeof(w->side[fi].pose));
  w->seq_reserves++;
  pthread_mutex_unlock(&w->lock);
  return Q72J_WIRE_OK_ADMITTED;
}

int q72j_wire_attach_side(q72j_wire_t *w, uint32_t seq,
                          const q72j2_pose_t *pose) {
  if (!w || !pose || seq == 0 || pose->pose_seq != seq)
    return Q72J_WIRE_ERR_ARGS;
  pthread_mutex_lock(&w->lock);
  int si = side_find(w, seq);
  if (si < 0) {
    w->missing_meta_drops++;
    wire_note(w, "attach without seq reservation (stale)");
    pthread_mutex_unlock(&w->lock);
    return Q72J_WIRE_DROP_STALE;
  }
  if (w->side[si].has_pose) {
    w->pacing_busy++;
    wire_note(w, "duplicate side attach");
    pthread_mutex_unlock(&w->lock);
    return Q72J_WIRE_DROP_STALE;
  }
  memcpy(&w->side[si].pose, pose, sizeof(*pose));
  w->side[si].has_pose = 1;
  w->attaches++;
  pthread_mutex_unlock(&w->lock);

  int rc = q72j2_admit(w->j, pose);
  if (rc != Q72J2_OK_ADMITTED) {
    pthread_mutex_lock(&w->lock);
    int sj = side_find(w, seq);
    if (sj >= 0) memset(&w->side[sj], 0, sizeof(w->side[sj]));
    if (rc == Q72J2_DROP_BUSY) {
      w->pacing_busy++;
      wire_note(w, "q72j2 depth bound on attach (pacing)");
    } else {
      wire_note(w, "side attach not admitted (stale/transport)");
    }
    pthread_mutex_unlock(&w->lock);
  }
  if (rc == Q72J2_OK_ADMITTED) return Q72J_WIRE_OK_ADMITTED;
  if (rc == Q72J2_DROP_BUSY) return Q72J_WIRE_DROP_BUSY;
  if (rc == Q72J2_DROP_STALE) return Q72J_WIRE_DROP_STALE;
  return rc;
}

int q72j_wire_on_vt(q72j_wire_t *w, int eye, uint32_t seq,
                    int is_key, uint32_t epoch,
                    const uint8_t *hvcc, size_t hvcc_len,
                    const uint8_t *au, size_t au_len, int status) {
  if (!w || (eye != 0 && eye != 1) || seq == 0) return Q72J_WIRE_ERR_ARGS;
  pthread_mutex_lock(&w->lock);
  w->vt_calls++;
  int si = side_find(w, seq);
  if (si < 0 || !w->side[si].has_pose) {
    // Fail-closed: never forward unattributed completions into q72j2 (one
    // stray VT callback must not fault the depth-2 adapter). Counted for the
    // coordinator pacing/missing diagnostics.
    w->missing_meta_drops++;
    wire_note(w, "VT without staged side metadata (fail-closed)");
    pthread_mutex_unlock(&w->lock);
    return Q72J_WIRE_ERR_MISMATCH;
  }
  pthread_mutex_unlock(&w->lock);

  // Transient payload: q72j2 copies hvcc/AU synchronously; no retention of
  // caller buffers on either side of this call.
  int rc = q72j2_on_encoded(w->j, eye, seq, is_key, epoch,
                            hvcc, hvcc_len, au, au_len, status);
  pthread_mutex_lock(&w->lock);
  prune_locked(w);
  if (rc != Q72J2_OK_ADMITTED && rc != Q72J_WIRE_OK_ADMITTED && rc != 0)
    wire_note(w, "VT completion retired with adapter verdict");
  pthread_mutex_unlock(&w->lock);
  return rc; // same code space as q72j2
}

int q72j_wire_cancel(q72j_wire_t *w, uint32_t seq) {
  if (!w || seq == 0) return Q72J_WIRE_ERR_ARGS;
  pthread_mutex_lock(&w->lock);
  int si = side_find(w, seq);
  if (si >= 0) memset(&w->side[si], 0, sizeof(w->side[si]));
  w->cancelled++;
  pthread_mutex_unlock(&w->lock);
  int rc = q72j2_cancel(w->j, seq);
  pthread_mutex_lock(&w->lock);
  prune_locked(w);
  pthread_mutex_unlock(&w->lock);
  return rc;
}

void q72j_wire_begin_session(q72j_wire_t *w) {
  if (!w) return;
  q72j2_begin_session(w->j);
}

void q72j_wire_reset(q72j_wire_t *w) {
  if (!w) return;
  pthread_mutex_lock(&w->lock);
  for (int i = 0; i < Q72J_WIRE_SIDE; i++) memset(&w->side[i], 0, sizeof(w->side[i]));
  w->resets++;
  wire_note(w, "reset");
  pthread_mutex_unlock(&w->lock);
  q72j2_reset(w->j);
}

void q72j_wire_stop(q72j_wire_t *w) {
  if (!w) return;
  q72j_wire_reset(w);
  q72j_wire_set_publish(0); // clean handoff: back to diagnostic hold
}

void q72j_wire_request_keyframe(q72j_wire_t *w) {
  if (!w) return;
  q72j2_request_keyframe(w->j);
  q72j_wire_rekey_fn fn = NULL;
  void *ctx = NULL;
  pthread_mutex_lock(&w->lock);
  fn = w->rekey_fn;
  ctx = w->rekey_ctx;
  if (fn) w->rekey_hooks++;
  pthread_mutex_unlock(&w->lock);
  // Coordinator VT hook runs WITHOUT locks: real join forwards to
  // q72e_request_keyframe via the bridge (adapter cannot bump VT epoch).
  if (fn) fn(ctx);
}

void q72j_wire_set_rekey_hook(q72j_wire_t *w, q72j_wire_rekey_fn fn,
                              void *ctx) {
  if (!w) return;
  pthread_mutex_lock(&w->lock);
  w->rekey_fn = fn;
  w->rekey_ctx = ctx;
  pthread_mutex_unlock(&w->lock);
}

void q72j_wire_stats(q72j_wire_t *w, q72j_wire_stats_t *out) {
  if (!w || !out) return;
  pthread_mutex_lock(&w->lock);
  memset(out, 0, sizeof(*out));
  out->submits = w->submits;
  out->attaches = w->attaches;
  out->seq_reserves = w->seq_reserves;
  out->vt_calls = w->vt_calls;
  out->missing_meta_drops = w->missing_meta_drops;
  out->pacing_busy = w->pacing_busy;
  out->cancelled = w->cancelled;
  out->resets = w->resets;
  out->rekey_hooks = w->rekey_hooks;
  uint32_t n = 0;
  for (int i = 0; i < Q72J_WIRE_SIDE; i++) if (w->side[i].used) n++;
  out->side_used = n;
  snprintf(out->error, sizeof(out->error), "%.159s", w->error);
  pthread_mutex_unlock(&w->lock);
  q72j2_stats(w->j, &out->j2);
}
