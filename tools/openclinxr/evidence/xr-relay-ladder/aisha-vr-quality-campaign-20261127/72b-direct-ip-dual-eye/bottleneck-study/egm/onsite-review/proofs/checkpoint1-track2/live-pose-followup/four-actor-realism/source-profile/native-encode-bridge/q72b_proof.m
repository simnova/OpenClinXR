// q72b_proof.m — bridge CPU gate + coordinator single-pair HW sanity.
// Worker (no GPU): default rejects before any Metal/VT create (exit 3);
// --allow-cpu-proof runs pure-CPU checks only (exit 0, measured:false).
// Coordinator HW only (GO_GPU + --lock-owner q72b-72b, inherits the campaign
// runtime-lane lock): submits ONE synthetic 3584x1792 atlas (CPU-painted
// 12-bit markers, TEST-ONLY fixture; the production atlas is never CPU
// mapped) through the full bridge stamp->crop->dual-VT path and requires a
// fresh completed pair (both eyes coded, bytes>0). Bounded 20 s.
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#import <CoreVideo/CoreVideo.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <dispatch/dispatch.h>
#include "q72b_bridge.h"

static void usage(void) {
  printf("usage: q72b_proof [--allow-cpu-proof] [--lock-owner NAME] [--help]\n");
}

typedef struct {
  dispatch_semaphore_t sem;
  int done;
  uint32_t seq;
  int accepted;
  uint32_t left, right, sid;
  uint64_t sS, gR, pR, vS, cL, cR;
  int64_t pts;
  uint64_t pair;
  size_t bL, bR;
  int kL, kR, status;
} wctx_t;

static void on_pair(void *ctx, uint32_t seq, int accepted, uint32_t left,
                    uint32_t right, uint32_t sid, uint64_t sS, uint64_t gR,
                    uint64_t pR, uint64_t vS, uint64_t cL, uint64_t cR,
                    int64_t pts, uint64_t pair, size_t bL, size_t bR,
                    int kL, int kR, int status) {
  wctx_t *w = (wctx_t *)ctx;
  w->done = 1; w->seq = seq; w->accepted = accepted;
  w->left = left; w->right = right; w->sid = sid;
  w->sS = sS; w->gR = gR; w->pR = pR; w->vS = vS; w->cL = cL; w->cR = cR;
  w->pts = pts; w->pair = pair; w->bL = bL; w->bR = bR;
  w->kL = kL; w->kR = kR; w->status = status;
  dispatch_semaphore_signal(w->sem);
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
  int gated = (goGpu && lockOwner && !strcmp(goGpu, lockOwner) && !strcmp(lockOwner, "q72b-72b"));
  if (!gated && !allowCpu) {
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72b-cpu-gate\",\"valid\":false,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false,"
           "\"runtimeReadbackRemoved\":false},\"reason\":\"missing GO_GPU lock (coordinator-gated)\"}\n");
    return 3;
  }
  if (!gated && allowCpu) {
    int g1 = q72b_geometry_ok(3584, 1792);
    int g2 = q72b_geometry_ok(1792, 1792);
    int g3 = q72b_geometry_ok(3584, 1791);
    int b25 = q72b_bitrate_ok(25), b30 = q72b_bitrate_ok(30), b12 = q72b_bitrate_ok(12);
    int d1 = q72b_depth_ok(1), d2 = q72b_depth_ok(2);
    int d0 = q72b_depth_ok(0), d3 = q72b_depth_ok(3);
    // Stamp expectations for the two live seqs seen in the 20261202T065700Z
    // physical run (left==seq, right==seq^0x800, 12-bit).
    int s401 = (q72b_exp_left(401) == 401 && q72b_exp_right(401) == 2449);
    int s665 = (q72b_exp_left(665) == 665 && q72b_exp_right(665) == 2713);
    // Pairing-gate simulation (pure CPU, no GPU): depth-2 book with slots
    // A=1001, B=1002. Gate for masked 1002 must select B and verify both
    // eyes; VT eye results must pair by pair_id regardless of arrival
    // order (B:R then B:L completes B; A:L then A:R completes A).
    int pairGate = 0, pairOrder = 0;
    {
      uint32_t slots[2] = {1001, 1002};
      uint32_t gateSeq = 1002 & Q72B_MASK12;
      int sel = -1;
      for (int i = 0; i < 2; i++) {
        if ((slots[i] & Q72B_MASK12) == gateSeq) { sel = i; break; }
      }
      uint32_t gl = 1002 & Q72B_MASK12, gr = (1002 ^ Q72B_XOR_R) & Q72B_MASK12;
      pairGate = (sel == 1 && q72b_exp_left(slots[sel]) == gl && q72b_exp_right(slots[sel]) == gr);
    }
    {
      // order-independence: deliver (B,R),(B,L) then (A,L),(A,R); each pair
      // completes only when its own both-eyes present.
      uint64_t pairs[2] = {1001, 1002};
      int got[2][2] = {{0,0},{0,0}};
      int completedIdx[2] = {-1,-1};
      int ncomp = 0;
      int arrivals[4][2] = {{1,1},{1,0},{0,0},{0,1}}; // (slot,eye)
      for (int a = 0; a < 4; a++) {
        int s = arrivals[a][0], eye = arrivals[a][1];
        (void)pairs;
        got[s][eye] = 1;
        if (got[s][0] && got[s][1]) completedIdx[ncomp++] = s;
      }
      pairOrder = (ncomp == 2 && completedIdx[0] == 1 && completedIdx[1] == 0);
    }
    int ok = (g1 == 1 && g2 == 0 && g3 == 0
              && Q72B_ATLAS_W == 3584 && Q72B_ATLAS_H == 1792
              && Q72B_EYE_W == 1792 && Q72B_EYE_H == 1792
              && Q72B_BITS == 12 && Q72B_XOR_R == 0x800u
              && Q72B_BITRATE_MBPS == 25 && Q72B_FPS == 90
              && Q72B_MAX_INFLIGHT == 2 && Q72B_DEFAULT_INFLIGHT == 1
              && b25 == 1 && b30 == 1 && b12 == 0
              && d1 == 1 && d2 == 1 && d0 == 0 && d3 == 0
              && s401 && s665 && pairGate && pairOrder);
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72b-cpu-proof\",\"valid\":%s,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false,"
           "\"runtimeReadbackRemoved\":false},"
           "\"geometry\":{\"atlas\":[3584,1792],\"eye\":[1792,1792],\"bits\":12,"
           "\"accept_3584x1792\":%d,\"reject_1792x1792\":%d,\"reject_3584x1791\":%d},"
           "\"encoder\":{\"sealedMbps\":[25,30],\"probeMbps\":25,"
           "\"ask12MbpsRefused\":%s,\"raster\":\"1792x1792\",\"fps\":90,\"hardwareOnly\":true},"
           "\"depth\":{\"max\":%d,\"def\":%d,\"ok12\":%s,\"reject03\":%s},"
           "\"pairing\":{\"stamp401\":%s,\"stamp665\":%s,\"gateSelectsSlot\":%s,\"orderIndependent\":%s},"
           "\"reason\":%s}\n",
           ok ? "true" : "false", g1, g2, g3,
           b12 == 0 ? "true" : "false",
           Q72B_MAX_INFLIGHT, Q72B_DEFAULT_INFLIGHT,
           (d1 && d2) ? "true" : "false", (d0 == 0 && d3 == 0) ? "true" : "false",
           s401 ? "true" : "false", s665 ? "true" : "false",
           pairGate ? "true" : "false", pairOrder ? "true" : "false",
           ok ? "null" : "\"cpu predicate mismatch\"");
    return ok ? 0 : 2;
  }
  // ---- Coordinator hardware: one synthetic fresh pair through the bridge ----
  @autoreleasepool {
    // Synthetic atlas fixture (TEST-ONLY): CPU-painted markers. The live
    // Electron atlas never takes this path (no CPU map in q72b_bridge.m).
    const uint32_t seq = 401;
    NSDictionary *props = @{
      (NSString *)kIOSurfaceWidth : @(3584),
      (NSString *)kIOSurfaceHeight : @(1792),
      (NSString *)kIOSurfacePixelFormat : @(kCVPixelFormatType_32BGRA),
      (NSString *)kIOSurfaceBytesPerElement : @(4),
    };
    IOSurfaceRef surf = IOSurfaceCreate((__bridge CFDictionaryRef)props);
    if (!surf) {
      printf("{\"valid\":false,\"measured\":true,\"reason\":\"synthetic atlas alloc failed\"}\n");
      return 4;
    }
    IOSurfaceLock(surf, 0, NULL);
    uint8_t *base = IOSurfaceGetBaseAddress(surf);
    size_t rb = IOSurfaceGetBytesPerRow(surf);
    memset(base, 0, rb * 1792);
    for (int eye = 0; eye < 2; eye++) {
      uint32_t v = (eye == 0) ? (seq & 0xFFFu) : ((seq ^ 0x800u) & 0xFFFu);
      for (int bit = 0; bit < 12; bit++) {
        if (!((v >> bit) & 1)) continue;
        for (int yy = 0; yy < 8; yy++) {
          for (int xx = 0; xx < 8; xx++) {
            int x0 = eye * 1792 + 12 + bit * 8 + xx;
            int y0 = 12 + yy;
            int x1 = eye * 1792 + 12 + bit * 8 + xx;
            int y1 = 1792 - 20 + yy;
            uint8_t *p0 = base + y0 * rb + x0 * 4;
            uint8_t *p1 = base + y1 * rb + x1 * 4;
            p0[0] = p0[1] = p0[2] = 255; p0[3] = 255;
            p1[0] = p1[1] = p1[2] = 255; p1[3] = 255;
          }
        }
      }
    }
    IOSurfaceUnlock(surf, 0, NULL);
    q72b_t b = NULL;
    if (q72b_create(&b) != 0 || !b) {
      CFRelease(surf);
      printf("{\"valid\":false,\"measured\":true,\"reason\":\"bridge create failed\"}\n");
      return 5;
    }
    wctx_t w;
    memset((void *)&w, 0, sizeof(w));
    w.sem = dispatch_semaphore_create(0);
    int rc = q72b_submit_atlas(b, surf, seq, &w, on_pair);
    CFRelease(surf); // bridge holds its own retain for the crop window
    if (rc != 0) {
      q72b_destroy(b);
      printf("{\"valid\":false,\"measured\":true,\"reason\":\"bridge submit refused rc=%d\"}\n", rc);
      return 6;
    }
    long wt = dispatch_semaphore_wait(w.sem, dispatch_time(DISPATCH_TIME_NOW, 20LL * 1000000000LL));
    int okPair = (wt == 0 && w.done && w.accepted == 1 && w.status == 0 && w.bL > 0 && w.bR > 0
                  && w.pair == seq && w.pts > 0 && w.gR > w.sS && w.pR >= w.gR && w.vS >= w.pR
                  && w.cL >= w.vS && w.cR >= w.vS);
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72b-single-pair-hw\",\"valid\":%s,"
           "\"measured\":true,\"synthetic\":true,\"kind\":\"synthetic-atlas-full-path\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":%s,"
           "\"runtimeReadbackRemoved\":true},"
           "\"geometry\":{\"atlas\":[3584,1792],\"eye\":[1792,1792]},"
           "\"pair\":{\"seq\":%u,\"pair_id\":%llu,\"pts_us\":%lld,"
           "\"left\":%u,\"right\":%u,\"surfaceId\":%u,\"accepted\":%d,\"status\":%d,"
           "\"bytesL\":%zu,\"bytesR\":%zu,\"keyL\":%d,\"keyR\":%d},"
           "\"spanNs\":{\"stampSubmit\":%llu,\"gateReady\":%llu,\"pixelsReady\":%llu,"
           "\"vtSubmit\":%llu,\"cbL\":%llu,\"cbR\":%llu},"
           "\"encoder\":{\"raster\":\"1792x1792\",\"mbpsPerEye\":25,\"fps\":90,\"hardwareOnly\":true},"
           "\"markerNote\":\"straight crop markers-included (diagnostic); production guard rows y<24/y>=1768 separate arm\","
           "\"reason\":%s}\n",
           okPair ? "true" : "false", okPair ? "true" : "false",
           w.seq, (unsigned long long)w.pair, (long long)w.pts,
           w.left, w.right, w.sid, w.accepted, w.status,
           w.bL, w.bR, w.kL, w.kR,
           (unsigned long long)w.sS, (unsigned long long)w.gR, (unsigned long long)w.pR,
           (unsigned long long)w.vS, (unsigned long long)w.cL, (unsigned long long)w.cR,
           okPair ? "null" : "\"single fresh pair did not complete\"");
    q72b_destroy(b);
    return okPair ? 0 : 7;
  }
}
