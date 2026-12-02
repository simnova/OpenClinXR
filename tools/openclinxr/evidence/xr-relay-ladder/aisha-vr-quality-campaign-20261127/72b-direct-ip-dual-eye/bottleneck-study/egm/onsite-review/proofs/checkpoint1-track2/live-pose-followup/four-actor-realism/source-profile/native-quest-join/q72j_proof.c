// q72j_proof.c — CPU mock proof for wire / ownership / ordering.
// No GPU, no browser, no ADB, no services. Stubs BGeneration/BSendPairGen/
// BNeedsRekey in-process; drives the adapter through fresh-key, delta,
// stale, mismatch, generation-fence, busy, and wire-layout checks.
// Exit 0 on all-pass; prints one JSON line (measured:false, synthetic:true).
#include <stdio.h>
#include <string.h>
#include <stdint.h>
#include <stdlib.h>
#include "q72j_join.h"

// ---- Transport stubs (mock; live join links the real Go libtransport.a). ----
static unsigned long long g_gen = 7;
static int g_need_rekey = 0;
static int g_send_calls = 0;
static unsigned long long g_last_gen = 0;
static int g_last_llen = 0, g_last_rlen = 0;
static uint8_t g_last_l[1<<20], g_last_r[1<<20];
unsigned long long BGeneration(void) { return g_gen; }
int BNeedsRekey(void) { return g_need_rekey; }
int BSendPairGen(unsigned long long capGen, const unsigned char *ldata, int llen,
                 const unsigned char *rdata, int rlen) {
  g_send_calls++;
  g_last_gen = capGen; g_last_llen = llen; g_last_rlen = rlen;
  if (llen > 0 && llen < (int)sizeof(g_last_l)) memcpy(g_last_l, ldata, (size_t)llen);
  if (rlen > 0 && rlen < (int)sizeof(g_last_r)) memcpy(g_last_r, rdata, (size_t)rlen);
  if (capGen == Q72J_GEN_UNKNOWN || capGen != g_gen) return 2;
  if (llen <= 176 || rlen <= 176) return -1;
  return 0;
}

static uint32_t rd32(const uint8_t *p){return (uint32_t)p[0]|((uint32_t)p[1]<<8)|((uint32_t)p[2]<<16)|((uint32_t)p[3]<<24);}
static void ident(float *m, float v){ for(int i=0;i<16;i++) m[i]=(i%5==0)?v:0.0f; }
static void mkpose(q72j_pose_t *p, uint32_t seq, double ms){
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

  // T1: publish OFF (default) => held, never sent.
  { q72j_t *j=NULL; q72j_create(&j);
    CHECK(q72j_get_publish()==0,"default-publish-off");
    q72j_pose_t p; mkpose(&p,1,11.5);
    CHECK(q72j_admit(j,&p)==0,"t1-admit");
    CHECK(q72j_on_encoded(j,1,1,1,1,hv,sizeof(hv),auR,sizeof(auR),0)==0,"t1-R");
    int rc=q72j_on_encoded(j,0,1,1,1,hv,sizeof(hv),auL,sizeof(auL),0);
    CHECK(rc==Q72J_OK_HELD,"t1-held");
    CHECK(g_send_calls==0,"t1-no-send");
    q72j_stats_t s; q72j_stats(j,&s);
    CHECK(s.held_pairs==1&&s.sent_pairs==0,"t1-held-count");
    q72j_destroy(j); }

  // T2: publish ON => one atomic BSendPairGen with exact wire.
  q72j_set_publish(1);
  { q72j_t *j=NULL; q72j_create(&j);
    q72j_pose_t p; mkpose(&p,10,21.25);
    CHECK(q72j_admit(j,&p)==0,"t2-admit");
    CHECK(q72j_on_encoded(j,0,10,1,1,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t2-L-first");
    int rc=q72j_on_encoded(j,1,10,1,1,hv,sizeof(hv),auR,sizeof(auR),0);
    CHECK(rc==Q72J_OK_SENT,"t2-sent");
    CHECK(g_send_calls==1&&g_last_gen==7,"t2-atomic-gen");
    CHECK(hdr_ok(g_last_l,g_last_llen,10,0,0,1,21.25,1),"t2-wireL");
    CHECK(hdr_ok(g_last_r,g_last_rlen,10,0,1,1,21.25,1),"t2-wireR");
    q72j_stats_t s; q72j_stats(j,&s);
    CHECK(s.sent_pairs==1&&s.prev_sent[0]==10&&s.prev_sent[1]==10,"t2-prev");
    CHECK(s.need_rekey==0,"t2-rekey-cleared");
    // T3: delta with prev chain (same epoch) sends.
    q72j_pose_t p2; mkpose(&p2,11,22.5);
    CHECK(q72j_admit(j,&p2)==0,"t3-admit");
    CHECK(q72j_on_encoded(j,1,11,0,1,NULL,0,auR,sizeof(auR),0)==0,"t3-R-first");
    CHECK(q72j_on_encoded(j,0,11,0,1,NULL,0,auL,sizeof(auL),0)==0,"t3-L");
    CHECK(hdr_ok(g_last_l,g_last_llen,11,10,0,0,22.5,1),"t3-wireL-prev");
    CHECK(hdr_ok(g_last_r,g_last_rlen,11,10,1,0,22.5,1),"t3-wireR-prev");
    // T4: stale seq refused (monotonic), no repeat.
    q72j_pose_t ps; mkpose(&ps,11,23.0);
    CHECK(q72j_admit(j,&ps)==Q72J_DROP_STALE,"t4-stale");
    // T5: mixed key/delta refused while rekey pending (fail-closed, no send).
    int calls=g_send_calls;
    q72j_request_keyframe(j); // force need_rekey: fresh/bounce requires paired keys
    q72j_pose_t p5; mkpose(&p5,12,24.0);
    CHECK(q72j_admit(j,&p5)==0,"t5-admit");
    CHECK(q72j_on_encoded(j,0,12,1,1,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t5-L-key");
    CHECK(q72j_on_encoded(j,1,12,0,1,NULL,0,auR,sizeof(auR),0)==Q72J_ERR_MISMATCH,"t5-mixed-refused");
    CHECK(g_send_calls==calls,"t5-no-send-on-mismatch");
    q72j_destroy(j); }

  // T6: stale generation fenced (admit gen != send gen => transport err).
  { q72j_t *j=NULL; q72j_create(&j);
    q72j_pose_t p; mkpose(&p,20,31.0);
    CHECK(q72j_admit(j,&p)==0,"t6-admit");
    g_gen=8; // turnover between admit and completion
    int calls=g_send_calls;
    CHECK(q72j_on_encoded(j,0,20,1,2,hv,sizeof(hv),auL,sizeof(auL),0)==0,"t6-L");
    CHECK(q72j_on_encoded(j,1,20,1,2,hv,sizeof(hv),auR,sizeof(auR),0)==Q72J_ERR_TRANSPORT,"t6-fenced");
    CHECK(g_send_calls==calls,"t6-no-wire-on-stale-gen");
    q72j_destroy(j); g_gen=7; }

  // T7: busy (depth 1) — second admit while slot held drops.
  { q72j_t *j=NULL; q72j_create(&j);
    q72j_set_publish(0);
    q72j_pose_t a,b; mkpose(&a,30,41.0); mkpose(&b,31,42.0);
    CHECK(q72j_admit(j,&a)==0,"t7-admit-a");
    CHECK(q72j_admit(j,&b)==Q72J_DROP_BUSY,"t7-busy");
    q72j_destroy(j); }
  q72j_set_publish(0); // leave switch OFF (diagnostic default)

  printf("{\"scope\":\"native-quest-join\",\"stage\":\"q72j-cpu-proof\",\"valid\":%s,"
    "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-mock-no-gpu-no-service\","
    "\"tests\":%d,\"sendCalls\":%d,\"switchDefault\":\"OFF-held\","
    "\"claims\":{\"extraEncode\":false,\"depthAdded\":false,\"orderingInvented\":false,\"poseInvented\":false},"
    "\"liveBlocker\":\"coordinator must retain AU+hvcc+pose at q72b_on_vt, link real libtransport.a, run Go session + Quest viewer\","
    "\"reason\":%s}\n",
    pass?"true":"false", tn, g_send_calls, pass?"null":"\"fail\"");
  if (!pass) fprintf(stderr,"FAIL: %s\n", fail);
  return pass?0:2;
#undef CHECK
}
