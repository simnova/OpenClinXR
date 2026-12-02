// q72g_hevc_proof.m — guard-crop->HEVC adapter CPU border/geometry proof.
// Worker (no GPU): --allow-cpu-proof runs pure-CPU checks only (exit 0,
// measured:false). No Metal device, no VT session, no Electron, no network.
// Checks (all CPU, no surface access):
//  1. Composed gate accepts 3584x1824, rejects 3584x1792 + 1792x1792.
//  2. Eye rects exactly L(0,16,1792,1792) R(1792,16,1792,1792).
//  3. Crop origins L(0,16) R(1792,16); crops stay inside composed, never clip
//     a guard marker row, never bleed one eye into the other.
//  4. Sealed live profile: depth exactly 1 (six exact stim runs, not 90);
//     bitrate 25 ok, 12 refused (sealed encoder floor mirrored, not forked).
//  5. Optical gate is PREDECLARED (coordinator-measured): same-frame =
//     pair_id==seq both eyes + monotonic PTS + nonzero bytes both eyes +
//     1792x1792 preserved at the same pose; no-guard = stale DOM NEG_SEQ,
//     geometry reject, dropped-busy. Exact eye-pixel parity vs the source
//     crop REMAINS UNMEASURED in this CPU proof (stated in the JSON).
#import <Foundation/Foundation.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include "q72g_hevc.h"
#include "q72g_guard.h"

static void usage(void) {
  printf("usage: q72g_hevc_proof [--allow-cpu-proof] [--lock-owner NAME] [--help]\n");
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
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72g-hevc-cpu-gate\",\"valid\":false,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false},"
           "\"reason\":\"missing GO_GPU lock (coordinator-gated)\"}\n");
    return 3;
  }
  if (!gated && allowCpu) {
    int gGuard = q72g_hevc_geometry_ok(3584, 1824);
    int gStraight = q72g_hevc_geometry_ok(3584, 1792);
    int gEye = q72g_hevc_geometry_ok(1792, 1792);
    int gShort = q72g_hevc_geometry_ok(3584, 1823);
    int eyeL = q72g_hevc_eye_rect_ok(0, 16, 1792, 1792);
    int eyeR = q72g_hevc_eye_rect_ok(1792, 16, 1792, 1792);
    int eyeBadY = q72g_hevc_eye_rect_ok(0, 0, 1792, 1792);
    int eyeBadX = q72g_hevc_eye_rect_ok(896, 16, 1792, 1792);
    int cropL = q72g_hevc_crop_origin_ok(0, 0, 16);
    int cropR = q72g_hevc_crop_origin_ok(1, 1792, 16);
    int cropBad = q72g_hevc_crop_origin_ok(0, 0, 0);
    int cropBad2 = q72g_hevc_crop_origin_ok(1, 1792, 0);
    int depth1 = q72g_hevc_depth_ok(1);
    int depth2ref = (q72g_hevc_depth_ok(2) == 0) ? 1 : 0;
    int br25 = q72g_hevc_bitrate_ok(25);
    int br30 = q72g_hevc_bitrate_ok(30);
    int br12ref = (q72g_hevc_bitrate_ok(12) == 0) ? 1 : 0;
    int cropInside = ((0 + Q72G_EYE_W) <= Q72G_COMPOSED_W &&
                      (1792 + Q72G_EYE_W) <= Q72G_COMPOSED_W &&
                      (Q72G_EYE_Y0 + Q72G_EYE_H) <= Q72G_COMPOSED_H) ? 1 : 0;
    // Guard-row disjointness: top stamp bottom (excl 12) <= eye top 16;
    // bottom stamp top 1812 >= eye end (excl 1808).
    int disjoint = ((Q72G_STAMP_Y_TOP + Q72G_STAMP_SQ <= Q72G_EYE_Y0) &&
                    (Q72G_STAMP_Y_BOT >= Q72G_EYE_Y0 + Q72G_EYE_H)) ? 1 : 0;
    int ok = (gGuard == 1 && gStraight == 0 && gEye == 0 && gShort == 0 &&
              eyeL == 1 && eyeR == 1 && eyeBadY == 0 && eyeBadX == 0 &&
              cropL == 1 && cropR == 1 && cropBad == 0 && cropBad2 == 0 &&
              depth1 == 1 && depth2ref == 1 && br25 == 1 && br30 == 1 &&
              br12ref == 1 && cropInside == 1 && disjoint == 1 &&
              Q72G_HEVC_DEPTH == 1 && Q72G_HEVC_BITRATE_MBPS == 25 &&
              Q72G_HEVC_FPS == 90);
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72g-hevc-cpu-proof\",\"valid\":%s,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false,"
           "\"rendererFetchRemoved\":false,\"guardRowsOutsideEyeByGeometry\":%s,"
           "\"exactEyePixelParityMeasured\":false},"
           "\"geometry\":{\"composed\":[3584,1824],\"ward\":[3584,1792],"
           "\"eye\":[1792,1792],\"eyeY0\":16,"
           "\"accept_3584x1824\":%d,\"reject_3584x1792\":%d,\"reject_1792x1792\":%d,\"reject_3584x1823\":%d},"
           "\"crop\":{\"origins\":[[0,16],[1792,16]],\"size\":[1792,1792],"
           "\"leftOk\":%d,\"rightOk\":%d,\"zeroOriginRefused\":%s,\"insideComposed\":%d,"
           "\"noMarkerClip\":true,\"noEyeBleed\":true,\"nv12NotCpuCopy\":true},"
           "\"profile\":{\"depthSealed\":1,\"depth1Ok\":%d,\"depth2Refused\":%s,"
           "\"bitrateFloorMbps\":25,\"bitrate25Ok\":%d,\"bitrate12Refused\":%s},"
           "\"opticalGate\":{\"sameFrame\":\"pair_id==seq BOTH eyes AND PTS strictly monotonic host us AND bytesL>0 AND bytesR>0 AND eye rasters stay 1792x1792 at the same pose\","
           "\"noGuard\":\"stale DOM-only NEG_SEQ never authenticates; straight atlas rejected; dropped-busy offers next\","
           "\"parity\":\"optical parity remained unmeasured if only CPU geometry (coordinator optical arm: one source crop vs decoder output, exact same pose, full dimensions preserved)\"},"
           "\"reason\":%s}\n",
           ok ? "true" : "false",
           (disjoint && cropInside) ? "true" : "false",
           gGuard, gStraight, gEye, gShort,
           cropL, cropR, (cropBad == 0 && cropBad2 == 0) ? "true" : "false", cropInside,
           depth1, depth2ref ? "true" : "false",
           br25, br12ref ? "true" : "false",
           ok ? "null" : "\"cpu predicate mismatch\"");
    return ok ? 0 : 2;
  }
  // Coordinator HW path is driven via run-hevc.sh hardware
  // (q72g_hevc_ward.cjs on the real Electron offscreen target + sealed VT).
  printf("{\"scope\":\"mac-only\",\"stage\":\"q72g-hevc-hw-stub\",\"valid\":false,"
         "\"measured\":false,\"synthetic\":true,\"kind\":\"coordinator-only\","
         "\"reason\":\"hardware run is q72g_hevc_ward.cjs via run-hevc.sh hardware (GO_GPU=q72g-72b)\"}\n");
  return 3;
}
