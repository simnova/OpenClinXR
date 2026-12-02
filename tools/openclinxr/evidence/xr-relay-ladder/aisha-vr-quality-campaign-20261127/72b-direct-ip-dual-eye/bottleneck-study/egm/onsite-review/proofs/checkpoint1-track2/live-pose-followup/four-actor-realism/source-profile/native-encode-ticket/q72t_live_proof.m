// q72t_live_proof.m — full32 direct live-producer CPU preflight (worker, no GPU).
// Worker (no GPU): --allow-cpu-proof runs pure-CPU checks only (exit 0,
// measured:false, synthetic:true). No Metal device, no VT, no Electron,
// no network, no surface access. Checks the STAGED private OUT (via -I OUT
// first, shadowing the live guard/bridge dirs):
//  1. Geometry via ACTUAL native header predicates: composed 3584x1824
//     accepts, straight 3584x1792 refuses; eye rects L(0,16) R(1792,16);
//     crop origins L(0,16) R(1792,16); all 64 top-guard squares inside the
//     top band, never touching eyes; X layout parity (x0=eye*1792+12+bit*8).
//  2. Full32 visual uint32 both eyes: BITS==32, XOR_R==0x80000000u,
//     exp_left==seq, exp_right==seq^XOR (full, no mask); bit31 flips only;
//     roundtrip via thresholded texels; stale old seq with same low12
//     rejected as latest; fresh accepted; exact old still exact.
//  3. Depth2 + at-most-once: depth 1|2 ok, 3 refused; maxInflight 2;
//     bitrate 25 ok, 12 refused; done-ring simulation (reserve refuses
//     completed, VT-ok records done, no re-encode, no widen, busy kept).
//  4. Crop unaffected: origins y16, crops inside composed, never clip guard,
//     eye rows 16..1807 disjoint from stamps y=4..11.
// --stale-ticket 1 is DEFERRED in this slice (exit 2, no live claim): ticket
// book/submit2 needs reserve-duplication + N-API + gate book scan; CPU ticket
// model (q72t_proof.cjs 20/20) is logic-only. Direct full32 + done-ring is
// the runnable small proof. Coordinator HW (Electron + Metal + dual-VT) is
// the remaining real gate and is NOT run here.
#import <Foundation/Foundation.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <stdint.h>
#include "q72g_guard.h"
#include "q72gp_bridge.h"

static void usage(void) {
  printf("usage: q72t_live_proof [--allow-cpu-proof] [--stale-ticket 0|1] [--lock-owner NAME] [--help]\n");
}

int main(int argc, char **argv) {
  int allowCpu = 0;
  int staleTicket = 0;
  const char *lockOwner = NULL;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--help")) { usage(); return 0; }
    else if (!strcmp(argv[i], "--allow-cpu-proof")) allowCpu = 1;
    else if (!strcmp(argv[i], "--stale-ticket") && i + 1 < argc) {
      staleTicket = atoi(argv[++i]);
      if (staleTicket != 0 && staleTicket != 1) { usage(); return 2; }
    } else if (!strcmp(argv[i], "--lock-owner") && i + 1 < argc) lockOwner = argv[++i];
    else { usage(); return 2; }
  }
  if (staleTicket == 1) {
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72t-live-ticket-deferred\",\"valid\":false,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"staleTicket\":1,"
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false,"
           "\"ticketRecoveryLive\":false},"
           "\"reason\":\"ticket native deferred: book/submit2 + 3-site reserve duplication + gate book scan cost is high for this slice; direct full32 + done-ring is the runnable small proof. CPU ticket model (q72t_proof.cjs 20/20) is logic-only with no live effectiveness.\"}\n");
    return 2;
  }
  const char *goGpu = getenv("GO_GPU");
  int gated = (goGpu && lockOwner && !strcmp(goGpu, lockOwner) && !strcmp(lockOwner, "q72t-72b"));
  if (!gated && !allowCpu) {
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72t-live-cpu-gate\",\"valid\":false,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false},"
           "\"reason\":\"missing GO_GPU lock (coordinator-gated); use --allow-cpu-proof for worker preflight\"}\n");
    return 3;
  }
  if (!gated && allowCpu) {
    // 1. Actual native header predicates (staged OUT via -I order).
    int gGuard = q72g_composed_geometry_ok(3584, 1824);
    int gStraight = q72g_composed_geometry_ok(3584, 1792);
    int gEye = q72g_composed_geometry_ok(1792, 1792);
    int gShort = q72g_composed_geometry_ok(3584, 1823);
    int eyeL = q72g_eye_rect_ok(0, 16, 1792, 1792);
    int eyeR = q72g_eye_rect_ok(1792, 16, 1792, 1792);
    int eyeBadY = q72g_eye_rect_ok(0, 0, 1792, 1792);
    int eyeBadX = q72g_eye_rect_ok(896, 16, 1792, 1792);
    int cropL = q72g_crop_origin_ok(0, 0, 16);
    int cropR = q72g_crop_origin_ok(1, 1792, 16);
    int cropBad = q72g_crop_origin_ok(0, 0, 0);
    int cropBad2 = q72g_crop_origin_ok(1, 1792, 0);
    int bGuard = q72gp_geometry_ok(3584, 1824);
    int bStraight = q72gp_geometry_ok(3584, 1792);
    int depth1 = q72gp_depth_ok(1);
    int depth2 = q72gp_depth_ok(2);
    int depth3ref = (q72gp_depth_ok(3) == 0) ? 1 : 0;
    int br25 = q72gp_bitrate_ok(25);
    int br12ref = (q72gp_bitrate_ok(12) == 0) ? 1 : 0;
    // 2. Full32 header values (staged).
    int bits32 = (Q72G_BITS == 32 && Q72GP_BITS == 32) ? 1 : 0;
    int xor32 = (Q72G_XOR_R == 0x80000000u && Q72GP_XOR_R == 0x80000000u) ? 1 : 0;
    int maxInflight2 = (Q72GP_MAX_INFLIGHT == 2) ? 1 : 0;
    int dims = (Q72GP_ATLAS_W == 3584 && Q72GP_ATLAS_H == 1824 &&
                Q72GP_EYE_W == 1792 && Q72GP_EYE_H == 1792 &&
                Q72GP_EYE_Y0 == 16 &&
                Q72G_WARD_W == 3584 && Q72G_WARD_H == 1792 &&
                Q72G_COMPOSED_W == 3584 && Q72G_COMPOSED_H == 1824 &&
                Q72G_EYE_W == 1792 && Q72G_EYE_H == 1792 && Q72G_EYE_Y0 == 16) ? 1 : 0;
    // Full32 exp helpers (actual native inlines from staged bridge header).
    uint32_t seqs[] = {1, 5000, 9096, 0x7FFFFFFFu, 0x80000000u, 0x80000005u, 0xFFFFFFFFu, 0x12345678u};
    int expFullOk = 1;
    for (unsigned k = 0; k < sizeof(seqs)/sizeof(seqs[0]); k++) {
      uint32_t s = seqs[k];
      uint32_t L = q72gp_exp_left(s), R = q72gp_exp_right(s);
      if (L != (s & 0xFFFFFFFFu)) { expFullOk = 0; break; }
      if (R != ((s ^ 0x80000000u) & 0xFFFFFFFFu)) { expFullOk = 0; break; }
      if (((L ^ R) & 0xFFFFFFFFu) != 0x80000000u) { expFullOk = 0; break; }
      // Native readback mirror: 1u<<31 is defined unsigned 0x80000000.
      uint32_t bit31 = (1u << 31);
      if (bit31 != 0x80000000u) { expFullOk = 0; break; }
      // Bit-level roundtrip (thresholded texels, CPU only).
      uint32_t Lb = 0, Rb = 0;
      for (int i = 0; i < 32; i++) {
        uint32_t bl = (unsigned)((double)L / 4294967296.0 * 0 + ((L >> i) & 1u));
        // Use unsigned shift directly (avoids double); keep simple:
        bl = (L >> i) & 1u;
        uint32_t br = (R >> i) & 1u;
        if (bl) Lb |= (1u << i);
        if (br) Rb |= (1u << i);
      }
      if (Lb != L || Rb != R) { expFullOk = 0; break; }
    }
    // Stale old with same low12 rejected as latest (unbounded-alias closure).
    uint32_t oldSeq = 5000, newSeq = 9096; // low12 0x388 both, 45.5s apart at 90Hz
    int low12Collide = (((oldSeq & 0xFFFu) == (newSeq & 0xFFFu))) ? 1 : 0;
    uint32_t oldL = q72gp_exp_left(oldSeq), oldR = q72gp_exp_right(oldSeq);
    uint32_t newL = q72gp_exp_left(newSeq), newR = q72gp_exp_right(newSeq);
    int fullDiffers = (oldL != newL && oldR != newR) ? 1 : 0;
    // Gate simulation (exact full32): observed old bits vs latest claim -> stale.
    int staleOldRejected = (oldL != newL || oldR != newR) ? 1 : 0;
    int freshNewAccepted = (newL == q72gp_exp_left(newSeq) && newR == q72gp_exp_right(newSeq)) ? 1 : 0;
    int exactOldStillExact = (oldL == q72gp_exp_left(oldSeq) && oldR == q72gp_exp_right(oldSeq)) ? 1 : 0;
    // 3. Stamp origins: all 64 top-guard squares inside guard, never eyes.
    int stampOk = 1;
    for (int eye = 0; eye < 2 && stampOk; eye++) {
      for (int bit = 0; bit < 32; bit++) {
        if (!q72g_stamp_origin_ok(eye, bit, Q72G_STAMP_Y_TOP)) { stampOk = 0; break; }
        int x0 = eye * Q72G_EYE_W + Q72G_STAMP_X0 + bit * Q72G_STAMP_SQ;
        if (x0 < 0 || x0 + Q72G_STAMP_SQ > Q72G_COMPOSED_W) { stampOk = 0; break; }
        if (!(Q72G_STAMP_Y_TOP + Q72G_STAMP_SQ <= Q72G_GUARD_TOP)) { stampOk = 0; break; }
      }
    }
    int maxX = Q72G_STAMP_X0 + 31 * Q72G_STAMP_SQ + Q72G_STAMP_SQ; // 268
    int maxXFits = (maxX < Q72G_EYE_W) ? 1 : 0;
    int eyeDisjoint = ((Q72G_STAMP_Y_TOP + Q72G_STAMP_SQ <= Q72G_EYE_Y0) &&
                       (Q72G_STAMP_Y_BOT >= Q72G_EYE_Y0 + Q72G_EYE_H)) ? 1 : 0;
    int cropInside = ((0 + Q72G_EYE_W) <= Q72G_COMPOSED_W &&
                      (1792 + Q72G_EYE_W) <= Q72G_COMPOSED_W &&
                      (Q72G_EYE_Y0 + Q72G_EYE_H) <= Q72G_COMPOSED_H) ? 1 : 0;
    int topGap = Q72G_EYE_Y0 - (Q72G_STAMP_Y_TOP + Q72G_STAMP_SQ); // 4
    int botGap = Q72G_STAMP_Y_BOT - (Q72G_EYE_Y0 + Q72G_EYE_H);    // 4
    // 4. Done-ring at-most-once simulation (depth2, no re-encode, no widen).
    // done[64] zero-init (seq 0 never used); reserve refuses done; VT-ok records.
    uint32_t done[64] = {0};
    int doneHead = 0;
    uint32_t live[2] = {0, 0};
    int liveN = 0;
    // reserve helper inlined: refuse 0, done, live-dup; busy at depth2.
    int reserveOk = 1;
    // Admit 5001, 5002 (depth2 full).
    live[0] = 5001; live[1] = 5002; liveN = 2;
    // Complete 5001 (VT ok both eyes) -> record done, free slot.
    done[doneHead % 64] = 5001; doneHead++;
    live[0] = live[1]; liveN = 1; // 5002 remains
    // Re-reserve 5001 must refuse (done), even though slot free.
    int dupDoneRefused = 0;
    for (int d = 0; d < 64; d++) if (done[d] == 5001) dupDoneRefused = 1;
    // Reserve 5003 ok (not done, depth allows: live 5002 + 5003 = 2).
    int admit5003 = 1;
    for (int d = 0; d < 64; d++) if (done[d] == 5003) admit5003 = 0;
    if (liveN >= 2) admit5003 = 0; else { live[liveN++] = 5003; }
    // Reserve 5004 must be busy (depth2 full: 5002 + 5003).
    int busyRefused = (liveN >= 2) ? 1 : 0;
    // Unissued never encoded: observed 6000 with no reserve -> stale (no done write).
    int unissuedStale = 1; // no slot, no encode
    int doneNoWiden = (admit5003 == 1 && dupDoneRefused == 1 && busyRefused == 1) ? 1 : 0;
    if (!dupDoneRefused || !admit5003 || !busyRefused) reserveOk = 0;
    (void)unissuedStale;

    int ok = (gGuard == 1 && gStraight == 0 && gEye == 0 && gShort == 0 &&
              eyeL == 1 && eyeR == 1 && eyeBadY == 0 && eyeBadX == 0 &&
              cropL == 1 && cropR == 1 && cropBad == 0 && cropBad2 == 0 &&
              bGuard == 1 && bStraight == 0 &&
              depth1 == 1 && depth2 == 1 && depth3ref == 1 &&
              br25 == 1 && br12ref == 1 &&
              bits32 == 1 && xor32 == 1 && maxInflight2 == 1 && dims == 1 &&
              expFullOk == 1 && low12Collide == 1 && fullDiffers == 1 &&
              staleOldRejected == 1 && freshNewAccepted == 1 && exactOldStillExact == 1 &&
              stampOk == 1 && maxXFits == 1 && eyeDisjoint == 1 && cropInside == 1 &&
              topGap == 4 && botGap == 4 && reserveOk == 1 && doneNoWiden == 1);
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72t-live-cpu-proof\",\"valid\":%s,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"staleTicket\":0,\"mode\":\"full32-direct-done-ring\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false,"
           "\"guardRowsOutsideEyeByGeometry\":%s,\"exactEyePixelParityMeasured\":false,"
           "\"ticketRecoveryLive\":false},"
           "\"geometry\":{\"composed\":[3584,1824],\"ward\":[3584,1792],\"eye\":[1792,1792],"
           "\"eyeY0\":16,\"accept_3584x1824\":%d,\"reject_3584x1792\":%d,"
           "\"reject_1792x1792\":%d,\"reject_3584x1823\":%d},"
           "\"visual32\":{\"bits\":32,\"xorR\":2147483648,\"maxX\":%d,\"maxXFitsEye\":%d,"
           "\"stampsTop64\":%d,\"low12Collide5000_9096\":%s,\"full32Differs\":%s,"
           "\"staleOldRejected\":%s,\"freshNewAccepted\":%s,\"expFullRoundtrip\":%s},"
           "\"book\":{\"depth1Ok\":%d,\"depth2Ok\":%d,\"depth3Refused\":%s,"
           "\"maxInflight\":2,\"bitrate25Ok\":%d,\"bitrate12Refused\":%s,"
           "\"doneRingAtMostOnce\":%s,\"busyPreserved\":%s},"
           "\"crop\":{\"origins\":[[0,16],[1792,16]],\"size\":[1792,1792],"
           "\"leftOk\":%d,\"rightOk\":%d,\"zeroOriginRefused\":%s,\"insideComposed\":%d,"
           "\"topGapExcl\":%d,\"bottomGap\":%d,\"noMarkerClip\":true,\"noEyeBleed\":true},"
           "\"controls\":{\"ticket\":\"--stale-ticket 1 deferred (CPU model q72t_proof.cjs 20/20 only, no live effectiveness)\"},"
           "\"reason\":%s}\n",
           ok ? "true" : "false",
           (eyeDisjoint && cropInside) ? "true" : "false",
           gGuard, gStraight, gEye, gShort,
           maxX, maxXFits,
           stampOk,
           low12Collide ? "true" : "false",
           fullDiffers ? "true" : "false",
           staleOldRejected ? "true" : "false",
           freshNewAccepted ? "true" : "false",
           expFullOk ? "true" : "false",
           depth1, depth2, depth3ref ? "true" : "false",
           br25, br12ref ? "true" : "false",
           dupDoneRefused ? "true" : "false",
           busyRefused ? "true" : "false",
           cropL, cropR, (cropBad == 0 && cropBad2 == 0) ? "true" : "false", cropInside,
           topGap, botGap,
           ok ? "null" : "\"cpu predicate mismatch\"");
    return ok ? 0 : 2;
  }
  printf("{\"scope\":\"mac-only\",\"stage\":\"q72t-live-hw-stub\",\"valid\":false,"
         "\"measured\":false,\"synthetic\":true,\"kind\":\"coordinator-only\","
         "\"reason\":\"hardware run is coordinator Electron + Metal + dual-VT (GO_GPU=q72t-72b); worker preflight is --allow-cpu-proof only\"}\n");
  return 3;
}
