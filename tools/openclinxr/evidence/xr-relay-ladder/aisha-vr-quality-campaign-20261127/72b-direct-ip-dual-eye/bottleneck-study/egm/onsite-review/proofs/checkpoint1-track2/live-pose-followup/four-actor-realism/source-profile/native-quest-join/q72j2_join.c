// q72j2_join.c — depth-2 native Ward encoded publication adapter (pure C).
// Isolated evolution of q72j (depth 1). Preserves exactly two pending encoded
// pairs with ordered downstream publication. No encode/re-encode, no pose
// invention. Wire headers built at DRAIN time for exact prev. Drain holds the
// adapter lock across <=2 bounded BSendPairGen calls so cross-pair callback
// interleavings cannot corrupt references.
#include "q72j2_join.h"
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include <math.h>
#include <pthread.h>

// ---- Transport imports: MUST match q72n_transport.h / bridge.h verbatim. ----
int BSendPairGen(unsigned long long capGen,
                 const unsigned char *ldata, int llen,
                 const unsigned char *rdata, int rlen);
unsigned long long BGeneration(void);
int BNeedsRekey(void);

static int g_publish2 = 0;
void q72j2_set_publish(int on) { g_publish2 = on ? 1 : 0; }
int q72j2_get_publish(void) { return g_publish2; }

// ---- Q72F header: byte-identical to sealed q72e_wire.c layout. ----
static void w32(uint8_t *p, uint32_t v) {
  p[0]=(uint8_t)v; p[1]=(uint8_t)(v>>8); p[2]=(uint8_t)(v>>16); p[3]=(uint8_t)(v>>24);
}
static void w16(uint8_t *p, uint16_t v) { p[0]=(uint8_t)v; p[1]=(uint8_t)(v>>8); }
static void wf64(uint8_t *p, double v) { memcpy(p,&v,8); }
static void wf32n(uint8_t *p, const float *m) {
  if (!m) { memset(p,0,64); return; }
  for (int i=0;i<16;i++) memcpy(p+4*i,&m[i],4);
}

size_t q72j2_wire_header(uint8_t out[Q72J2_WIRE_HDR],
                         uint32_t pose_seq, uint32_t prev_encoded_seq,
                         int eye, int is_key, double sample_ms,
                         uint16_t coded_w, uint16_t coded_h,
                         uint32_t hvcc_len, uint32_t au_len,
                         uint32_t codec_epoch,
                         const float cam_to_world[16],
                         const float projection[16]) {
  if (!out) return 0;
  if (hvcc_len > Q72J2_WIRE_HVCC_MAX || au_len > Q72J2_WIRE_AU_MAX) return 0;
  if (eye != 0 && eye != 1) return 0;
  if (!is_key && hvcc_len != 0) return 0; // WIRE: delta omits hvcC
  memset(out, 0, Q72J2_WIRE_HDR);
  out[0]='Q'; out[1]='7'; out[2]='2'; out[3]='F';
  w32(out+4, pose_seq);
  w32(out+8, prev_encoded_seq);
  out[12]=(uint8_t)eye;
  out[13]=is_key?1u:0u;
  wf64(out+16, sample_ms);
  w16(out+24, coded_w);
  w16(out+26, coded_h);
  w32(out+28, hvcc_len);
  w32(out+32, au_len);
  w32(out+36, codec_epoch);
  out[40]='h'; out[41]='v'; out[42]='c'; out[43]='1';
  wf32n(out+48, cam_to_world);
  wf32n(out+112, projection);
  return Q72J2_WIRE_HDR;
}

typedef struct {
  int used;
  uint32_t pose_seq;
  double sample_ms;
  uint64_t cap_gen;
  uint64_t admit_order;
  float lcw[16], lpr[16], rcw[16], rpr[16];
  int got[2], key[2], failed;
  uint32_t epochs[2];
  size_t hvcc_lens[2], au_lens[2];
} slot2_t;

struct q72j2 {
  pthread_mutex_t lock;
  uint32_t last_pose_seq, prev_sent[2];
  int need_rekey;
  uint32_t rekey_epoch, last_epoch;
  int fault; char error[160];
  uint64_t admit_counter;
  slot2_t slots[Q72J2_DEPTH];
  // Per-slot per-eye bounded storage: [HDR reserved][hvcc][AU].
  // Header written at drain; payload copied at on_encoded.
  uint8_t *store[Q72J2_DEPTH][2];
  uint64_t admitted, dropped_busy, dropped_stale;
  uint64_t sent_pairs, held_pairs, dropped_send, dropped_rekey, faults, rekeys, cancelled;
};

static void fault_locked(q72j2_t *j, const char *msg) {
  j->need_rekey = 1;
  if (j->last_epoch + 1 > j->rekey_epoch) j->rekey_epoch = j->last_epoch + 1;
  if (j->rekey_epoch < 1) j->rekey_epoch = 1;
  j->faults++; j->rekeys++;
  snprintf(j->error, sizeof(j->error), "%.159s", msg ? msg : "fault");
}

int q72j2_create(q72j2_t **out) {
  if (out) *out = NULL;
  if (!out) return Q72J2_ERR_ARGS;
  q72j2_t *j = (q72j2_t*)calloc(1, sizeof(*j));
  if (!j) return Q72J2_ERR_ARGS;
  pthread_mutex_init(&j->lock, NULL);
  for (int s=0;s<Q72J2_DEPTH;s++) for (int e=0;e<2;e++) {
    j->store[s][e] = (uint8_t*)malloc(Q72J2_REC_MAX);
    if (!j->store[s][e]) {
      for (int a=0;a<Q72J2_DEPTH;a++) for (int b=0;b<2;b++) {
        if (a < s || (a == s && b < e)) free(j->store[a][b]);
      }
      pthread_mutex_destroy(&j->lock); free(j);
      return Q72J2_ERR_ARGS;
    }
  }
  j->need_rekey = 1; j->rekey_epoch = 1;
  *out = j;
  return Q72J2_OK_ADMITTED;
}

void q72j2_destroy(q72j2_t *j) {
  if (!j) return;
  for (int s=0;s<Q72J2_DEPTH;s++) for (int e=0;e<2;e++) free(j->store[s][e]);
  pthread_mutex_destroy(&j->lock);
  memset(j,0,sizeof(*j)); free(j);
}

static int pose_ok2(const q72j2_pose_t *p) {
  if (!p || p->pose_seq == 0) return 0;
  if (p->sample_ms < 0 || !(p->sample_ms < 1e15)) return 0;
  const float *ms[] = {p->left_cw,p->left_proj,p->right_cw,p->right_proj};
  for (int m=0;m<4;m++) for (int i=0;i<16;i++) if (!isfinite(ms[m][i])) return 0;
  return 1;
}

static int slot_index(q72j2_t *j, uint32_t seq) {
  for (int s=0;s<Q72J2_DEPTH;s++)
    if (j->slots[s].used && j->slots[s].pose_seq == seq) return s;
  return -1;
}

static int head_index(q72j2_t *j) {
  int best = -1;
  for (int s=0;s<Q72J2_DEPTH;s++) {
    if (!j->slots[s].used) continue;
    if (best < 0 || j->slots[s].admit_order < j->slots[best].admit_order) best = s;
  }
  return best;
}

static int pending_count(q72j2_t *j) {
  int n = 0;
  for (int s=0;s<Q72J2_DEPTH;s++) if (j->slots[s].used) n++;
  return n;
}

int q72j2_admit(q72j2_t *j, const q72j2_pose_t *pose) {
  if (!j || !pose || !pose_ok2(pose)) return Q72J2_ERR_ARGS;
  pthread_mutex_lock(&j->lock);
  if (j->fault) { pthread_mutex_unlock(&j->lock); return Q72J2_ERR_ENCODER; }
  if (pose->pose_seq <= j->last_pose_seq) {
    j->dropped_stale++; pthread_mutex_unlock(&j->lock);
    return Q72J2_DROP_STALE;
  }
  if (pending_count(j) >= Q72J2_DEPTH) {
    j->dropped_busy++; pthread_mutex_unlock(&j->lock);
    return Q72J2_DROP_BUSY;
  }
  uint64_t cap = BGeneration();
  if (cap == Q72J2_GEN_UNKNOWN) { pthread_mutex_unlock(&j->lock); return Q72J2_ERR_TRANSPORT; }
  if (!j->need_rekey && BNeedsRekey() == 1) fault_locked(j, "transport requested rekey");
  int free_idx = -1;
  for (int s=0;s<Q72J2_DEPTH;s++) if (!j->slots[s].used) { free_idx = s; break; }
  if (free_idx < 0) { j->dropped_busy++; pthread_mutex_unlock(&j->lock); return Q72J2_DROP_BUSY; }
  slot2_t *sl = &j->slots[free_idx];
  memset(sl, 0, sizeof(*sl));
  sl->used = 1;
  sl->pose_seq = pose->pose_seq;
  sl->sample_ms = pose->sample_ms;
  sl->cap_gen = cap;
  sl->admit_order = ++j->admit_counter;
  memcpy(sl->lcw, pose->left_cw, sizeof(sl->lcw));
  memcpy(sl->lpr, pose->left_proj, sizeof(sl->lpr));
  memcpy(sl->rcw, pose->right_cw, sizeof(sl->rcw));
  memcpy(sl->rpr, pose->right_proj, sizeof(sl->rpr));
  j->admitted++;
  if (pose->pose_seq > j->last_pose_seq) j->last_pose_seq = pose->pose_seq;
  pthread_mutex_unlock(&j->lock);
  return Q72J2_OK_ADMITTED;
}

// Drain head-of-line while the head slot is stereo-complete. Caller holds lock.
// Returns 1 if at least one pair was sent, 2 if at least one held (and none
// sent), 0 if nothing drained, <0 on transport-level drain failure notice.
// failed/empty slots are dropped inline with IDR regeneration.
static int drain_locked(q72j2_t *j) {
  int drained_send = 0, drained_hold = 0;
  for (;;) {
    int hi = head_index(j);
    if (hi < 0) break;
    slot2_t *s = &j->slots[hi];
    if (s->failed) {
      // Failed heads retire fast even when incomplete so a poisoned
      // predecessor never strands a complete successor behind it.
      // No extra fault here: rekey was already forced when the slot was
      // marked failed (double/invalid/stereo). Bumping rekey_epoch again
      // would escalate past a healthy successor's fresh epoch.
      j->dropped_rekey++;
      j->need_rekey = 1;
      memset(s, 0, sizeof(*s));
      continue;
    }
    if (!s->got[0] || !s->got[1]) break; // head-of-line blocking: order first
    // Stereo key/epoch gate (evaluated at drain so pipelined N+1 deltas are
    // judged against the true post-predecessor state, not a stale snapshot).
    int asym_ok = 0;
    if (s->key[0] != s->key[1] && !j->need_rekey && s->epochs[0] == s->epochs[1]) {
      int k = s->key[0] ? 0 : 1, d = 1 - k;
      if (s->au_lens[k] <= Q72J2_ASYM_KEY_MAX_AU && j->prev_sent[d] != 0) asym_ok = 1;
    }
    if (!asym_ok && (s->key[0] != s->key[1] || s->epochs[0] != s->epochs[1] ||
        (j->need_rekey && (!s->key[0] || !s->key[1] || s->epochs[0] < j->rekey_epoch || s->epochs[1] < j->rekey_epoch)))) {
      s->failed = 1;
      j->dropped_rekey++;
      fault_locked(j, "stereo completion epoch or key mismatch");
      memset(s, 0, sizeof(*s));
      continue;
    }
    // Per-eye history gate for deltas (exact prev chain under order).
    if (!j->need_rekey) {
      for (int e=0;e<2;e++) {
        if (!s->key[e] && j->prev_sent[e] == 0) {
          s->failed = 1;
          break;
        }
      }
      if (s->failed) {
        j->dropped_rekey++;
        fault_locked(j, "delta without reference previous");
        memset(s, 0, sizeof(*s));
        continue;
      }
    }
    // Generation fence per slot.
    uint64_t cur = BGeneration();
    if (s->cap_gen == Q72J2_GEN_UNKNOWN || cur == Q72J2_GEN_UNKNOWN || s->cap_gen != cur) {
      j->dropped_send++;
      fault_locked(j, "stale capture generation");
      memset(s, 0, sizeof(*s));
      continue;
    }
    if (!g_publish2) {
      j->held_pairs++;
      drained_hold = 1;
      memset(s, 0, sizeof(*s));
      continue;
    }
    // Build both wire headers now (exact prev) then atomic send per pair.
    // Payloads already staged at [HDR][hvcc][AU] in store[hi][e].
    int ok = 1;
    int lens[2] = {0,0};
    for (int e=0;e<2;e++) {
      uint32_t prev = s->key[e] ? 0 : j->prev_sent[e];
      uint8_t *rec = j->store[hi][e];
      size_t hdr = q72j2_wire_header(rec, s->pose_seq, prev, e, s->key[e],
        s->sample_ms, 1792, 1792,
        (uint32_t)s->hvcc_lens[e], (uint32_t)s->au_lens[e], s->epochs[e],
        e ? s->rcw : s->lcw, e ? s->rpr : s->lpr);
      if (!hdr) { ok = 0; break; }
      lens[e] = (int)(hdr + s->hvcc_lens[e] + s->au_lens[e]);
    }
    if (!ok) {
      j->dropped_rekey++;
      fault_locked(j, "wire header build failed");
      memset(s, 0, sizeof(*s));
      continue;
    }
    // Bounded atomic send while holding the lock: references cannot move.
    uint64_t cap = s->cap_gen;
    int sent = BSendPairGen(cap, j->store[hi][0], lens[0], j->store[hi][1], lens[1]);
    uint32_t sq = s->pose_seq, ep0 = s->epochs[0], ep1 = s->epochs[1];
    int k0 = s->key[0], k1 = s->key[1];
    if (sent == 0) {
      j->sent_pairs++;
      drained_send = 1;
      j->prev_sent[0] = j->prev_sent[1] = sq;
      if (k0 && k1 && ep0 >= j->rekey_epoch && ep1 >= j->rekey_epoch) j->need_rekey = 0;
    } else {
      j->dropped_send++;
      fault_locked(j, "atomic transport pair failed");
    }
    memset(s, 0, sizeof(*s));
    if (sent != 0) break; // stop drain on transport failure (bounded)
  }
  if (drained_send) return 1;
  if (drained_hold) return 2;
  return 0;
}

int q72j2_on_encoded(q72j2_t *j, int eye, uint32_t pose_seq,
                     int is_key, uint32_t epoch,
                     const uint8_t *hvcc, size_t hvcc_len,
                     const uint8_t *au, size_t au_len, int status) {
  if (!j || (eye != 0 && eye != 1)) return Q72J2_ERR_ARGS;
  pthread_mutex_lock(&j->lock);
  if (j->fault) { pthread_mutex_unlock(&j->lock); return Q72J2_ERR_ENCODER; }
  int si = slot_index(j, pose_seq);
  if (si < 0) {
    // No ambiguous attribution: unknown seq never touches live slots.
    fault_locked(j, "unattributed encoded completion");
    pthread_mutex_unlock(&j->lock);
    return Q72J2_ERR_MISMATCH;
  }
  slot2_t *s = &j->slots[si];
  if (s->got[eye]) {
    // Double callback: refuse, fail only this slot, keep the other intact.
    s->failed = 1;
    fault_locked(j, "duplicate encoded completion");
    pthread_mutex_unlock(&j->lock);
    return Q72J2_ERR_MISMATCH;
  }
  if (s->failed) { pthread_mutex_unlock(&j->lock); return Q72J2_ERR_MISMATCH; }
  if (epoch > j->last_epoch) j->last_epoch = epoch;
  // Bounded per-eye copy now (pair results per slot). Wire header deferred.
  int valid = status == 0 && au && au_len > 0 && au_len <= Q72J2_WIRE_AU_MAX &&
    hvcc_len <= Q72J2_WIRE_HVCC_MAX && (!hvcc_len || hvcc) &&
    !(!is_key && hvcc_len != 0); // WIRE delta rule
  if (!valid) {
    s->got[eye] = 1; s->key[eye] = is_key ? 1 : 0;
    s->epochs[eye] = epoch; s->au_lens[eye] = au_len; s->hvcc_lens[eye] = hvcc_len;
    s->failed = 1;
    fault_locked(j, "encoded completion failed or invalid metadata");
    // Try to drain in case this completes the head (failed head drops fast
    // so the successor is not stranded behind a poisoned predecessor).
    int dr = drain_locked(j);
    (void)dr;
    pthread_mutex_unlock(&j->lock);
    return Q72J2_ERR_MISMATCH;
  }
  {
    uint8_t *base = j->store[si][eye];
    if (hvcc_len) memcpy(base + Q72J2_WIRE_HDR, hvcc, hvcc_len);
    memcpy(base + Q72J2_WIRE_HDR + hvcc_len, au, au_len);
  }
  s->got[eye] = 1; s->key[eye] = is_key ? 1 : 0;
  s->epochs[eye] = epoch;
  s->hvcc_lens[eye] = hvcc_len; s->au_lens[eye] = au_len;
  uint64_t sent0 = j->sent_pairs, held0 = j->held_pairs;
  uint64_t drk0 = j->dropped_rekey, drs0 = j->dropped_send;
  int dr = drain_locked(j);
  // Attribute the caller's outcome: still pending => held for order (0);
  // retired by send => SENT/HELD; retired by drop => MISMATCH (stereo/key)
  // or TRANSPORT (stale generation fence).
  if (slot_index(j, pose_seq) >= 0) { pthread_mutex_unlock(&j->lock); return 0; }
  if (j->sent_pairs > sent0 && pose_seq <= j->prev_sent[0] && j->prev_sent[0] != 0) {
    pthread_mutex_unlock(&j->lock); return Q72J2_OK_SENT;
  }
  if (j->held_pairs > held0) { pthread_mutex_unlock(&j->lock); return Q72J2_OK_HELD; }
  if (j->dropped_send > drs0) { pthread_mutex_unlock(&j->lock); return Q72J2_ERR_TRANSPORT; }
  if (j->dropped_rekey > drk0) { pthread_mutex_unlock(&j->lock); return Q72J2_ERR_MISMATCH; }
  (void)dr;
  pthread_mutex_unlock(&j->lock);
  if (dr == 1) return Q72J2_OK_SENT;
  return 0;
}

int q72j2_cancel(q72j2_t *j, uint32_t pose_seq) {
  if (!j || pose_seq == 0) return Q72J2_ERR_ARGS;
  pthread_mutex_lock(&j->lock);
  int si = slot_index(j, pose_seq);
  if (si < 0) { pthread_mutex_unlock(&j->lock); return Q72J2_DROP_STALE; }
  slot2_t *s = &j->slots[si];
  int had_encoded = (s->got[0] || s->got[1]);
  uint64_t my_order = s->admit_order;
  memset(s, 0, sizeof(*s));
  j->cancelled++;
  if (had_encoded) {
    // An encoded predecessor is gone: successors cannot reference it.
    int has_successor = 0;
    for (int k=0;k<Q72J2_DEPTH;k++) {
      if (j->slots[k].used && j->slots[k].admit_order > my_order) { has_successor = 1; break; }
    }
    if (has_successor) fault_locked(j, "cancelled encoded predecessor; IDR regeneration");
  }
  // If the new head is complete, try to drain so cancel never strands it.
  drain_locked(j);
  pthread_mutex_unlock(&j->lock);
  return 0;
}

void q72j2_begin_session(q72j2_t *j) {
  if (!j) return;
  pthread_mutex_lock(&j->lock);
  if (!j->fault) {
    if (pending_count(j) > 0) {
      j->dropped_rekey++;
      snprintf(j->error, sizeof(j->error), "session transition deferred until all pairs retire");
      pthread_mutex_unlock(&j->lock); return;
    }
    j->need_rekey = 1;
    j->rekey_epoch = j->last_epoch + 1; if (j->rekey_epoch < 1) j->rekey_epoch = 1;
    j->rekeys++;
    j->last_pose_seq = 0; j->prev_sent[0] = j->prev_sent[1] = 0;
  }
  pthread_mutex_unlock(&j->lock);
}

void q72j2_reset(q72j2_t *j) {
  if (!j) return;
  pthread_mutex_lock(&j->lock);
  int n = pending_count(j);
  if (n > 0) j->dropped_rekey += (uint64_t)n;
  for (int s=0;s<Q72J2_DEPTH;s++) memset(&j->slots[s], 0, sizeof(j->slots[s]));
  j->need_rekey = 1;
  j->rekey_epoch = j->last_epoch + 1; if (j->rekey_epoch < 1) j->rekey_epoch = 1;
  j->rekeys++;
  j->last_pose_seq = 0; j->prev_sent[0] = j->prev_sent[1] = 0;
  j->fault = 0;
  snprintf(j->error, sizeof(j->error), "reset");
  pthread_mutex_unlock(&j->lock);
}

void q72j2_request_keyframe(q72j2_t *j) {
  if (!j) return;
  pthread_mutex_lock(&j->lock);
  if (!j->fault) {
    j->need_rekey = 1;
    j->rekey_epoch = j->last_epoch + 1; if (j->rekey_epoch < 1) j->rekey_epoch = 1;
    j->rekeys++;
  }
  pthread_mutex_unlock(&j->lock);
}

void q72j2_stats(q72j2_t *j, q72j2_stats_t *out) {
  if (!j || !out) return;
  pthread_mutex_lock(&j->lock);
  memset(out, 0, sizeof(*out));
  out->admitted = j->admitted; out->dropped_busy = j->dropped_busy;
  out->dropped_stale = j->dropped_stale; out->sent_pairs = j->sent_pairs;
  out->held_pairs = j->held_pairs; out->dropped_send = j->dropped_send;
  out->dropped_rekey = j->dropped_rekey; out->faults = j->faults; out->rekeys = j->rekeys;
  out->cancelled = j->cancelled;
  out->epoch_last = j->last_epoch; out->epoch_rekey = j->rekey_epoch;
  out->last_pose_seq = j->last_pose_seq;
  out->prev_sent[0] = j->prev_sent[0]; out->prev_sent[1] = j->prev_sent[1];
  out->pending_slots = (uint32_t)pending_count(j);
  {
    int hi = head_index(j);
    out->head_seq = hi >= 0 ? j->slots[hi].pose_seq : 0;
  }
  out->need_rekey = j->need_rekey; out->fault = j->fault;
  out->transport_gen = BGeneration();
  snprintf(out->error, sizeof(out->error), "%.159s", j->error);
  pthread_mutex_unlock(&j->lock);
}
