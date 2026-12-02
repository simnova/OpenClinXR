// q72j_join.c — Native Ward encoded publication adapter (pure C, CPU-safe).
// Mirrors q72n_link.m gating for ALREADY-ENCODED pairs: no VT, no re-encode.
// Single pending slot (sealed live profile depth 1). Hot path: no malloc in
// callbacks (preallocated scratch), memcpy AU/hvcc immediately, atomic
// BSendPairGen only on stereo-complete with generation fence held.
#include "q72j_join.h"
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

static int g_publish = 0;
void q72j_set_publish(int on) { g_publish = on ? 1 : 0; }
int q72j_get_publish(void) { return g_publish; }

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

size_t q72j_wire_header(uint8_t out[Q72J_WIRE_HDR],
                        uint32_t pose_seq, uint32_t prev_encoded_seq,
                        int eye, int is_key, double sample_ms,
                        uint16_t coded_w, uint16_t coded_h,
                        uint32_t hvcc_len, uint32_t au_len,
                        uint32_t codec_epoch,
                        const float cam_to_world[16],
                        const float projection[16]) {
  if (!out) return 0;
  if (hvcc_len > Q72J_WIRE_HVCC_MAX || au_len > Q72J_WIRE_AU_MAX) return 0;
  if (eye != 0 && eye != 1) return 0;
  if (!is_key && hvcc_len != 0) return 0; // WIRE: delta omits hvcC
  memset(out, 0, Q72J_WIRE_HDR);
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
  return Q72J_WIRE_HDR;
}

typedef struct {
  int used, got[2], key[2], failed;
  size_t lengths[2], au_lens[2];
  uint32_t epochs[2], pose_seq;
  double sample_ms;
  uint64_t cap_gen;
  float lcw[16], lpr[16], rcw[16], rpr[16];
} pend_t;

struct q72j {
  pthread_mutex_t lock;
  uint32_t last_pose_seq, prev_sent[2];
  int need_rekey;
  uint32_t rekey_epoch, last_epoch;
  int fault; char error[160];
  pend_t pend;
  uint8_t *scratch[2];
  uint64_t admitted, dropped_busy, dropped_stale;
  uint64_t sent_pairs, held_pairs, dropped_send, dropped_rekey, faults, rekeys;
};

static void fault_locked(q72j_t *j, const char *msg) {
  j->need_rekey = 1;
  if (j->last_epoch + 1 > j->rekey_epoch) j->rekey_epoch = j->last_epoch + 1;
  if (j->rekey_epoch < 1) j->rekey_epoch = 1;
  j->faults++; j->rekeys++;
  snprintf(j->error, sizeof(j->error), "%.159s", msg ? msg : "fault");
}

int q72j_create(q72j_t **out) {
  if (out) *out = NULL;
  if (!out) return Q72J_ERR_ARGS;
  q72j_t *j = (q72j_t*)calloc(1, sizeof(*j));
  if (!j) return Q72J_ERR_ARGS;
  pthread_mutex_init(&j->lock, NULL);
  for (int e=0;e<2;e++) {
    j->scratch[e] = (uint8_t*)malloc(Q72J_REC_MAX);
    if (!j->scratch[e]) {
      for (int k=0;k<e;k++) free(j->scratch[k]);
      pthread_mutex_destroy(&j->lock); free(j);
      return Q72J_ERR_ARGS;
    }
  }
  j->need_rekey = 1; j->rekey_epoch = 1;
  *out = j;
  return Q72J_OK_ADMITTED;
}

void q72j_destroy(q72j_t *j) {
  if (!j) return;
  for (int e=0;e<2;e++) free(j->scratch[e]);
  pthread_mutex_destroy(&j->lock);
  memset(j,0,sizeof(*j)); free(j);
}

static int pose_ok(const q72j_pose_t *p) {
  if (!p || p->pose_seq == 0) return 0;
  if (p->sample_ms < 0 || !(p->sample_ms < 1e15)) return 0;
  const float *ms[] = {p->left_cw,p->left_proj,p->right_cw,p->right_proj};
  for (int m=0;m<4;m++) for (int i=0;i<16;i++) if (!isfinite(ms[m][i])) return 0;
  return 1;
}

int q72j_admit(q72j_t *j, const q72j_pose_t *pose) {
  if (!j || !pose || !pose_ok(pose)) return Q72J_ERR_ARGS;
  pthread_mutex_lock(&j->lock);
  if (j->fault) { pthread_mutex_unlock(&j->lock); return Q72J_ERR_ENCODER; }
  if (pose->pose_seq <= j->last_pose_seq) {
    j->dropped_stale++; pthread_mutex_unlock(&j->lock);
    return Q72J_DROP_STALE;
  }
  if (j->pend.used) { j->dropped_busy++; pthread_mutex_unlock(&j->lock); return Q72J_DROP_BUSY; }
  uint64_t cap = BGeneration();
  if (cap == Q72J_GEN_UNKNOWN) { pthread_mutex_unlock(&j->lock); return Q72J_ERR_TRANSPORT; }
  if (!j->need_rekey && BNeedsRekey() == 1) fault_locked(j, "transport requested rekey");
  memset(&j->pend, 0, sizeof(j->pend));
  j->pend.used = 1;
  j->pend.pose_seq = pose->pose_seq;
  j->pend.sample_ms = pose->sample_ms;
  j->pend.cap_gen = cap;
  memcpy(j->pend.lcw, pose->left_cw, sizeof(j->pend.lcw));
  memcpy(j->pend.lpr, pose->left_proj, sizeof(j->pend.lpr));
  memcpy(j->pend.rcw, pose->right_cw, sizeof(j->pend.rcw));
  memcpy(j->pend.rpr, pose->right_proj, sizeof(j->pend.rpr));
  j->admitted++;
  if (pose->pose_seq > j->last_pose_seq) j->last_pose_seq = pose->pose_seq;
  pthread_mutex_unlock(&j->lock);
  return Q72J_OK_ADMITTED;
}

int q72j_on_encoded(q72j_t *j, int eye, uint32_t pose_seq,
                    int is_key, uint32_t epoch,
                    const uint8_t *hvcc, size_t hvcc_len,
                    const uint8_t *au, size_t au_len, int status) {
  if (!j || (eye != 0 && eye != 1)) return Q72J_ERR_ARGS;
  pthread_mutex_lock(&j->lock);
  if (j->fault) { pthread_mutex_unlock(&j->lock); return Q72J_ERR_ENCODER; }
  pend_t *s = &j->pend;
  if (!s->used || s->pose_seq != pose_seq || s->got[eye]) {
    if (!s->failed) fault_locked(j, "unattributed or duplicate encoded completion");
    if (s->used) s->failed = 1;
    pthread_mutex_unlock(&j->lock);
    return Q72J_ERR_MISMATCH;
  }
  if (epoch > j->last_epoch) j->last_epoch = epoch;
  s->got[eye] = 1; s->key[eye] = is_key ? 1 : 0;
  s->epochs[eye] = epoch; s->au_lens[eye] = au_len;
  if (!s->failed) {
    int valid = status == 0 && au && au_len > 0 && au_len <= Q72J_WIRE_AU_MAX &&
      hvcc_len <= Q72J_WIRE_HVCC_MAX && (!hvcc_len || hvcc) &&
      (j->need_rekey ? is_key && epoch >= j->rekey_epoch : is_key || j->prev_sent[eye]);
    // WIRE delta rule is enforced inside q72j_wire_header (delta+hvcc => 0).
    uint32_t prev = is_key ? 0 : j->prev_sent[eye];
    uint8_t *rec = j->scratch[eye];
    size_t header = valid ? q72j_wire_header(rec, pose_seq, prev, eye, is_key,
      s->sample_ms, 1792, 1792, (uint32_t)hvcc_len, (uint32_t)au_len, epoch,
      eye ? s->rcw : s->lcw, eye ? s->rpr : s->lpr) : 0;
    if (header) {
      if (hvcc_len) memcpy(rec+header, hvcc, hvcc_len);
      memcpy(rec+header+hvcc_len, au, au_len);
      s->lengths[eye] = header + hvcc_len + au_len;
    } else {
      s->failed = 1; fault_locked(j, "encoded completion failed or invalid metadata");
    }
  }
  if (!s->got[0] || !s->got[1]) { pthread_mutex_unlock(&j->lock); return 0; }
  int asym_ok = 0;
  if (!s->failed && s->key[0] != s->key[1] && !j->need_rekey && s->epochs[0] == s->epochs[1]) {
    int k = s->key[0] ? 0 : 1, d = 1 - k;
    if (s->au_lens[k] <= Q72J_ASYM_KEY_MAX_AU && j->prev_sent[d] != 0) asym_ok = 1;
  }
  if (!s->failed && !asym_ok && (s->key[0] != s->key[1] || s->epochs[0] != s->epochs[1] ||
      (j->need_rekey && (!s->key[0] || !s->key[1] || s->epochs[0] < j->rekey_epoch || s->epochs[1] < j->rekey_epoch)))) {
    s->failed = 1; fault_locked(j, "stereo completion epoch or key mismatch");
  }
  if (s->failed) {
    j->dropped_rekey++;
    memset(s, 0, sizeof(*s));
    pthread_mutex_unlock(&j->lock);
    return Q72J_ERR_MISMATCH;
  }
  uint64_t cap = s->cap_gen;
  uint64_t cur = BGeneration();
  if (cap == Q72J_GEN_UNKNOWN || cur == Q72J_GEN_UNKNOWN || cap != cur) {
    j->dropped_send++;
    fault_locked(j, "stale capture generation");
    memset(s, 0, sizeof(*s));
    pthread_mutex_unlock(&j->lock);
    return Q72J_ERR_TRANSPORT;
  }
  if (!g_publish) {
    // Diagnostic hold: validated + wire-formed, never sent. Preserves the
    // current q72b/WebGL-control behavior until the coordinator flips the
    // explicit switch with a live session + retained AU path.
    j->held_pairs++;
    uint32_t sq = s->pose_seq;
    memset(s, 0, sizeof(*s));
    (void)sq;
    pthread_mutex_unlock(&j->lock);
    return Q72J_OK_HELD;
  }
  int llen = (int)s->lengths[0], rlen = (int)s->lengths[1];
  uint32_t sq = s->pose_seq, ep0 = s->epochs[0], ep1 = s->epochs[1];
  int k0 = s->key[0], k1 = s->key[1];
  pthread_mutex_unlock(&j->lock);
  int sent = BSendPairGen(cap, j->scratch[0], llen, j->scratch[1], rlen);
  pthread_mutex_lock(&j->lock);
  if (sent == 0) {
    j->sent_pairs++;
    j->prev_sent[0] = j->prev_sent[1] = sq;
    if (k0 && k1 && ep0 >= j->rekey_epoch && ep1 >= j->rekey_epoch) j->need_rekey = 0;
  } else {
    j->dropped_send++;
    fault_locked(j, "atomic transport pair failed");
  }
  memset(s, 0, sizeof(*s));
  pthread_mutex_unlock(&j->lock);
  return sent == 0 ? Q72J_OK_SENT : Q72J_ERR_TRANSPORT;
}

void q72j_begin_session(q72j_t *j) {
  if (!j) return;
  pthread_mutex_lock(&j->lock);
  if (!j->fault) {
    if (j->pend.used) {
      j->dropped_rekey++;
      snprintf(j->error, sizeof(j->error), "session transition deferred until the current pair retires");
      pthread_mutex_unlock(&j->lock); return;
    }
    j->need_rekey = 1;
    j->rekey_epoch = j->last_epoch + 1; if (j->rekey_epoch < 1) j->rekey_epoch = 1;
    j->rekeys++;
    j->last_pose_seq = 0; j->prev_sent[0] = j->prev_sent[1] = 0;
  }
  pthread_mutex_unlock(&j->lock);
}

void q72j_request_keyframe(q72j_t *j) {
  if (!j) return;
  pthread_mutex_lock(&j->lock);
  if (!j->fault) {
    j->need_rekey = 1;
    j->rekey_epoch = j->last_epoch + 1; if (j->rekey_epoch < 1) j->rekey_epoch = 1;
    j->rekeys++;
  }
  pthread_mutex_unlock(&j->lock);
}

void q72j_stats(q72j_t *j, q72j_stats_t *out) {
  if (!j || !out) return;
  pthread_mutex_lock(&j->lock);
  memset(out, 0, sizeof(*out));
  out->admitted = j->admitted; out->dropped_busy = j->dropped_busy;
  out->dropped_stale = j->dropped_stale; out->sent_pairs = j->sent_pairs;
  out->held_pairs = j->held_pairs; out->dropped_send = j->dropped_send;
  out->dropped_rekey = j->dropped_rekey; out->faults = j->faults; out->rekeys = j->rekeys;
  out->epoch_last = j->last_epoch; out->epoch_rekey = j->rekey_epoch;
  out->last_pose_seq = j->last_pose_seq;
  out->prev_sent[0] = j->prev_sent[0]; out->prev_sent[1] = j->prev_sent[1];
  out->need_rekey = j->need_rekey; out->fault = j->fault;
  out->transport_gen = BGeneration();
  snprintf(out->error, sizeof(out->error), "%.159s", j->error);
  pthread_mutex_unlock(&j->lock);
}
