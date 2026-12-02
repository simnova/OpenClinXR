// q72wp_trial.c — Ward publication overlay PURE-MOCK concurrency rail.
// SCOPE: native-quest-join only. Coordinator physical trial staging; worker
// never touches hardware/service/GPU/browser/ADB/network.
//
// What this is: exercises the ALREADY-VERIFIED q72j_wire staged SOURCE seam
// (guarded producer VT AU callbacks => q72j2 depth-2 ordered publication)
// under pthreads, with SYNTHETIC fixture poses only. Every pose here is a
// standard synthetic matrix set driven by sampled phase; the transport is an
// explicitly local in-process fixture stub. NOTHING here is headset-live and
// nothing here may ever be labeled live. The JSON line says synthetic:true,
// fixture:true, measured:false.
//
// Guard rule mirrored from the coordinator join (mock form): exact full32
// seq match (pose_seq != 0, monotonic admit) BEFORE VT, and success send
// only after authentic AU (status==0, au_len>0, WIRE delta rule). Missing
// side metadata => fail-closed ERR_MISMATCH, q72j2 untouched, never sent.
// Depth is strictly 2: third admit while two pending => DROP_BUSY, no queue.
// Publish switch defaults OFF (diagnostic hold); this rail flips it ON only
// for the publish waves and returns it to OFF at exit (inert default).
//
// Live link (coordinator release only, NOT run here): retain AU+hvcc+pose at
// real VT completion, link the real Go libtransport.a (BSendPairGen/
// BGeneration/BNeedsRekey/BReadPose) built via
//   go build -buildmode=c-archive -o $JOB_TMP/liblane72b.a ./bridge
// from the sealed transport dir (GOPROXY=off, no downloads), plus q72e_wire.c
// for the wire ABI, q72e_dualvt.m sessions (+q72e_request_keyframe for the
// rekey hook) and the guarded q72gp producer (crop/pacing preserved). See
// q72wp_coordinator_link.m and run-ward-publication.sh link-probe.
#include <math.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "q72j_wire.h"

// ---- Local fixture transport stubs (MOCK; live join links liblane72b.a). --
static pthread_mutex_t g_mu = PTHREAD_MUTEX_INITIALIZER;
static unsigned long long g_gen = 7;
static int g_need_rekey = 0;
static int g_send_calls = 0;
static unsigned long long g_last_gen = 0;
static uint32_t g_seq_hist[64];
static uint32_t g_prevL_hist[64], g_prevR_hist[64];
static int g_nhist = 0;

static uint32_t rd32p(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
         ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
unsigned long long BGeneration(void) { return g_gen; }
int BNeedsRekey(void) { return g_need_rekey; }
int BSendPairGen(unsigned long long capGen, const unsigned char *ldata,
                 int llen, const unsigned char *rdata, int rlen) {
  pthread_mutex_lock(&g_mu);
  g_send_calls++;
  g_last_gen = capGen;
  if (g_nhist < 64 && ldata && rdata && llen >= 176 && rlen >= 176) {
    g_seq_hist[g_nhist] = rd32p(ldata + 4);
    g_prevL_hist[g_nhist] = rd32p(ldata + 8);
    g_prevR_hist[g_nhist] = rd32p(rdata + 8);
    g_nhist++;
  }
  unsigned long long want = g_gen;
  pthread_mutex_unlock(&g_mu);
  if (capGen == Q72J_WIRE_GEN_UNKNOWN || capGen != want) return 2;
  if (llen <= 176 || rlen <= 176) return -1;
  return 0;
}

// ---- Synthetic FIXTURE pose (never headset-live). Sampled phase drives a
// small translation so concurrent waves are distinguishable but trivially
// reproducible. Matrices are column-major identity + tx.
static void mkfixture(q72j2_pose_t *p, uint32_t seq, double phase) {
  memset(p, 0, sizeof(*p));
  p->pose_seq = seq;
  p->sample_ms = phase * 1000.0 / 90.0; // sampled phase, wire-only
  float tx = (float)sin(phase);
  for (int i = 0; i < 16; i++) {
    p->left_cw[i] = (i % 5 == 0) ? 1.0f : 0.0f;
    p->left_proj[i] = (i % 5 == 0) ? 2.0f : 0.0f;
    p->right_cw[i] = (i % 5 == 0) ? 1.0f : 0.0f;
    p->right_proj[i] = (i % 5 == 0) ? 3.0f : 0.0f;
  }
  p->left_cw[12] = tx;
  p->right_cw[12] = -tx;
}

static uint8_t g_auL[128], g_auR[128], g_hv[48];
static void init_bufs(void) {
  memset(g_auL, 0xA5, sizeof(g_auL));
  memset(g_auR, 0x5A, sizeof(g_auR));
  memset(g_hv, 0xCC, sizeof(g_hv));
}

typedef struct {
  q72j_wire_t *w;
  int eye;
  uint32_t seq;
  int is_key;
  uint32_t epoch;
  int status;
  int rc;
} vt_job_t;

static void *vt_thread(void *a) {
  vt_job_t *j = (vt_job_t *)a;
  const uint8_t *au = (j->eye == 0) ? g_auL : g_auR;
  j->rc = q72j_wire_on_vt(j->w, j->eye, j->seq, j->is_key, j->epoch,
                          g_hv, sizeof(g_hv), au, 128, j->status);
  return NULL;
}

typedef struct {
  q72j_wire_t *w;
  q72j2_pose_t pose;
  int rc;
} sub_job_t;

static void *sub_thread(void *a) {
  sub_job_t *j = (sub_job_t *)a;
  j->rc = q72j_wire_submit_guarded(j->w, &j->pose);
  return NULL;
}

static int rekey_hooks = 0;
static void rekey_hook(void *ctx) {
  (void)ctx;
  rekey_hooks++;
}

int main(void) {
  init_bufs();
  int pass = 1, tn = 0;
  char fail[256] = "";
#define CHECK(c, name) \
  do { \
    tn++; \
    if (!(c)) { pass = 0; snprintf(fail, sizeof(fail), "%s", name); } \
  } while (0)

  // W1: inert default — publish OFF, narrow submit + stereo VT => held.
  {
    q72j_wire_t *w = NULL;
    CHECK(q72j_wire_create(&w) == 0 && w, "w1-create");
    CHECK(q72j_wire_get_publish() == 0, "w1-default-off");
    q72j2_pose_t p;
    mkfixture(&p, 50, 0.5);
    CHECK(q72j_wire_submit_guarded(w, &p) == 0, "w1-submit");
    int b0;
    pthread_mutex_lock(&g_mu);
    b0 = g_send_calls;
    pthread_mutex_unlock(&g_mu);
    CHECK(q72j_wire_on_vt(w, 0, 50, 1, 1, g_hv, sizeof(g_hv), g_auL,
                          sizeof(g_auL), 0) == 0, "w1-vt-L");
    CHECK(q72j_wire_on_vt(w, 1, 50, 1, 1, g_hv, sizeof(g_hv), g_auR,
                          sizeof(g_auR), 0) == Q72J_WIRE_OK_HELD, "w1-held");
    pthread_mutex_lock(&g_mu);
    int b1 = g_send_calls;
    pthread_mutex_unlock(&g_mu);
    CHECK(b1 == b0, "w1-no-send-when-off");
    q72j_wire_stats_t s;
    q72j_wire_stats(w, &s);
    CHECK(s.j2.held_pairs == 1 && s.j2.pending_slots == 0, "w1-held-ordered");
    CHECK(s.side_used == 0, "w1-side-pruned");
    q72j_wire_destroy(w);
  }

  q72j_wire_set_publish(1); // opt-in for the publish waves only

  // W2: strict depth2 — two admits, third BUSY, no hidden queue.
  {
    q72j_wire_t *w = NULL;
    q72j_wire_create(&w);
    q72j2_pose_t a, b, c;
    mkfixture(&a, 400, 4.0);
    mkfixture(&b, 401, 4.1);
    mkfixture(&c, 402, 4.2);
    CHECK(q72j_wire_submit_guarded(w, &a) == 0, "w2-a");
    CHECK(q72j_wire_submit_guarded(w, &b) == 0, "w2-b");
    CHECK(q72j_wire_submit_guarded(w, &c) == Q72J_WIRE_DROP_BUSY, "w2-third-busy");
    q72j_wire_stats_t s;
    q72j_wire_stats(w, &s);
    CHECK(s.j2.admitted == 2 && s.j2.dropped_busy == 1, "w2-depth2-bound");
    CHECK(s.pacing_busy >= 1, "w2-pacing-counted");
    q72j_wire_reset(w);
    q72j_wire_destroy(w);
  }

  // W3: CONCURRENT VT rail — admits sequential (order pinned), then 4 VT
  // completions race on threads; drain must still emit strict admission
  // order with exact prev (key first pair => prev zero).
  {
    q72j_wire_t *w = NULL;
    q72j_wire_create(&w);
    q72j2_pose_t n, np;
    mkfixture(&n, 200, 2.0);
    mkfixture(&np, 201, 2.1);
    CHECK(q72j_wire_submit_guarded(w, &n) == 0, "w3-admit-200");
    CHECK(q72j_wire_submit_guarded(w, &np) == 0, "w3-admit-201");
    int base, baseh;
    pthread_mutex_lock(&g_mu);
    base = g_send_calls;
    baseh = g_nhist;
    pthread_mutex_unlock(&g_mu);
    vt_job_t jobs[4] = {
      {w, 0, 200, 1, 3, 0, -99}, {w, 1, 200, 1, 3, 0, -99},
      {w, 0, 201, 1, 3, 0, -99}, {w, 1, 201, 1, 3, 0, -99},
    };
    pthread_t th[4];
    for (int i = 0; i < 4; i++) pthread_create(&th[i], NULL, vt_thread, &jobs[i]);
    for (int i = 0; i < 4; i++) pthread_join(th[i], NULL);
    int nsent, nhist;
    pthread_mutex_lock(&g_mu);
    nsent = g_send_calls - base;
    nhist = g_nhist - baseh;
    uint32_t s0 = (nhist > 0) ? g_seq_hist[baseh] : 0;
    uint32_t s1 = (nhist > 1) ? g_seq_hist[baseh + 1] : 0;
    uint32_t pl0 = (nhist > 0) ? g_prevL_hist[baseh] : 9;
    uint32_t pl1 = (nhist > 1) ? g_prevL_hist[baseh + 1] : 9;
    pthread_mutex_unlock(&g_mu);
    CHECK(nhist == 2 && nsent == 2, "w3-two-sends");
    CHECK(s0 == 200 && s1 == 201, "w3-strict-order");
    CHECK(pl0 == 0 && pl1 == 0, "w3-key-prev-zero");
    q72j_wire_stats_t s;
    q72j_wire_stats(w, &s);
    CHECK(s.side_used == 0 && s.j2.sent_pairs == 2, "w3-depth2-preserved");
    CHECK(s.j2.prev_sent[0] == 201, "w3-prev-head");
    q72j_wire_destroy(w);
  }

  // W4: CONCURRENT SUBMIT rail — two submitters race distinct seqs; both
  // must admit exactly once (no dup, no loss), then concurrent VT drains.
  {
    q72j_wire_t *w = NULL;
    q72j_wire_create(&w);
    int base;
    pthread_mutex_lock(&g_mu);
    base = g_send_calls;
    pthread_mutex_unlock(&g_mu);
    sub_job_t sa, sb;
    sa.w = w;
    sb.w = w;
    mkfixture(&sa.pose, 300, 3.0);
    mkfixture(&sb.pose, 301, 3.1);
    pthread_t t0, t1;
    pthread_create(&t0, NULL, sub_thread, &sa);
    pthread_create(&t1, NULL, sub_thread, &sb);
    pthread_join(t0, NULL);
    pthread_join(t1, NULL);
    CHECK(sa.rc == 0 && sb.rc == 0, "w4-both-admitted");
    vt_job_t v[4] = {
      {w, 0, 300, 1, 4, 0, -99}, {w, 1, 300, 1, 4, 0, -99},
      {w, 0, 301, 1, 4, 0, -99}, {w, 1, 301, 1, 4, 0, -99},
    };
    pthread_t th[4];
    for (int i = 0; i < 4; i++) pthread_create(&th[i], NULL, vt_thread, &v[i]);
    for (int i = 0; i < 4; i++) pthread_join(th[i], NULL);
    int nsent;
    pthread_mutex_lock(&g_mu);
    nsent = g_send_calls - base;
    pthread_mutex_unlock(&g_mu);
    CHECK(nsent == 2, "w4-two-sends");
    q72j_wire_stats_t s;
    q72j_wire_stats(w, &s);
    CHECK(s.side_used == 0 && s.j2.sent_pairs == 2, "w4-clean");
    q72j_wire_destroy(w);
  }

  // W5: fail-closed + recovery — VT without side metadata never touches the
  // adapter; generation turnover fences the send; cancel/reset stay bounded.
  {
    q72j_wire_t *w = NULL;
    q72j_wire_create(&w);
    int b;
    pthread_mutex_lock(&g_mu);
    b = g_send_calls;
    pthread_mutex_unlock(&g_mu);
    CHECK(q72j_wire_on_vt(w, 0, 500, 1, 5, g_hv, sizeof(g_hv), g_auL,
                          sizeof(g_auL), 0) == Q72J_WIRE_ERR_MISMATCH,
          "w5-missing-refused");
    pthread_mutex_lock(&g_mu);
    int b1 = g_send_calls;
    pthread_mutex_unlock(&g_mu);
    CHECK(b1 == b, "w5-no-send-on-missing");
    q72j_wire_stats_t s0;
    q72j_wire_stats(w, &s0);
    CHECK(s0.missing_meta_drops == 1 && s0.j2.admitted == 0 &&
              s0.j2.faults == 0,
          "w5-adapter-untouched");
    q72j2_pose_t p;
    mkfixture(&p, 600, 6.0);
    CHECK(q72j_wire_submit_guarded(w, &p) == 0, "w5-admit");
    g_gen = 8; // turnover between submit fence and VT completion
    CHECK(q72j_wire_on_vt(w, 0, 600, 1, 9, g_hv, sizeof(g_hv), g_auL,
                          sizeof(g_auL), 0) == 0, "w5-half-held");
    int rc = q72j_wire_on_vt(w, 1, 600, 1, 9, g_hv, sizeof(g_hv), g_auR,
                             sizeof(g_auR), 0);
    CHECK(rc == Q72J_WIRE_ERR_TRANSPORT, "w5-gen-fenced");
    g_gen = 7;
    q72j_wire_set_rekey_hook(w, rekey_hook, NULL);
    int h0 = rekey_hooks;
    q72j_wire_request_keyframe(w);
    CHECK(rekey_hooks == h0 + 1, "w5-hook-fires");
    q72j_wire_reset(w);
    q72j_wire_stats_t s;
    q72j_wire_stats(w, &s);
    CHECK(s.side_used == 0 && s.j2.pending_slots == 0 &&
              s.j2.need_rekey == 1,
          "w5-reset-clean");
    q72j_wire_destroy(w);
  }

  q72j_wire_set_publish(0); // back to inert diagnostic-hold default
  int total_sends;
  pthread_mutex_lock(&g_mu);
  total_sends = g_send_calls;
  pthread_mutex_unlock(&g_mu);
  printf("{\"scope\":\"native-quest-join\",\"stage\":\"q72wp-mock-concurrency\","
         "\"valid\":%s,\"measured\":false,\"synthetic\":true,\"fixture\":true,"
         "\"live\":false,\"kind\":\"cpu-mock-pthreads-no-gpu-no-service\","
         "\"depth\":2,\"tests\":%d,\"sendCalls\":%d,"
         "\"switchDefault\":\"OFF-held\","
         "\"claims\":{\"extraEncode\":false,\"depthAdded\":false,"
         "\"orderingInvented\":false,\"poseInvented\":false},"
         "\"liveBlocker\":\"coordinator must retain AU+hvcc+pose at VT "
         "completion, link real Go libtransport.a + q72e_dualvt + guard "
         "producer, run Go session + Quest viewer\","
         "\"reason\":%s}\n",
         pass ? "true" : "false", tn, total_sends,
         pass ? "null" : "\"fail\"");
  if (!pass) fprintf(stderr, "FAIL: %s\n", fail);
  return pass ? 0 : 2;
#undef CHECK
}
