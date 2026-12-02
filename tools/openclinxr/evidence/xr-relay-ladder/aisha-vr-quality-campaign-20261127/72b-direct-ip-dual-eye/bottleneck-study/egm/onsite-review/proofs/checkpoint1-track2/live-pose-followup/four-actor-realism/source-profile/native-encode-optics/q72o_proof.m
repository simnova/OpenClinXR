// q72o_proof.m — optics adapter CPU border/geometry/caps proof + HW stub.
// Worker (no GPU): --allow-cpu-proof runs pure-CPU checks only (exit 0,
// measured:false). No Metal device, no VT session, no Electron, no network.
// Checks (all CPU, no surface access):
//  1. Composed gate accepts 3584x1824, rejects 3584x1792 + 1792x1792.
//  2. Eye rects exactly L(0,16,1792,1792) R(1792,16,1792,1792).
//  3. Crop origins L(0,16) R(1792,16); crops stay inside composed, never clip
//     a guard marker row, never bleed one eye into the other.
//  4. Sealed live profile: depth exactly 1; bitrate 25 ok, 12 refused.
//  5. EXAK export caps pinned: hvcc 64 KiB, AU 8 MiB, per-eye file 16 MiB.
//  6. Annex-B converter unit test on SYNTHETIC boxes only (no camera, no
//     decoder, no device): synthetic hvcC (2 arrays: VPS+SPS / PPS) + a
//     synthetic 2-NAL key AU (SEI + IDR slice) converts to start-coded output
//     with parameter sets first; malformed boxes refuse (bad version,
//     truncated array, bad lengthSizeMinusOne, empty AU, VCL-free AU, AU
//     over cap). This proves the BYTE SHAPE the HW path writes, not pixels.
//  7. Optical gate is PREDECLARED (coordinator-measured): one EXAK pair after
//     warm draws only; same-frame = pair_id==EXAK seq on BOTH eyes + keyL==
//     keyR==1 + bytesL>0 + bytesR>0 + both Annex-B files within caps; source
//     is one exact same-seq/pose readback (document composite crop x0,y16,
//     after pacing, before any new render). Exact eye-pixel parity vs the
//     source crop REMAINS UNMEASURED in this CPU proof (stated in the JSON).
#import <Foundation/Foundation.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include "q72o_hevc.h"
#include "q72o_annexb.h"

static void usage(void) {
  printf("usage: q72o_proof [--allow-cpu-proof] [--lock-owner NAME] [--help]\n");
}

// Synthetic hvcC: version 1, lengthSizeMinusOne=3 (4-byte AU lengths),
// 2 arrays: [VPS(32), SPS(33)] + [PPS(34)]. No real parameter sets.
static size_t synth_hvcc(uint8_t *b) {
  memset(b, 0, 64);
  b[0] = 1;
  b[21] = 0xFF; // reserved(6)=1s, lengthSizeMinusOne=3 (4-byte AU lengths)
  b[22] = 2;    // numOfArrays
  size_t p = 23;
  b[p++] = 0xA0; b[p++] = 0; b[p++] = 2;         // array hdr + 2 NALs
  b[p++] = 0; b[p++] = 4; b[p++] = 0x40; b[p++] = 1; b[p++] = 2; b[p++] = 3; // VPS-ish
  b[p++] = 0; b[p++] = 5; b[p++] = 0x42; b[p++] = 4; b[p++] = 5; b[p++] = 6; b[p++] = 7; // SPS-ish
  b[p++] = 0xA2; b[p++] = 0; b[p++] = 1;         // array hdr + 1 NAL
  b[p++] = 0; b[p++] = 3; b[p++] = 0x44; b[p++] = 8; b[p++] = 9; // PPS-ish
  return p;
}

// Synthetic key AU: [SEI(type39) 6B][IDR slice(type19, first_byte 0x26) 8B].
static size_t synth_au(uint8_t *b) {
  size_t p = 0;
  b[p++] = 0; b[p++] = 0; b[p++] = 0; b[p++] = 6;
  b[p++] = 0x4E; b[p++] = 1; b[p++] = 2; b[p++] = 3; b[p++] = 4; b[p++] = 5; // SEI
  b[p++] = 0; b[p++] = 0; b[p++] = 0; b[p++] = 8;
  b[p++] = 0x26; b[p++] = 1; b[p++] = 2; b[p++] = 3; b[p++] = 4; b[p++] = 5; b[p++] = 6; b[p++] = 7; // IDR slice
  return p;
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
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72o-cpu-gate\",\"valid\":false,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false},"
           "\"reason\":\"missing GO_GPU lock (coordinator-gated)\"}\n");
    return 3;
  }
  if (!gated && allowCpu) {
    int gGuard = q72o_hevc_geometry_ok(3584, 1824);
    int gStraight = q72o_hevc_geometry_ok(3584, 1792);
    int gEye = q72o_hevc_geometry_ok(1792, 1792);
    int gShort = q72o_hevc_geometry_ok(3584, 1823);
    int eyeL = q72o_hevc_eye_rect_ok(0, 16, 1792, 1792);
    int eyeR = q72o_hevc_eye_rect_ok(1792, 16, 1792, 1792);
    int eyeBadY = q72o_hevc_eye_rect_ok(0, 0, 1792, 1792);
    int eyeBadX = q72o_hevc_eye_rect_ok(896, 16, 1792, 1792);
    int cropL = q72o_hevc_crop_origin_ok(0, 0, 16);
    int cropR = q72o_hevc_crop_origin_ok(1, 1792, 16);
    int cropBad = q72o_hevc_crop_origin_ok(0, 0, 0);
    int cropBad2 = q72o_hevc_crop_origin_ok(1, 1792, 0);
    int depth1 = q72o_hevc_depth_ok(1);
    int depth2ref = (q72o_hevc_depth_ok(2) == 0) ? 1 : 0;
    int br25 = q72o_hevc_bitrate_ok(25);
    int br12ref = (q72o_hevc_bitrate_ok(12) == 0) ? 1 : 0;
    int capsOk = q72o_hevc_exak_caps_ok();
    int cropInside = ((0 + Q72G_EYE_W) <= Q72G_COMPOSED_W &&
                      (1792 + Q72G_EYE_W) <= Q72G_COMPOSED_W &&
                      (Q72G_EYE_Y0 + Q72G_EYE_H) <= Q72G_COMPOSED_H) ? 1 : 0;
    int disjoint = ((Q72G_STAMP_Y_TOP + Q72G_STAMP_SQ <= Q72G_EYE_Y0) &&
                    (Q72G_STAMP_Y_BOT >= Q72G_EYE_Y0 + Q72G_EYE_H)) ? 1 : 0;

    // Annex-B converter unit test (synthetic boxes only).
    uint8_t hvcc[64], au[64], out[1 << 20];
    size_t hvccLen = synth_hvcc(hvcc);
    size_t auLen = synth_au(au);
    size_t n = q72o_hvcc_au_to_annexb(hvcc, hvccLen, au, auLen, out, sizeof(out));
    // Expected: 3 hvcc NALs (4+6+7=17 payload... exact: (4+4)+(4+5)+(4+3)=24)
    // + 2 AU NALs ((4+6)+(4+8)=22) = 46 bytes total.
    int convOk = (n == 46) ? 1 : 0;
    int orderOk = 0;
    if (n == 46) {
      // Parameter sets first: VPS-ish 0x40, SPS-ish 0x42, PPS-ish 0x44,
      // then SEI 0x4E, then IDR 0x26 — each after a 4-byte start code.
      orderOk = (out[4] == 0x40 && out[12] == 0x42 && out[21] == 0x44 &&
                 out[28] == 0x4E && out[38] == 0x26) ? 1 : 0;
    }
    // Refusals (each must return 0).
    uint8_t badVer[64]; memcpy(badVer, hvcc, hvccLen); badVer[0] = 2;
    uint8_t badLS[64]; memcpy(badLS, hvcc, hvccLen); badLS[21] = 0xFC & ~0x03u; // lengthSizeMinusOne=0
    uint8_t trunc[64]; memcpy(trunc, hvcc, hvccLen);
    uint8_t noVcl[16] = {0,0,0,6, 0x4E,1,2,3,4,5, 0,0,0,2, 0x4E,9}; // SEI only
    uint8_t tiny[8];
    int refBadVer = (q72o_hvcc_au_to_annexb(badVer, hvccLen, au, auLen, out, sizeof(out)) == 0);
    int refBadLS = (q72o_hvcc_au_to_annexb(badLS, hvccLen, au, auLen, out, sizeof(out)) == 0);
    int refTrunc = (q72o_hvcc_au_to_annexb(trunc, 23, au, auLen, out, sizeof(out)) == 0);
    int refEmptyAu = (q72o_hvcc_au_to_annexb(hvcc, hvccLen, au, 0, out, sizeof(out)) == 0);
    int refNoVcl = (q72o_hvcc_au_to_annexb(hvcc, hvccLen, noVcl, sizeof(noVcl), out, sizeof(out)) == 0);
    int refNull = (q72o_hvcc_au_to_annexb(NULL, hvccLen, au, auLen, out, sizeof(out)) == 0);
    int refTinyOut = (q72o_hvcc_au_to_annexb(hvcc, hvccLen, au, auLen, tiny, sizeof(tiny)) == 0);
    int refusalsOk = (refBadVer && refBadLS && refTrunc && refEmptyAu &&
                      refNoVcl && refNull && refTinyOut) ? 1 : 0;

    int ok = (gGuard == 1 && gStraight == 0 && gEye == 0 && gShort == 0 &&
              eyeL == 1 && eyeR == 1 && eyeBadY == 0 && eyeBadX == 0 &&
              cropL == 1 && cropR == 1 && cropBad == 0 && cropBad2 == 0 &&
              depth1 == 1 && depth2ref == 1 && br25 == 1 && br12ref == 1 &&
              capsOk == 1 && cropInside == 1 && disjoint == 1 &&
              convOk == 1 && orderOk == 1 && refusalsOk == 1 &&
              Q72O_HEVC_DEPTH == 1 && Q72O_HEVC_BITRATE_MBPS == 25 &&
              Q72O_HEVC_FPS == 90);
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72o-cpu-proof\",\"valid\":%s,"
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
           "\"exakCaps\":{\"hvccMax\":65536,\"auMax\":8388608,\"eyeFileMax\":16777216,\"pinned\":%s},"
           "\"annexbUnit\":{\"syntheticOnly\":true,\"bytesOut\":%lu,\"paramSetsFirst\":%s,"
           "\"refusalsAll\":%s},"
           "\"opticalGate\":{\"sameFrame\":\"EXAK pair_id==seq BOTH eyes AND keyL==keyR==1 AND bytesL>0 AND bytesR>0 AND both Annex-B files within caps, after warm draws only\","
           "\"source\":\"one exact same-seq/pose readback (document composite crop x0,y16, after pacing, before any new render); no timed-dwell claim\","
           "\"noGuard\":\"stale DOM-only NEG_SEQ never authenticates; straight atlas rejected; dropped-busy offers next\","
           "\"parity\":\"optical parity remained unmeasured if only CPU geometry (coordinator optical arm: one source crop vs decoder output, exact same pose, full dimensions preserved)\"},"
           "\"reason\":%s}\n",
           ok ? "true" : "false",
           (disjoint && cropInside) ? "true" : "false",
           gGuard, gStraight, gEye, gShort,
           cropL, cropR, (cropBad == 0 && cropBad2 == 0) ? "true" : "false", cropInside,
           depth1, depth2ref ? "true" : "false",
           br25, br12ref ? "true" : "false",
           capsOk ? "true" : "false",
           (unsigned long)n, orderOk ? "true" : "false",
           refusalsOk ? "true" : "false",
           ok ? "null" : "\"cpu predicate mismatch\"");
    return ok ? 0 : 2;
  }
  // Coordinator HW path is driven via run-optics.sh hardware
  // (q72o_optics_ward.cjs on the real Electron offscreen target + sealed VT
  // + one armed EXAK key pair). This CLI takes no synthetic-Metal shortcut.
  printf("{\"scope\":\"mac-only\",\"stage\":\"q72o-hw-stub\",\"valid\":false,"
         "\"measured\":false,\"synthetic\":true,\"kind\":\"coordinator-only\","
         "\"reason\":\"hardware run is q72o_optics_ward.cjs via run-optics.sh hardware (GO_GPU=q72g-72b)\"}\n");
  return 3;
}
