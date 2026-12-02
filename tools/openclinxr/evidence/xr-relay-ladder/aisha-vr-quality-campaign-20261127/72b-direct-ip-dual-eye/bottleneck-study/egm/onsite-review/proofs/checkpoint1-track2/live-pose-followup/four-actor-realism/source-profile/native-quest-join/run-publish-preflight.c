// run-publish-preflight.c — CPU preflight for the q72j_wire staged SOURCE
// seam (guarded producer VT AU callbacks => q72j2 ordered publication).
// No GPU, no browser, no ADB, no services. Transport stubs in-process; the
// live join links the real Go libtransport.a. Exit 0 on all-pass; one JSON
// line (measured:false, synthetic:true). No silent mock beating the physical
// gate: the JSON names the exact live blocker.
#include <stdio.h>
#include <string.h>
#include <stdint.h>
#include <stdlib.h>

#include "q72j_wire.h"

// ---- Transport stubs (mock; live join links real libtransport.a). ----
static unsigned long long g_gen = 7;
static int g_need_rekey = 0;
static int g_send_calls = 0;
static unsigned long long g_last_gen = 0;
static int g_last_llen = 0, g_last_rlen = 0;
static uint32_t g_seq_hist[32];
static uint32_t g_prevL_hist[32], g_prevR_hist[32];
static int g_nhist = 0;
static uint32_t rd32p(const uint8_t *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
         ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
unsigned long long BGeneration(void) { return g_gen; }
int BNeedsRekey(void) { return g_need_rekey; }
int BSendPairGen(unsigned long long capGen, const unsigned char *ldata,
                 int llen, const unsigned char *rdata, int rlen) {
  g_send_calls++;
  g_last_gen = capGen;
  g_last_llen = llen;
  g_last_rlen = rlen;
  if (g_nhist < 32 && llen >= 176 && rlen >= 176) {
    g_seq_hist[g_nhist] = rd32p(ldata + 4);
    g_prevL_hist[g_nhist] = rd32p(ldata + 8);
    g_prevR_hist[g_nhist] = rd32p(rdata + 8);
    g_nhist++;
  }
  if (capGen == Q72J_WIRE_GEN_UNKNOWN || capGen != g_gen) return 2;
  if (llen <= 176 || rlen <= 176) return -1;
  return 0;
}

static void ident(float *m, float v) {
  for (int i = 0; i < 16; i++) m[i] = (i % 5 == 0) ? v : 0.0f;
}
static void mkpose(q72j2_pose_t *p, uint32_t seq, double ms) {
  memset(p, 0, sizeof(*p));
  p->pose_seq = seq;
  p->sample_ms = ms;
  ident(p->left_cw, 1.0f);
  ident(p->left_proj, 2.0f);
  ident(p->right_cw, 3.0f);
  ident(p->right_proj, 4.0f);
}
static int rekey_hook_calls = 0;
static void rekey_hook(void *ctx) {
  (void)ctx;
  rekey_hook_calls++;
}

int main(void) {
  int pass = 1;
  char fail[256] = "";
  int tn = 0;
#define CHECK(c, name) \
  do { \
    tn++; \
    if (!(c)) { pass = 0; snprintf(fail, sizeof(fail), "%s", name); } \
  } while (0)
  uint8_t auL[64], auR[64], hv[32];
  memset(auL, 0xAA, sizeof(auL));
  memset(auR, 0xBB, sizeof(auR));
  memset(hv, 0xCC, sizeof(hv));

  // P1: publish defaults OFF; narrow submit + stereo VT => held, never sent.
  {
    q72j_wire_t *w = NULL;
    CHECK(q72j_wire_create(&w) == 0 && w, "p1-create");
    CHECK(q72j_wire_get_publish() == 0, "p1-default-off");
    q72j2_pose_t p;
    mkpose(&p, 50, 500.0);
    CHECK(q72j_wire_submit_guarded(w, &p) == 0, "p1-submit");
    int b0 = g_send_calls;
    CHECK(q72j_wire_on_vt(w, 0, 50, 1, 1, hv, sizeof(hv), auL, sizeof(auL), 0) == 0, "p1-vt-L");
    CHECK(q72j_wire_on_vt(w, 1, 50, 1, 1, hv, sizeof(hv), auR, sizeof(auR), 0) == Q72J_WIRE_OK_HELD, "p1-held");
    CHECK(g_send_calls == b0, "p1-no-send-when-off");
    q72j_wire_stats_t s;
    q72j_wire_stats(w, &s);
    CHECK(s.j2.held_pairs == 1 && s.j2.pending_slots == 0, "p1-held-ordered");
    CHECK(s.side_used == 0, "p1-side-pruned");
    q72j_wire_destroy(w);
  }

  // P2: publish ON; two submits, N+1 VT complete first => no early send,
  // then N completes => two sends in strict admission order, exact prev.
  q72j_wire_set_publish(1);
  {
    q72j_wire_t *w = NULL;
    q72j_wire_create(&w);
    q72j2_pose_t n, np;
    mkpose(&n, 100, 1000.5);
    mkpose(&np, 101, 1001.5);
    CHECK(q72j_wire_submit_guarded(w, &n) == 0, "p2-admit-n");
    CHECK(q72j_wire_submit_guarded(w, &np) == 0, "p2-admit-n1");
    int base = g_send_calls, baseh = g_nhist;
    CHECK(q72j_wire_on_vt(w, 0, 101, 1, 3, hv, sizeof(hv), auR, sizeof(auR), 0) == 0, "p2-n1-L");
    CHECK(q72j_wire_on_vt(w, 1, 101, 1, 3, hv, sizeof(hv), auL, sizeof(auL), 0) == 0, "p2-n1-R");
    CHECK(g_send_calls == base, "p2-no-early-send");
    CHECK(q72j_wire_on_vt(w, 1, 100, 1, 3, hv, sizeof(hv), auR, sizeof(auR), 0) == 0, "p2-n-R-first");
    int rc = q72j_wire_on_vt(w, 0, 100, 1, 3, hv, sizeof(hv), auL, sizeof(auL), 0);
    CHECK(rc == Q72J_WIRE_OK_SENT, "p2-drain-sent");
    CHECK(g_send_calls == base + 2, "p2-two-sends");
    CHECK(g_seq_hist[baseh] == 100 && g_seq_hist[baseh + 1] == 101, "p2-strict-order");
    CHECK(g_prevL_hist[baseh] == 0 && g_prevL_hist[baseh + 1] == 0, "p2-key-prev-zero");
    q72j_wire_stats_t s;
    q72j_wire_stats(w, &s);
    CHECK(s.side_used == 0 && s.j2.sent_pairs == 2, "p2-depth2-preserved");
    CHECK(s.j2.prev_sent[0] == 101, "p2-prev-head");
    q72j_wire_destroy(w);
  }

  // P3: wide-NAPI split: submit_seq + attach_side + VT => sent.
  {
    q72j_wire_t *w = NULL;
    q72j_wire_create(&w);
    CHECK(q72j_wire_submit_seq(w, 200) == 0, "p3-reserve");
    q72j_wire_stats_t s0;
    q72j_wire_stats(w, &s0);
    CHECK(s0.j2.admitted == 0, "p3-no-admit-before-attach");
    q72j2_pose_t p;
    mkpose(&p, 200, 2000.0);
    CHECK(q72j_wire_attach_side(w, 200, &p) == 0, "p3-attach");
    int b = g_send_calls;
    CHECK(q72j_wire_on_vt(w, 0, 200, 1, 5, hv, sizeof(hv), auL, sizeof(auL), 0) == 0, "p3-vt-L");
    CHECK(q72j_wire_on_vt(w, 1, 200, 1, 5, hv, sizeof(hv), auR, sizeof(auR), 0) == 0, "p3-vt-R");
    CHECK(g_send_calls == b + 1, "p3-split-sent");
    q72j_wire_destroy(w);
  }

  // P4: VT without staged metadata => fail-closed missing, q72j2 untouched.
  {
    q72j_wire_t *w = NULL;
    q72j_wire_create(&w);
    q72j_wire_stats_t s0;
    q72j_wire_stats(w, &s0);
    int b = g_send_calls;
    CHECK(q72j_wire_on_vt(w, 0, 300, 1, 5, hv, sizeof(hv), auL, sizeof(auL), 0) == Q72J_WIRE_ERR_MISMATCH, "p4-missing-refused");
    CHECK(g_send_calls == b, "p4-no-send-on-missing");
    q72j_wire_stats_t s;
    q72j_wire_stats(w, &s);
    CHECK(s.missing_meta_drops == 1, "p4-missing-counted");
    CHECK(s.j2.admitted == 0 && s.j2.faults == 0, "p4-adapter-untouched");
    // VT before attach (half reservation): also fail-closed, no poison.
    CHECK(q72j_wire_submit_seq(w, 301) == 0, "p4-reserve-half");
    CHECK(q72j_wire_on_vt(w, 1, 301, 1, 5, hv, sizeof(hv), auR, sizeof(auR), 0) == Q72J_WIRE_ERR_MISMATCH, "p4-half-refused");
    q72j_wire_stats_t s2;
    q72j_wire_stats(w, &s2);
    CHECK(s2.missing_meta_drops == 2 && s2.j2.admitted == 0, "p4-half-no-admit");
    q72j_wire_destroy(w);
  }

  // P5: pacing bound: fill depth2, third submit BUSY, pacing counted, no queue.
  {
    q72j_wire_t *w = NULL;
    q72j_wire_create(&w);
    q72j2_pose_t a, b, c;
    mkpose(&a, 400, 4000.0);
    mkpose(&b, 401, 4001.0);
    mkpose(&c, 402, 4002.0);
    CHECK(q72j_wire_submit_guarded(w, &a) == 0, "p5-a");
    CHECK(q72j_wire_submit_guarded(w, &b) == 0, "p5-b");
    CHECK(q72j_wire_submit_guarded(w, &c) == Q72J_WIRE_DROP_BUSY, "p5-third-busy");
    q72j_wire_stats_t s;
    q72j_wire_stats(w, &s);
    CHECK(s.pacing_busy >= 1, "p5-pacing-counted");
    CHECK(s.j2.admitted == 2 && s.j2.dropped_busy == 1, "p5-depth2-bound");
    q72j_wire_destroy(w);
  }

  // P6: cancel bare reservation never strands head; reset clears cleanly.
  {
    q72j_wire_t *w = NULL;
    q72j_wire_create(&w);
    q72j2_pose_t a, b;
    mkpose(&a, 500, 5000.0);
    mkpose(&b, 501, 5001.0);
    CHECK(q72j_wire_submit_guarded(w, &a) == 0, "p6-a");
    CHECK(q72j_wire_submit_guarded(w, &b) == 0, "p6-b");
    CHECK(q72j_wire_cancel(w, 501) == 0, "p6-cancel-tail");
    int bc = g_send_calls;
    CHECK(q72j_wire_on_vt(w, 0, 500, 1, 6, hv, sizeof(hv), auL, sizeof(auL), 0) == 0, "p6-head-L");
    CHECK(q72j_wire_on_vt(w, 1, 500, 1, 6, hv, sizeof(hv), auR, sizeof(auR), 0) == 0, "p6-head-R");
    CHECK(g_send_calls == bc + 1, "p6-head-sent-after-cancel");
    q72j_wire_reset(w);
    q72j_wire_stats_t s;
    q72j_wire_stats(w, &s);
    CHECK(s.side_used == 0 && s.j2.pending_slots == 0 && s.j2.need_rekey == 1, "p6-reset-clean");
    CHECK(s.resets == 1, "p6-reset-counted");
    q72j_wire_destroy(w);
  }

  // P7: rekey hook fires (coordinator forwards to q72e_request_keyframe);
  // stop returns to diagnostic hold. Generation fence stays fail-closed.
  {
    q72j_wire_t *w = NULL;
    q72j_wire_create(&w);
    q72j_wire_set_rekey_hook(w, rekey_hook, NULL);
    int h0 = rekey_hook_calls;
    q72j_wire_request_keyframe(w);
    CHECK(rekey_hook_calls == h0 + 1, "p7-hook-fires");
    q72j_wire_stats_t s;
    q72j_wire_stats(w, &s);
    CHECK(s.j2.need_rekey == 1, "p7-adapter-idr-gate");
    q72j2_pose_t p;
    mkpose(&p, 600, 6000.0);
    CHECK(q72j_wire_submit_guarded(w, &p) == 0, "p7-admit");
    g_gen = 8; // turnover between submit fence and VT completion
    int rc = q72j_wire_on_vt(w, 0, 600, 1, 9, hv, sizeof(hv), auL, sizeof(auL), 0);
    CHECK(rc == 0, "p7-half-held");
    rc = q72j_wire_on_vt(w, 1, 600, 1, 9, hv, sizeof(hv), auR, sizeof(auR), 0);
    CHECK(rc == Q72J_WIRE_ERR_TRANSPORT, "p7-gen-fenced");
    g_gen = 7;
    q72j_wire_stop(w);
    CHECK(q72j_wire_get_publish() == 0, "p7-stop-hold");
    q72j_wire_destroy(w);
  }

  q72j_wire_set_publish(0); // leave switch OFF (diagnostic default)
  printf("{\"scope\":\"native-quest-join\",\"stage\":\"q72j-wire-preflight\","
         "\"valid\":%s,\"measured\":false,\"synthetic\":true,"
         "\"kind\":\"cpu-mock-no-gpu-no-service\",\"depth\":2,\"tests\":%d,"
         "\"sendCalls\":%d,\"switchDefault\":\"OFF-held\","
         "\"claims\":{\"extraEncode\":false,\"depthAdded\":false,"
         "\"orderingInvented\":false,\"poseInvented\":false},"
         "\"liveBlocker\":\"coordinator must retain AU+hvcc+pose at VT "
         "completion, link real Go libtransport.a + q72e_dualvt + guard "
         "producer, run Go session + Quest viewer\","
         "\"reason\":%s}\n",
         pass ? "true" : "false", tn, g_send_calls,
         pass ? "null" : "\"fail\"");
  if (!pass) fprintf(stderr, "FAIL: %s\n", fail);
  return pass ? 0 : 2;
#undef CHECK
}
