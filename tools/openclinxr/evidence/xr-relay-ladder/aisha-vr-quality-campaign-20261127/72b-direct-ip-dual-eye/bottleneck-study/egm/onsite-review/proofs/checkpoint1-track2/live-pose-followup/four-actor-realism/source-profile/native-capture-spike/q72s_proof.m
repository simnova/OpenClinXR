// q72s_proof.m — Stage-1 CPU/build proof CLI (Mac-only, no GPU run by worker).
// Mirrors the q72e_fixture gate pattern: without the exact hardware lock the
// process exits BEFORE any Metal device or VT create (exit 3, measured:false).
// With --allow-cpu-proof it runs pure-CPU checks only (geometry predicate,
// header constants, shader source presence, forbidden-API absence is checked
// by check.mjs greps) and exits 0 with measured:false, synthetic:true.
// Coordinator hardware run (GO_GPU + --lock-owner) is a separate command and
// performs real async submits against the Electron offscreen atlas.
#import <Foundation/Foundation.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include "q72s_async.h"

static void usage(void) {
  printf("usage: q72s_proof [--allow-cpu-proof] [--lock-owner NAME] [--help]\n");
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
  int gated = (goGpu && lockOwner && !strcmp(goGpu, lockOwner) && !strcmp(lockOwner, "q72s-72b"));
  if (!gated && !allowCpu) {
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72s-stage1-cpu-gate\",\"valid\":false,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false,"
           "\"runtimeReadbackRemoved\":false},\"reason\":\"missing GO_GPU lock (coordinator-gated)\"}\n");
    return 3;
  }
  if (!gated && allowCpu) {
    int g1 = q72s_geometry_ok(3584, 1792);
    int g2 = q72s_geometry_ok(1792, 1792);
    int g3 = q72s_geometry_ok(3584, 1791);
    int ok = (g1 == 1 && g2 == 0 && g3 == 0
              && Q72S_ATLAS_W == 3584 && Q72S_ATLAS_H == 1792
              && Q72S_EYE_W == 1792 && Q72S_EYE_H == 1792
              && Q72S_BITS == 12 && Q72S_MAX_INFLIGHT == 4);
    printf("{\"scope\":\"mac-only\",\"stage\":\"q72s-stage1-cpu-proof\",\"valid\":%s,"
           "\"measured\":false,\"synthetic\":true,\"kind\":\"cpu-validation-only\","
           "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false,"
           "\"runtimeReadbackRemoved\":false},"
           "\"geometry\":{\"atlas\":[3584,1792],\"eye\":[1792,1792],\"bits\":12,"
           "\"accept_3584x1792\":%d,\"reject_1792x1792\":%d,\"reject_3584x1791\":%d},"
           "\"reason\":%s}\n",
           ok ? "true" : "false", g1, g2, g3,
           ok ? "null" : "\"cpu geometry predicate mismatch\"");
    return ok ? 0 : 2;
  }
  // Gated hardware path: coordinator only. This worker never reaches here
  // (no GO_GPU in sandbox). Keep the branch explicit so the next command is
  // unambiguous; do not claim measurement from this build.
  printf("{\"scope\":\"mac-only\",\"stage\":\"q72s-stage1-hardware\",\"valid\":false,"
         "\"measured\":false,\"synthetic\":false,\"kind\":\"hardware-pending\","
         "\"claims\":{\"exactOffscreenIOSurfaceContents\":false,\"liveNativeEncoder\":false,"
         "\"runtimeReadbackRemoved\":false},"
         "\"reason\":\"GO_GPU gate passed in coordinator shell; run ward-async proof (see NEXT.txt)\"}\n");
  return 0;
}
