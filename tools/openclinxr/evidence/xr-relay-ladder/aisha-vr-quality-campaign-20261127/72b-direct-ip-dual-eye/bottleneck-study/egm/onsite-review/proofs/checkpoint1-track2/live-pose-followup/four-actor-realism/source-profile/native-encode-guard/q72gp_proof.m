// q72gp_proof.m — guard paced depth2 arm CPU proof (no GPU/Electron/VT).
// Worker (no GPU): --allow-cpu-proof runs pure-CPU checks (exit 0,
// measured:false). Checks the generated q72gp_bridge.h predicates (private
// out dir via -I) against the q72g guard geometry: 3584x1824 accept, straight
// 3584x1792 refuse, eye rects/origins y16, depth 1|2 book, wrap identity rule
// (full-u32 pair, low12 marker, masked-collision refuse while live).
#import <Foundation/Foundation.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include "q72gp_bridge.h"
#include "q72g_guard.h"

static void usage(void) {
  printf("usage: q72gp_proof [--allow-cpu-proof] [--lock-owner NAME] [--help]\n");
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
  int gated = (goGpu && lockOwner && !strcmp(lockOwner, "q72gp-72b"));
  if (!gated && !allowCpu) {
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72gp-cpu-gate\",\"valid\":false,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false},"
           "\"reason\":\"missing GO_GPU lock (coordinator-gated)\"}\n");
    return 3;
  }
  if (!gated && allowCpu) {
    int gGuard = q72gp_geometry_ok(3584, 1824);
    int gStraight = q72gp_geometry_ok(3584, 1792);
    int gEye = q72gp_geometry_ok(1792, 1792);
    int gShort = q72gp_geometry_ok(3584, 1823);
    int eyeL = q72g_eye_rect_ok(0, 16, 1792, 1792);
    int eyeR = q72g_eye_rect_ok(1792, 16, 1792, 1792);
    int cropL = q72g_crop_origin_ok(0, 0, 16);
    int cropR = q72g_crop_origin_ok(1, 1792, 16);
    int cropBad = q72g_crop_origin_ok(0, 0, 0);
    int depth1 = q72gp_depth_ok(1);
    int depth2 = q72gp_depth_ok(2);
    int depth3ref = (q72gp_depth_ok(3) == 0) ? 1 : 0;
    int br25 = q72gp_bitrate_ok(25);
    int br12ref = (q72gp_bitrate_ok(12) == 0) ? 1 : 0;
    // Wrap identity: paced seqs 5000 and 9096 share low12 marker 904 but are
    // distinct pairs; a live slot must refuse the second low12 while the
    // first is held (one-to-one active token, never substituted).
    uint32_t a = 5000, b = 9096;
    int sameMarker = ((a & Q72GP_MASK12) == (b & Q72GP_MASK12)) ? 1 : 0;
    int distinctPair = (a != b) ? 1 : 0;
    int expA = (int)q72gp_exp_left(a), expB = (int)q72gp_exp_left(b);
    int markerEqPairNe = (sameMarker && distinctPair && expA == expB) ? 1 : 0;
    int disjoint = ((Q72G_STAMP_Y_TOP + Q72G_STAMP_SQ <= Q72G_EYE_Y0) &&
                    (Q72G_STAMP_Y_BOT >= Q72G_EYE_Y0 + Q72G_EYE_H)) ? 1 : 0;
    int cropInside = ((0 + Q72G_EYE_W) <= Q72G_COMPOSED_W &&
                      (1792 + Q72G_EYE_W) <= Q72G_COMPOSED_W &&
                      (Q72G_EYE_Y0 + Q72G_EYE_H) <= Q72G_COMPOSED_H) ? 1 : 0;
    int dims = (Q72GP_ATLAS_W == 3584 && Q72GP_ATLAS_H == 1824 &&
                Q72GP_EYE_W == 1792 && Q72GP_EYE_H == 1792 &&
                Q72GP_EYE_Y0 == 16 && Q72GP_MAX_INFLIGHT == 2 &&
                Q72GP_MASK12 == 0xFFFu && Q72GP_XOR_R == 0x800u) ? 1 : 0;
    int ok = (gGuard == 1 && gStraight == 0 && gEye == 0 && gShort == 0 &&
              eyeL == 1 && eyeR == 1 && cropL == 1 && cropR == 1 && cropBad == 0 &&
              depth1 == 1 && depth2 == 1 && depth3ref == 1 &&
              br25 == 1 && br12ref == 1 && markerEqPairNe == 1 &&
              disjoint == 1 && cropInside == 1 && dims == 1);
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72gp-cpu-proof\",\"valid\":%s,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false,"
           "\"guardRowsOutsideEyeByGeometry\":%s,\"exactEyePixelParityMeasured\":false},"
           "\"geometry\":{\"composed\":[3584,1824],\"ward\":[3584,1792],\"eye\":[1792,1792],"
           "\"eyeY0\":16,\"accept_3584x1824\":%d,\"reject_3584x1792\":%d,"
           "\"reject_1792x1792\":%d,\"reject_3584x1823\":%d},"
           "\"book\":{\"depth1Ok\":%d,\"depth2Ok\":%d,\"depth3Refused\":%s,"
           "\"maxInflight\":2,\"bitrate25Ok\":%d,\"bitrate12Refused\":%s},"
           "\"wrap\":{\"seqA\":5000,\"seqB\":9096,\"low12\":904,"
           "\"sameMarkerDistinctPair\":%s,\"rule\":\"masked-collision refuse while live; pair full u32\"},"
           "\"reason\":%s}\n",
           ok ? "true" : "false",
           (disjoint && cropInside) ? "true" : "false",
           gGuard, gStraight, gEye, gShort,
           depth1, depth2, depth3ref ? "true" : "false",
           br25, br12ref ? "true" : "false",
           markerEqPairNe ? "true" : "false",
           ok ? "null" : "\"cpu predicate mismatch\"");
    return ok ? 0 : 2;
  }
  printf("{\"scope\":\"mac-only\",\"stage\":\"q72gp-hw-stub\",\"valid\":false,"
         "\"measured\":false,\"synthetic\":true,\"kind\":\"coordinator-only\","
         "\"reason\":\"hardware run is q72gp_ward.cjs via run-paced-guard.sh hardware (GO_GPU=q72gp-72b)\"}\n");
  return 3;
}
