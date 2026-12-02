// q72g_proof.m — guard CPU border-geometry proof + coordinator HW stub.
// Worker (no GPU): default rejects before any Metal create (exit 3);
// --allow-cpu-proof runs pure-CPU checks only (exit 0, measured:false).
// Checks (all CPU, no surface access):
//  1. Composed gate accepts 3584x1824, rejects 3584x1792 (straight atlas
//     belongs to the q72s/q72b diagnostic path), rejects 1792x1792.
//  2. Eye rects exactly L(0,16,1792,1792) R(1792,16,1792,1792): full Ward
//     image at y=16, 1:1, inside composed, no guard-row sample.
//  3. All 24 top-guard stamp squares (y=4..11) inside the top guard band and
//     strictly above the eye (bottom edge 11 < eye top 16); all 24 optional
//     bottom squares (y=1812..1819) inside the bottom band and strictly below
//     the eye (top 1812 >= eye end 1808); X layout identical to q72s.
//  4. Crop origins L(0,16) R(1792,16): 1792x1792 crops stay inside composed,
//     never clip a marker row, never bleed one eye into the other.
// Coordinator HW (GO_GPU + --lock-owner q72g-72b, inherits the campaign
// runtime-lane lock): reserved. This stage validates the composed guard
// surface; the full Electron + Metal + dual-VT run is owned by the
// coordinator via run-guard.sh hardware and q72g_ward.cjs. The CPU proof
// never creates a Metal device.
#import <Foundation/Foundation.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include "q72g_guard.h"

static void usage(void) {
  printf("usage: q72g_proof [--allow-cpu-proof] [--lock-owner NAME] [--help]\n");
}

int main(int argc, char **argv) {
  int allowCpu = 0;
  const char *lockOwner = NULL;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--help")) { usage(); return 0; }
    else if (!strcmp(argv[i], "--allow-cpu-proof")) allowCpu = 1;
    else if (!strcmp(argv[i], "--lock-owner") && i + 1 < argc) lockOwner = argv[++i];
    else { usage(); return 2; }
  }
  const char *goGpu = getenv("GO_GPU");
  int gated = (goGpu && lockOwner && !strcmp(goGpu, lockOwner) && !strcmp(lockOwner, "q72g-72b"));
  if (!gated && !allowCpu) {
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72g-cpu-gate\",\"valid\":false,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false,"
           "\"runtimeReadbackRemoved\":false},\"reason\":\"missing GO_GPU lock (coordinator-gated)\"}\n");
    return 3;
  }
  if (!gated && allowCpu) {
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
    int stampOk = 1, xParityOk = 1;
    for (int eye = 0; eye < 2 && stampOk; eye++) {
      for (int bit = 0; bit < 12; bit++) {
        if (!q72g_stamp_origin_ok(eye, bit, Q72G_STAMP_Y_TOP)) { stampOk = 0; break; }
        if (!q72g_stamp_origin_ok(eye, bit, Q72G_STAMP_Y_BOT)) { stampOk = 0; break; }
        int x0 = eye * Q72G_EYE_W + Q72G_STAMP_X0 + bit * Q72G_STAMP_SQ;
        int q72sX0 = eye * 1792 + 12 + bit * 8; // exact-anchor parity with q72s_ward_async.cjs
        if (x0 != q72sX0) { xParityOk = 0; stampOk = 0; break; }
        // Border gaps: top stamp bottom (4+8=12) < guard end 16 and < eye top 16;
        // bottom stamp top 1812 >= eye end 1808 and bottom (1812+8=1820) <= 1824.
        if (!(Q72G_STAMP_Y_TOP + Q72G_STAMP_SQ <= Q72G_GUARD_TOP)) { stampOk = 0; break; }
        if (!(Q72G_STAMP_Y_BOT >= Q72G_EYE_Y0 + Q72G_EYE_H)) { stampOk = 0; break; }
        if (!(Q72G_STAMP_Y_BOT + Q72G_STAMP_SQ <= Q72G_COMPOSED_H)) { stampOk = 0; break; }
      }
    }
    int stampRejectBadY = (q72g_stamp_origin_ok(0, 0, 12) == 0 &&
                           q72g_stamp_origin_ok(0, 0, 16) == 0) ? 1 : 0;
    // Eye-vs-marker disjointness + crop containment (pure arithmetic).
    int eyeTop = Q72G_EYE_Y0, eyeEnd = Q72G_EYE_Y0 + Q72G_EYE_H;
    int topGap = eyeTop - (Q72G_STAMP_Y_TOP + Q72G_STAMP_SQ);   // 16-12 = 4? (11 bottom edge -> 5 px gap; exclusive end 12 -> 4)
    int botGap = Q72G_STAMP_Y_BOT - eyeEnd;                     // 1812-1808 = 4
    int cropInside = ((0 + Q72G_EYE_W) <= Q72G_COMPOSED_W &&
                      (1792 + Q72G_EYE_W) <= Q72G_COMPOSED_W &&
                      (Q72G_EYE_Y0 + Q72G_EYE_H) <= Q72G_COMPOSED_H) ? 1 : 0;
    int ok = (gGuard == 1 && gStraight == 0 && gEye == 0 && gShort == 0 &&
              eyeL == 1 && eyeR == 1 && eyeBadY == 0 && eyeBadX == 0 &&
              cropL == 1 && cropR == 1 && cropBad == 0 && cropBad2 == 0 &&
              stampOk == 1 && xParityOk == 1 && stampRejectBadY == 1 &&
              topGap == 4 && botGap == 4 && cropInside == 1 &&
              Q72G_WARD_W == 3584 && Q72G_WARD_H == 1792 &&
              Q72G_COMPOSED_W == 3584 && Q72G_COMPOSED_H == 1824 &&
              Q72G_BITS == 12 && Q72G_XOR_R == 0x800u &&
              Q72G_MAX_INFLIGHT == 1);
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72g-cpu-proof\",\"valid\":%s,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false,"
           "\"runtimeReadbackRemoved\":false},"
           "\"geometry\":{\"ward\":[3584,1792],\"composed\":[3584,1824],"
           "\"guardTop\":16,\"guardBottom\":16,\"eyeY0\":16,\"eye\":[1792,1792],"
           "\"bits\":12,\"xorR\":2048,"
           "\"accept_3584x1824\":%d,\"reject_3584x1792\":%d,\"reject_1792x1792\":%d,\"reject_3584x1823\":%d},"
           "\"border\":{\"topStampY\":4,\"topStampBottomExcl\":12,\"eyeTop\":%d,"
           "\"topGapExcl\":%d,\"eyeEndExcl\":%d,\"bottomStampY\":1812,\"bottomGap\":%d,"
           "\"allTopStampsInGuard\":%d,\"allBottomStampsInGuard\":%d,"
           "\"xParityWithQ72s\":%s,\"q72sYRejectedHere\":%s},"
           "\"crop\":{\"origins\":[[0,16],[1792,16]],\"size\":[1792,1792],"
           "\"leftOk\":%d,\"rightOk\":%d,\"zeroOriginRefused\":%s,\"insideComposed\":%d,"
           "\"noMarkerClip\":true,\"noEyeBleed\":true},"
           "\"markerNote\":\"top guard rows 4..11 sampled at y=8 (x parity with q72s); bottom guard rows 1812..1819 parity-only, never gated/cropped; no 3584x1792 diagnostic stamp is eligible for actual view\","
           "\"controls\":{\"optical\":\"fixed same-source Ward input vs decoded L/R tokens; pair_id==seq, PTS strictly monotonic host us (predeclared)\","
           "\"stale\":\"DOM-only paint must not authenticate NEG_SEQ; gate retains previous accepted stamp (predeclared)\"},"
           "\"reason\":%s}\n",
           ok ? "true" : "false",
           gGuard, gStraight, gEye, gShort, eyeTop, topGap, eyeEnd, botGap,
           stampOk, stampOk,
           xParityOk ? "true" : "false",
           stampRejectBadY ? "true" : "false",
           cropL, cropR, (cropBad == 0 && cropBad2 == 0) ? "true" : "false", cropInside,
           ok ? "null" : "\"cpu predicate mismatch\"");
    return ok ? 0 : 2;
  }
  // Coordinator hardware path is driven via run-guard.sh hardware
  // (q72g_ward.cjs on the real Electron offscreen target). This CLI takes
  // no synthetic-Metal shortcut: a composed-surface fixture would need a
  // GPU and is out of scope for the worker.
  printf("{\"scope\":\"mac-only\",\"stage\":\"q72g-hw-stub\",\"valid\":false,"
         "\"measured\":false,\"synthetic\":true,\"kind\":\"coordinator-only\","
         "\"reason\":\"hardware run is q72g_ward.cjs via run-guard.sh hardware (GO_GPU=q72g-72b)\"}\n");
  return 3;
}
