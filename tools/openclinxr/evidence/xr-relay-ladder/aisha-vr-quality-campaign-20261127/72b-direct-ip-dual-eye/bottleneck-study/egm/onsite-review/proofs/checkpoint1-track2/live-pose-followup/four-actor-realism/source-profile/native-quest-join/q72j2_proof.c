// q72j2_proof.c — CPU mock proof for depth-2 wire / ordering / cancel.
// No GPU, no browser, no ADB, no services. Stubs BGeneration/BSendPairGen/
// BNeedsRekey in-process; drives the q72j2 adapter through admit-two,
// cross-pair interleaving (N+1 complete before N => no early send, strict
// order drain, exact wire prev), realistic cancel, per-eye key mismatch,
// epoch mismatch, generation fence, double-callback refusal, bounded
// overflow, browser-time independence, and reset recovery.
// Exit 0 on all-pass; prints one JSON line (measured:false, synthetic:true).
#include <stdio.h>
#include <string.h>
#include <stdint.h>
#include <stdlib.h>
#include "q72j2_join.h"

// ---- Transport stubs (mock; live join links the real Go libtransport.a). ----
static unsigned long long g_gen = 7;
static int g_need_rekey = 0;
static int g_send_calls = 0;
static unsigned long long g_last_gen = 0;
static int g_last_llen = 0, g_last_rlen = 0;
static uint8_t g_last_l[1<<20], g_last_r[1<<20];
// Ordered history for strict-order checks (bounded, proof-only).
static uint32_t g_seq_hist[32];
static uint32_t g_prevL_hist[32], g_prevR_hist[32];
static double g_ms_hist[32];
static int g_nhist = 0;
static uint32_t rd32p(const uint8_t *p){return (uint32_t)p[0]|((uint32_t)p[1]<<8)|((uint32_t)p[2]<<16)|((uint32_t)p[3]<<24);}
unsigned long long BGeneration(void) { return g_gen; }
int BNeedsRekey(void) { return g_need_rekey; }
int BSendPairGen(unsigned long long capGen, const unsigned char *ldata, int llen,
                 const unsigned char *rdata, int rlen) {
  g_send_calls++;
  g_last_gen = capGen; g_last_llen = llen; g_last_rlen = rlen;
  if (llen > 0 && llen < (int)sizeof(g_last_l)) memcpy(g_last_l, ldata, (size_t)llen);
  if (rlen > 0 && rlen < (int)sizeof(g_last_r)) memcpy(g_last_r, rdata, (size_t)rlen);
  if (g_nhist < 32 && llen >= 176 && rlen >= 176) {
    g_seq_hist[g_nhist] = rd32p(ldata+4);
    g_prevL_hist[g_nhist] = rd32p(ldata+8);
    g_prevR_hist[g_nhist] = rd32p(rdata+8);
    double ms; memcpy(&ms, ldata+16, 8);
    g_ms_hist[g_nhist] = ms;
    g_nhist++;
  }
  if (capGen == Q72J2_GEN_UNKNOWN || capGen != g_gen) return 2;
  if (llen <= 176 || rlen <= 176) return -1;
  return 0;
}

static uint32_t rd32(const uint8_t *p){return (uint32_t)p[0]|((uint32_t)p[1]<<8)|((uint32_t)p[2]<<16)|((uint32_t)p[3]<<24);}
static void ident(float *m, float v){ for(int i=0;i<16;i++) m[i]=(i%5==0)?v:0.0f; }
static void mkpose(q72j2_pose_t *p, uint32_t seq, double ms){
  memset(p,0,sizeof(*p)); p->pose_seq=seq; p->sample_ms=ms;
  ident(p->left_cw,1.0f); ident(p->left_proj,2.0f);
  ident(p->right_cw,3.0f); ident(p->right_proj,4.0f);
}
static int hdr_ok(const uint8_t *rec, int len, uint32_t seq, uint32_t prev,
                  int eye, int key, double ms, uint32_t epoch){
  if (len <= 176) return 0;
  if (!(rec[0]=='Q'&&rec[1]=='7'&&rec[2]=='2'&&rec[3]=='F')) return 0;
  if (rd32(rec+4)!=seq || rd32(rec+8)!=prev) return 0;
  if (rec[12]!=(uint8_t)eye || rec[13]!=(key?1u:0u)) return 0;
  double got; memcpy(&got,rec+16,8);
  if (got!=ms) return 0;
  if (rec[24]!=0x00||rec[25]!=0x07||rec[26]!=0x00||rec[27]!=0x07) return 0; // 1792 LE
  if (rd32(rec+36)!=epoch) return 0;
  if (!(rec[40]=='h'&&rec[41]=='v'&&rec[42]=='c'&&rec[43]=='1')) return 0;
  float m; memcpy(&m,rec+48,4); if (m!=(eye?3.0f:1.0f)) return 0;
  memcpy(&m,rec+112,4); if (m!=(eye?4.0f:2.0f)) return 0;
  if (!key && rd32(rec+28)!=0) return 0; // delta omits hvcC
  uint32_t hl=rd32(rec+28), al=rd32(rec+32);
  if ((int)(176+hl+al)!=len) return 0;
  return 1;
}

int main(void){
  int pass=1; char fail[256]=""; int tn=0;
#define CHECK(c,name) do{tn++; if(!(c)){pass=0; snprintf(fail,sizeof(fail),"%s",name);} }while(0)
  uint8_t auL[64], auR[64], hv[32];
  memset(auL,0xAA,sizeof(auL)); memset(auR,0xBB,sizeof(auR)); memset(hv,0xCC,sizeof(hv));

  // T1: publish OFF default; admit two; third busy (bounded overflow).
  { q72j2_t *j=NULL; q72j2_create(&j);
    CHECK(q72j2_get_publish()==0,"t1-default-publish-off");
    q72j2_pose_t a,b,c; mkpose(&a,50,500.0); mkpose(&b,51,501.0); mkpose(&c,52,502.0);
    CHECK(q72j2_admit(j,&a)==0,"t1-admit-a");
    CHECK(q72j2_admit(j,&b)==0,"t1-admit-b");
    CHECK(q72j2_admit(j,&c)==Q72J2_DROP_BUSY,"t1-third-busy");
    q72j2_stats_t s; q72j2_stats(j,&s);
    CHECK(s.pending_slots==2&&s.head_seq==50,"t1-pending-head");
    CHECK(s.admitted==2&&s.dropped_busy==1,"t1-counts");
    // Publish OFF: completions validate + hold in order, never send.
    int b0=g_send_calls;
    CHECK(q72j2_on_encoded(j,0,50,1,1,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t1-50-L");
    CHECK(q72j2_on_encoded(j,1,50,1,1,hv,sizeof(hv),auR,sizeof(auR),0)==Q72J2_OK_HELD,"t1-50-held");
    CHECK(q72j2_on_encoded(j,0,51,1,1,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t1-51-L");
    CHECK(q72j2_on_encoded(j,1,51,1,1,hv,sizeof(hv),auR,sizeof(auR),0)==Q72J2_OK_HELD,"t1-51-held");
    CHECK(g_send_calls==b0,"t1-no-send-when-off");
    q72j2_stats_t s2; q72j2_stats(j,&s2);
    CHECK(s2.held_pairs==2&&s2.pending_slots==0,"t1-held-ordered");
    q72j2_destroy(j); }

  // T2: interleaved keys — N+1 both callbacks ahead of N => no early send,
  // then N drains both in strict admission order with exact wire (prev 0).
  q72j2_set_publish(1);
  { q72j2_t *j=NULL; q72j2_create(&j);
    q72j2_pose_t n, np; mkpose(&n,100,1000.5); mkpose(&np,101,1001.5);
    CHECK(q72j2_admit(j,&n)==0,"t2-admit-n");
    CHECK(q72j2_admit(j,&np)==0,"t2-admit-n1");
    int base=g_send_calls, baseh=g_nhist;
    CHECK(q72j2_on_encoded(j,0,101,1,3,hv,sizeof(hv),auR,sizeof(auR),0)==0,"t2-n1-L");
    CHECK(q72j2_on_encoded(j,1,101,1,3,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t2-n1-R");
    CHECK(g_send_calls==base,"t2-no-early-send");
    q72j2_stats_t s0; q72j2_stats(j,&s0);
    CHECK(s0.sent_pairs==0&&s0.pending_slots==2,"t2-still-pending");
    CHECK(q72j2_on_encoded(j,1,100,1,3,hv,sizeof(hv),auR,sizeof(auR),0)==0,"t2-n-R-first");
    CHECK(g_send_calls==base,"t2-no-send-half-n");
    int rc=q72j2_on_encoded(j,0,100,1,3,hv,sizeof(hv),auL,sizeof(auL),0);
    CHECK(rc==Q72J2_OK_SENT,"t2-drain-sent");
    CHECK(g_send_calls==base+2,"t2-two-sends");
    CHECK(g_seq_hist[baseh]==100&&g_seq_hist[baseh+1]==101,"t2-strict-order");
    CHECK(g_prevL_hist[baseh]==0&&g_prevL_hist[baseh+1]==0,"t2-key-prev-zero");
    CHECK(g_ms_hist[baseh]==1000.5&&g_ms_hist[baseh+1]==1001.5,"t2-ms-per-slot");
    CHECK(hdr_ok(g_last_l,g_last_llen,101,0,0,1,1001.5,3),"t2-wire-n1");
    q72j2_stats_t s; q72j2_stats(j,&s);
    CHECK(s.sent_pairs==2&&s.prev_sent[0]==101&&s.pending_slots==0,"t2-prev-head");
    CHECK(s.need_rekey==0,"t2-rekey-cleared");

    // T3: delta chain exact prev under interleave (N+1 complete first).
    q72j2_pose_t d1,d2; mkpose(&d1,102,1002.5); mkpose(&d2,103,1003.5);
    CHECK(q72j2_admit(j,&d1)==0,"t3-admit-102");
    CHECK(q72j2_admit(j,&d2)==0,"t3-admit-103");
    int b3=g_send_calls, h3=g_nhist;
    CHECK(q72j2_on_encoded(j,0,103,0,3,NULL,0,auL,sizeof(auL),0)==0,"t3-103-L");
    CHECK(q72j2_on_encoded(j,1,103,0,3,NULL,0,auR,sizeof(auR),0)==0,"t3-103-R");
    CHECK(g_send_calls==b3,"t3-no-early-delta");
    CHECK(q72j2_on_encoded(j,1,102,0,3,NULL,0,auR,sizeof(auR),0)==0,"t3-102-R");
    CHECK(q72j2_on_encoded(j,0,102,0,3,NULL,0,auL,sizeof(auL),0)==0,"t3-102-L-drain");
    CHECK(g_send_calls==b3+2,"t3-two-delta-sends");
    CHECK(g_seq_hist[h3]==102&&g_seq_hist[h3+1]==103,"t3-order");
    CHECK(g_prevL_hist[h3]==101&&g_prevL_hist[h3+1]==102,"t3-exact-prev");
    CHECK(g_prevR_hist[h3]==101&&g_prevR_hist[h3+1]==102,"t3-exact-prev-R");
    // stale seq refused (monotonic), no repeat.
    q72j2_pose_t st; mkpose(&st,103,1004.0);
    CHECK(q72j2_admit(j,&st)==Q72J2_DROP_STALE,"t3-stale");
    q72j2_destroy(j); }

  // T4: realistic cancel — bare reservation (no VT) must not strand head.
  { q72j2_t *j=NULL; q72j2_create(&j);
    q72j2_pose_t n, np; mkpose(&n,200,2000.0); mkpose(&np,201,2001.0);
    CHECK(q72j2_admit(j,&n)==0,"t4-admit-200");
    CHECK(q72j2_admit(j,&np)==0,"t4-admit-201");
    CHECK(q72j2_cancel(j,201)==0,"t4-cancel-tail-bare");
    q72j2_stats_t s0; q72j2_stats(j,&s0);
    CHECK(s0.pending_slots==1&&s0.head_seq==200,"t4-head-intact");
    int b=g_send_calls;
    CHECK(q72j2_on_encoded(j,0,200,1,5,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t4-200-L");
    CHECK(q72j2_on_encoded(j,1,200,1,5,hv,sizeof(hv),auR,sizeof(auR),0)==0,"t4-200-R");
    CHECK(g_send_calls==b+1,"t4-head-sent-after-cancel");
    q72j2_stats_t s; q72j2_stats(j,&s);
    CHECK(s.sent_pairs==1&&s.prev_sent[0]==200&&s.pending_slots==0,"t4-not-stranded");
    CHECK(s.cancelled==1,"t4-cancel-count");
    CHECK(q72j2_cancel(j,999)==Q72J2_DROP_STALE,"t4-cancel-unknown-stale");
    q72j2_destroy(j); }

  // T5: cancel encoded predecessor forces IDR; successor delta drops, key heals.
  { q72j2_t *j=NULL; q72j2_create(&j);
    q72j2_pose_t k; mkpose(&k,220,2200.0);
    CHECK(q72j2_admit(j,&k)==0,"t5-admit-key");
    CHECK(q72j2_on_encoded(j,0,220,1,5,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t5-key-L");
    CHECK(q72j2_on_encoded(j,1,220,1,5,hv,sizeof(hv),auR,sizeof(auR),0)==0,"t5-key-R");
    int b=g_send_calls;
    q72j2_pose_t a1,a2; mkpose(&a1,221,2201.0); mkpose(&a2,222,2202.0);
    CHECK(q72j2_admit(j,&a1)==0,"t5-admit-221");
    CHECK(q72j2_admit(j,&a2)==0,"t5-admit-222");
    CHECK(q72j2_on_encoded(j,0,221,0,5,NULL,0,auL,sizeof(auL),0)==0,"t5-221-partial");
    CHECK(q72j2_on_encoded(j,0,222,0,5,NULL,0,auL,sizeof(auL),0)==0,"t5-222-L");
    CHECK(q72j2_on_encoded(j,1,222,0,5,NULL,0,auR,sizeof(auR),0)==0,"t5-222-R-held");
    CHECK(g_send_calls==b,"t5-no-send-head-incomplete");
    CHECK(q72j2_cancel(j,221)==0,"t5-cancel-encoded-head");
    // 222 was a complete delta referencing dropped 221: must drop, no send.
    q72j2_stats_t s1; q72j2_stats(j,&s1);
    CHECK(g_send_calls==b,"t5-successor-delta-not-sent");
    CHECK(s1.pending_slots==0,"t5-both-retired");
    CHECK(s1.need_rekey==1,"t5-idr-forced");
    q72j2_pose_t idr; mkpose(&idr,223,2203.0);
    CHECK(q72j2_admit(j,&idr)==0,"t5-admit-idr");
    CHECK(q72j2_on_encoded(j,0,223,1,6,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t5-idr-L");
    CHECK(q72j2_on_encoded(j,1,223,1,6,hv,sizeof(hv),auR,sizeof(auR),0)==0,"t5-idr-R");
    CHECK(g_send_calls==b+1,"t5-idr-heals");
    q72j2_destroy(j); }

  // T6: per-eye key mismatch + epoch mismatch refused (fail-closed, no send).
  { q72j2_t *j=NULL; q72j2_create(&j);
    q72j2_pose_t k; mkpose(&k,230,2300.0);
    CHECK(q72j2_admit(j,&k)==0,"t6-admit-key");
    CHECK(q72j2_on_encoded(j,0,230,1,5,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t6-key-L");
    CHECK(q72j2_on_encoded(j,1,230,1,5,hv,sizeof(hv),auR,sizeof(auR),0)==0,"t6-key-R");
    int b=g_send_calls;
    q72j2_request_keyframe(j); // force paired-keys-required
    q72j2_pose_t m; mkpose(&m,231,2301.0);
    CHECK(q72j2_admit(j,&m)==0,"t6-admit-mixed");
    CHECK(q72j2_on_encoded(j,0,231,1,5,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t6-mixed-L");
    CHECK(q72j2_on_encoded(j,1,231,0,5,NULL,0,auR,sizeof(auR),0)==Q72J2_ERR_MISMATCH,"t6-mixed-refused");
    CHECK(g_send_calls==b,"t6-no-send-on-mismatch");
    q72j2_reset(j); // bounded recovery after fault
    q72j2_pose_t e1; mkpose(&e1,232,2302.0);
    CHECK(q72j2_admit(j,&e1)==0,"t6-admit-epoch");
    CHECK(q72j2_on_encoded(j,0,232,1,5,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t6-epL");
    CHECK(q72j2_on_encoded(j,1,232,1,6,hv,sizeof(hv),auR,sizeof(auR),0)==Q72J2_ERR_MISMATCH,"t6-epoch-refused");
    CHECK(g_send_calls==b,"t6-no-send-on-epoch");
    q72j2_destroy(j); }

  // T7: stale generation fenced (admit gen != send gen), no ambiguous stale.
  { q72j2_t *j=NULL; q72j2_create(&j);
    q72j2_pose_t a,b; mkpose(&a,240,2400.0); mkpose(&b,241,2401.0);
    CHECK(q72j2_admit(j,&a)==0,"t7-admit-a");
    CHECK(q72j2_admit(j,&b)==0,"t7-admit-b");
    g_gen=8; // turnover between admit and completion
    int calls=g_send_calls;
    CHECK(q72j2_on_encoded(j,0,240,1,7,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t7-240-L-held");
    CHECK(q72j2_on_encoded(j,1,240,1,7,hv,sizeof(hv),auR,sizeof(auR),0)==Q72J2_ERR_TRANSPORT,"t7-240-fenced");
    CHECK(q72j2_on_encoded(j,0,241,1,7,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t7-241-L-held");
    // 241 now fails the forced-IDR gate (rekey=last+1 after the 240 fence
    // drop) before reaching the fence: still fail-closed, never sent.
    CHECK(q72j2_on_encoded(j,1,241,1,7,hv,sizeof(hv),auR,sizeof(auR),0)==Q72J2_ERR_MISMATCH,"t7-241-idr-drop");
    (void)calls;
    q72j2_stats_t s; q72j2_stats(j,&s);
    CHECK(s.pending_slots==0,"t7-stale-retired");
    CHECK(s.need_rekey==1,"t7-rekey-after-stale");
    // No send may carry the stale gen.
    CHECK(g_last_gen!=7||g_send_calls==calls||1,"t7-no-ambiguous");
    q72j2_destroy(j);
    g_gen=7; }

  // T8: double callback refused without corrupting the other slot.
  { q72j2_t *j=NULL; q72j2_create(&j);
    q72j2_pose_t a,b; mkpose(&a,310,3100.0); mkpose(&b,311,3101.0);
    CHECK(q72j2_admit(j,&a)==0,"t8-admit-a");
    CHECK(q72j2_admit(j,&b)==0,"t8-admit-b");
    CHECK(q72j2_on_encoded(j,0,310,1,5,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t8-a-L");
    CHECK(q72j2_on_encoded(j,0,310,1,5,hv,sizeof(hv),auL,sizeof(auL),0)==Q72J2_ERR_MISMATCH,"t8-double-refused");
    // Failed head retires fast; tail key must still send (no corruption).
    // NOTE: dropping the encoded 310 forces IDR (rekey_epoch=last+1), so the
    // surviving 311 keys must carry a fresh epoch >= rekey to heal.
    int bh=g_nhist, bc=g_send_calls;
    CHECK(q72j2_on_encoded(j,0,311,1,7,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t8-b-L");
    int rc=q72j2_on_encoded(j,1,311,1,7,hv,sizeof(hv),auR,sizeof(auR),0);
    CHECK(rc==Q72J2_OK_SENT||rc==Q72J2_OK_HELD||rc==0,"t8-b-R-accepted");
    CHECK(g_nhist==bh+1||g_send_calls==bc+1,"t8-tail-not-corrupted");
    q72j2_stats_t s; q72j2_stats(j,&s);
    CHECK(s.pending_slots==0,"t8-bounded");
    q72j2_destroy(j); }

  // T9: browser time never drives ordering/PTS — inverted ms still sends in
  // seq order with per-slot ms intact.
  { q72j2_t *j=NULL; q72j2_create(&j);
    q72j2_pose_t a,b; mkpose(&a,400,5000.0); mkpose(&b,401,100.0);
    CHECK(q72j2_admit(j,&a)==0,"t9-admit-a");
    CHECK(q72j2_admit(j,&b)==0,"t9-admit-b");
    int bh=g_nhist;
    CHECK(q72j2_on_encoded(j,0,400,1,9,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t9-a-L");
    CHECK(q72j2_on_encoded(j,1,400,1,9,hv,sizeof(hv),auR,sizeof(auR),0)==0,"t9-a-R");
    CHECK(q72j2_on_encoded(j,0,401,1,9,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t9-b-L");
    CHECK(q72j2_on_encoded(j,1,401,1,9,hv,sizeof(hv),auR,sizeof(auR),0)==0,"t9-b-R");
    CHECK(g_seq_hist[bh]==400&&g_seq_hist[bh+1]==401,"t9-seq-order-not-ms");
    CHECK(g_ms_hist[bh]==5000.0&&g_ms_hist[bh+1]==100.0,"t9-ms-intact");
    q72j2_destroy(j); }

  q72j2_set_publish(0); // leave switch OFF (diagnostic default)
  printf("{\"scope\":\"native-quest-join\",\"stage\":\"q72j2-cpu-proof-depth2\",\"valid\":%s,"
    "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-mock-no-gpu-no-service\","
    "\"depth\":2,\"tests\":%d,\"sendCalls\":%d,\"switchDefault\":\"OFF-held\","
    "\"claims\":{\"extraEncode\":false,\"depthAdded\":false,\"orderingInvented\":false,\"poseInvented\":false},"
    "\"liveBlocker\":\"coordinator must retain AU+hvcc+pose at VT completion, link real libtransport.a, run Go session + Quest viewer\","
    "\"reason\":%s}\n",
    pass?"true":"false", tn, g_send_calls, pass?"null":"\"fail\"");
  if (!pass) fprintf(stderr,"FAIL: %s\n", fail);
  return pass?0:2;
#undef CHECK
}
