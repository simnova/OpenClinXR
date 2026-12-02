// q72o_hevc.m — guard-crop -> native HEVC OPTICAL adapter (Mac-only, own scope).
// Pipeline (identical geometry to the pinned guard proof q72g_hevc, which is
// referenced read-only and never edited): composed 3584x1824 guard surface
// (Ward 3584x1792 blitted 1:1 at y=16, stamps same-canvas same-task in guard
// rows y=4..11 / parity 1812..1819) -> q72g gate auth on a Metal completion
// thread -> private serial crop (atlas_to_nv12_72g, origins L(0,16)
// R(1792,16) into NV12 420v 709) -> sealed sibling dual-VT encoder
// (1792x1792, 25 Mbps floor, independent per-eye streams, pair-keyed).
// Crop lands in NV12, never a CPU copy of the composed surface; no atlas CPU
// map, no submitter GPU wait (the single wait is CONFINED to the private
// serial crop queue), no callback-order reconstruction (slot keyed by masked
// seq at the gate and by pair_id at VT delivery; either eye may finish
// first).
//
// OPTICAL export (the q72g parity gap, closed for ONE armed pair only):
// q72o_hevc_arm_exak(seq, out_dir) arms a single EXAK seq. When that pair
// completes with keyL==keyR==1, the retained per-eye hvcC parameter sets +
// length-prefixed AU are converted to Annex-B (q72o_hvcc_au_to_annexb,
// parameter sets first) and written as exak_<seq>_L.h265 / _R.h265 within
// high-water caps. Every other seq behaves exactly like q72g (counts only,
// no files, no copies). The one-shot file write runs on the completing VT
// thread; never the renderer submitter, never the paced path.
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#import <Metal/Metal.h>
#import <CoreVideo/CoreVideo.h>
#import <CoreVideo/CVMetalTextureCache.h>
#include <pthread.h>
#include <time.h>
#include <string.h>
#include <stdlib.h>
#include <stdio.h>
#include <sys/stat.h>
#include "q72g_guard.h"
#include "q72o_hevc.h"
#include "q72o_annexb.h"
#include "q72e_dualvt.h" // -I points at the sibling bridge dir (PIN, no copy)

typedef struct {
  int used;
  uint32_t seq;
  void *ctx;
  q72o_hevc_cb cb;
  IOSurfaceRef surf; // adapter-owned retain for the gate+crop window
  uint64_t stampSubmitNs;
  uint64_t gateReadyNs;
  uint64_t pixelsReadyNs;
  uint64_t vtSubmitNs;
  uint32_t left, right;
  uint64_t pair;
  int64_t pts;
  int got[2];
  size_t bytes[2];
  int key[2];
  int vtStatus[2];
  uint64_t cbNs[2];
  // EXAK one-shot retention (armed seq only, key frames only, capped).
  uint8_t *xHvcc[2];
  size_t xHvccLen[2];
  uint8_t *xAu[2];
  size_t xAuLen[2];
  int xCopyFail;
} q72o_hevc_slot_t;

struct q72o_hevc {
  q72g_t gate;
  q72e_t enc;
  int hwReady;
  int bad;
  char err[160];
  id<MTLDevice> dev;
  id<MTLCommandQueue> mq;
  CVMetalTextureCacheRef cache;
  id<MTLComputePipelineState> crop;
  dispatch_queue_t workq;
  pthread_mutex_t lock;
  q72o_hevc_slot_t slot; // sealed depth 1: one EXAK pair, not 90
  uint64_t lastPtsUs;
  uint32_t exakSeq; // 0 = disarmed
  char exakDir[1024];
};

static uint64_t q72o_hevc_now_ns(void) {
  return clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
}
static uint64_t q72o_hevc_now_us(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000u + (uint64_t)ts.tv_nsec / 1000u;
}

int q72o_hevc_create(q72o_hevc_t *out) {
  if (!out) return -1;
  struct q72o_hevc *e = calloc(1, sizeof(*e));
  if (!e) return -2;
  pthread_mutex_init(&e->lock, NULL);
  if (q72g_create(&e->gate) != 0 || !e->gate) {
    pthread_mutex_destroy(&e->lock);
    free(e);
    return -3;
  }
  *out = e;
  return 0;
}

static void q72o_slot_free_exak(q72o_hevc_slot_t *s) {
  for (int k = 0; k < 2; k++) {
    if (s->xHvcc[k]) { free(s->xHvcc[k]); s->xHvcc[k] = NULL; }
    if (s->xAu[k]) { free(s->xAu[k]); s->xAu[k] = NULL; }
    s->xHvccLen[k] = 0;
    s->xAuLen[k] = 0;
  }
  s->xCopyFail = 0;
}

void q72o_hevc_destroy(q72o_hevc_t e) {
  if (!e) return;
  pthread_mutex_lock(&e->lock);
  e->bad = 1;
  IOSurfaceRef s = e->slot.surf;
  e->slot.surf = NULL;
  q72o_slot_free_exak(&e->slot);
  memset(&e->slot, 0, sizeof(e->slot));
  pthread_mutex_unlock(&e->lock);
  if (s) CFRelease(s);
  if (e->gate) q72g_destroy(e->gate);
  if (e->enc) q72e_destroy(e->enc);
  if (e->workq) { dispatch_sync(e->workq, ^{ }); e->workq = nil; }
  if (e->cache) CFRelease(e->cache);
  e->crop = nil; e->mq = nil; e->dev = nil;
  pthread_mutex_destroy(&e->lock);
  free(e);
}

int q72o_hevc_arm_exak(q72o_hevc_t e, uint32_t seq, const char *out_dir) {
  if (!e || seq == 0 || !out_dir) return -1;
  size_t n = strlen(out_dir);
  if (n == 0 || n >= sizeof(e->exakDir)) return -2;
  struct stat st;
  if (stat(out_dir, &st) != 0 || !S_ISDIR(st.st_mode)) return -3;
  pthread_mutex_lock(&e->lock);
  if (e->slot.used) { pthread_mutex_unlock(&e->lock); return 1; } // busy: arm later
  e->exakSeq = seq;
  memcpy(e->exakDir, out_dir, n + 1);
  pthread_mutex_unlock(&e->lock);
  return 0;
}

void q72o_hevc_request_key(q72o_hevc_t e) {
  if (!e) return;
  pthread_mutex_lock(&e->lock);
  q72e_t enc = e->enc;
  pthread_mutex_unlock(&e->lock);
  // First admitted pair is session IDR by sealed default; a NULL session
  // here means no submit yet, so there is nothing to rekey.
  if (enc) q72e_request_keyframe(enc);
}

// Lazy HW bring-up: guard-crop pipeline (own stage metal) + sealed encoder
// created once. CPU proof never calls this (no submit).
static int q72o_hevc_ensure_hw(struct q72o_hevc *e) {
  if (e->hwReady && e->dev && e->workq && e->crop) return 0;
  if (e->dev && e->workq && e->crop && e->cache) return 0;
  e->dev = MTLCreateSystemDefaultDevice();
  if (!e->dev) { snprintf(e->err, sizeof(e->err), "no Metal device"); return -20; }
  e->mq = [e->dev newCommandQueue];
  if (!e->mq) { e->dev = nil; snprintf(e->err, sizeof(e->err), "no Metal queue"); return -21; }
  if (CVMetalTextureCacheCreate(kCFAllocatorDefault, NULL, e->dev, NULL, &e->cache)) {
    e->mq = nil; e->dev = nil;
    snprintf(e->err, sizeof(e->err), "no texture cache");
    return -22;
  }
  NSString *self = [[NSString stringWithUTF8String:__FILE__] stringByDeletingLastPathComponent];
  NSString *mp = [self stringByAppendingPathComponent:@"q72g_crop_709.metal"];
  NSError *rerr = nil;
  NSString *src = [NSString stringWithContentsOfFile:mp encoding:NSUTF8StringEncoding error:&rerr];
  if (!src) {
    if (e->cache) CFRelease(e->cache);
    e->mq = nil; e->dev = nil;
    snprintf(e->err, sizeof(e->err), "crop metal missing");
    return -23;
  }
  MTLCompileOptions *co = [[MTLCompileOptions alloc] init];
  co.languageVersion = MTLLanguageVersion2_4;
  NSError *cerr = nil;
  id<MTLLibrary> lib = [e->dev newLibraryWithSource:src options:co error:&cerr];
  if (!lib) {
    if (e->cache) CFRelease(e->cache);
    e->mq = nil; e->dev = nil;
    snprintf(e->err, sizeof(e->err), "crop library compile failed");
    return -24;
  }
  id<MTLFunction> fn = [lib newFunctionWithName:@"atlas_to_nv12_72g"];
  if (!fn) {
    if (e->cache) CFRelease(e->cache);
    e->mq = nil; e->dev = nil;
    snprintf(e->err, sizeof(e->err), "crop fn missing");
    return -25;
  }
  NSError *perr = nil;
  e->crop = [e->dev newComputePipelineStateWithFunction:fn error:&perr];
  if (!e->crop) {
    if (e->cache) CFRelease(e->cache);
    e->mq = nil; e->dev = nil;
    snprintf(e->err, sizeof(e->err), "crop pipeline failed");
    return -26;
  }
  e->workq = dispatch_queue_create("q72o.hevc.crop", DISPATCH_QUEUE_SERIAL);
  if (!e->workq) {
    if (e->cache) CFRelease(e->cache);
    e->crop = nil; e->mq = nil; e->dev = nil;
    snprintf(e->err, sizeof(e->err), "no workq");
    return -27;
  }
  return 0;
}

static void q72o_hevc_on_gate(void *ctx, uint32_t seq, int accepted,
                              uint32_t left, uint32_t right, uint32_t sid,
                              uint64_t sNs, uint64_t cNs, int status);
static void q72o_hevc_on_vt(void *ctx, int eye, uint64_t pair_id,
                            int64_t pts_us, int is_key, uint32_t epoch,
                            const uint8_t *hvcc, size_t hvcc_len,
                            const uint8_t *au, size_t au_len, int vstatus);

// Ensure the sealed encoder with the real per-eye callback. Called with the
// adapter lock NOT held; publishes briefly. No partial session on failure.
static int q72o_hevc_ensure_enc(struct q72o_hevc *e) {
  if (e->enc) return 0;
  q72e_cfg_t cfg;
  memset(&cfg, 0, sizeof(cfg));
  cfg.raster = Q72E_RASTER_1792x1792;
  cfg.bitrate_mbps_per_eye = Q72O_HEVC_BITRATE_MBPS; // sealed floor 25
  cfg.fps = Q72O_HEVC_FPS;
  cfg.realtime_mode = 0;
  // Sibling staged source, referenced by PIN (no local copy).
  static char encMetal[1024];
  snprintf(encMetal, sizeof(encMetal), "%s",
      "/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup/four-actor-realism/source-profile/native-encode-bridge/metal_bgra_nv12_72b.metal");
  cfg.metal_lib_path = encMetal;
  q72e_t enc = NULL;
  int rc = q72e_create(&cfg, q72o_hevc_on_vt, e, &enc);
  if (rc != 0 || !enc) {
    snprintf(e->err, sizeof(e->err), "encoder create refused rc=%d (%s)",
             rc, q72e_last_error());
    return -30;
  }
  pthread_mutex_lock(&e->lock);
  e->enc = enc;
  pthread_mutex_unlock(&e->lock);
  return 0;
}

int q72o_hevc_submit(q72o_hevc_t e, void *iosurface, uint32_t seq,
                     void *ctx, q72o_hevc_cb cb) {
  if (!e || !iosurface || !cb || seq == 0) return -1;
  IOSurfaceRef surf = (IOSurfaceRef)iosurface;
  if (!q72g_composed_geometry_ok((int)IOSurfaceGetWidth(surf),
                                 (int)IOSurfaceGetHeight(surf))) return -2;
  @autoreleasepool {
    pthread_mutex_lock(&e->lock);
    if (e->bad) { pthread_mutex_unlock(&e->lock); return -100; }
    if (e->slot.used) { pthread_mutex_unlock(&e->lock); return 1; } // latest-only
    if (e->slot.seq == seq && seq != 0) { pthread_mutex_unlock(&e->lock); return 1; }
    int needHw = !e->hwReady;
    pthread_mutex_unlock(&e->lock);
    if (needHw) {
      int hr = q72o_hevc_ensure_hw(e);
      if (hr != 0) return hr;
      int er = q72o_hevc_ensure_enc(e);
      if (er != 0) return er;
      pthread_mutex_lock(&e->lock);
      e->hwReady = 1;
      pthread_mutex_unlock(&e->lock);
    }
    pthread_mutex_lock(&e->lock);
    if (e->bad) { pthread_mutex_unlock(&e->lock); return -100; }
    if (e->slot.used) { pthread_mutex_unlock(&e->lock); return 1; }
    e->slot.used = 1;
    e->slot.seq = seq;
    e->slot.ctx = ctx;
    e->slot.cb = cb;
    e->slot.surf = (IOSurfaceRef)CFRetain(surf); // gate+crop window retain
    e->slot.stampSubmitNs = q72o_hevc_now_ns();
    uint64_t nowUs = q72o_hevc_now_us();
    if (nowUs <= e->lastPtsUs) nowUs = e->lastPtsUs + 11111;
    e->lastPtsUs = nowUs;
    e->slot.pts = (int64_t)nowUs;
    e->slot.pair = (uint64_t)seq; // pair_id = pose_seq = seq
    e->slot.got[0] = e->slot.got[1] = 0;
    pthread_mutex_unlock(&e->lock);
    // Guard auth on the SAME composed surface (renderer markup first: stamps
    // were painted same-canvas same-task before this submit). No atlas CPU
    // map here; q72g retains its own reference for the validation window.
    int rc = q72g_submit(e->gate, surf, seq & Q72G_MASK12, Q72G_XOR_R,
                         e, q72o_hevc_on_gate);
    if (rc != 0) {
      pthread_mutex_lock(&e->lock);
      if (e->slot.used && e->slot.seq == seq) {
        if (e->slot.surf) CFRelease(e->slot.surf);
        q72o_slot_free_exak(&e->slot);
        memset(&e->slot, 0, sizeof(e->slot));
      }
      pthread_mutex_unlock(&e->lock);
      return rc; // 1 busy-cap or <0 fatal/geometry; nothing encoded
    }
    return 0;
  }
}

// Guard callback (Metal completion thread). Never blocks, never waits.
// Keys the actual 12-bit stamp verified for BOTH eyes against the slot's
// exact expectation; stale/mismatched gates retire the slot exactly once and
// encode nothing (no-guard indicator, distinct from a coded pair).
static void q72o_hevc_on_gate(void *ctx, uint32_t seq, int accepted,
                              uint32_t left, uint32_t right, uint32_t sid,
                              uint64_t sNs, uint64_t cNs, int status) {
  struct q72o_hevc *e = (struct q72o_hevc *)ctx;
  if (!e) return;
  (void)sNs; (void)sid;
  pthread_mutex_lock(&e->lock);
  if (!e->slot.used || (e->slot.seq & Q72G_MASK12) != (seq & Q72G_MASK12)) {
    pthread_mutex_unlock(&e->lock);
    return; // stale gate for a retired slot; touch nothing
  }
  uint32_t expL = e->slot.seq & Q72G_MASK12;
  uint32_t expR = (e->slot.seq ^ Q72G_XOR_R) & Q72G_MASK12;
  int bitsOk = (left == expL && right == expR);
  e->slot.gateReadyNs = cNs;
  e->slot.left = left; e->slot.right = right;
  if (!accepted || status != 0 || !bitsOk) {
    q72o_hevc_cb cb = e->slot.cb; void *cctx = e->slot.ctx;
    uint32_t sq = e->slot.seq, lf = e->slot.left, rt = e->slot.right;
    uint64_t sS = e->slot.stampSubmitNs, gR = e->slot.gateReadyNs;
    int64_t pts = e->slot.pts; uint64_t pair = e->slot.pair;
    if (e->slot.surf) CFRelease(e->slot.surf);
    q72o_slot_free_exak(&e->slot);
    memset(&e->slot, 0, sizeof(e->slot));
    pthread_mutex_unlock(&e->lock);
    if (cb) cb(cctx, sq, 0, lf, rt, sS, gR, 0, 0, 0, 0,
               pts, pair, 0, 0, 0, 0, 0, 0, 1);
    return;
  }
  // Accepted: hand the retained surface to the private serial crop queue.
  // The synchronous GPU wait below stays CONFINED to that queue; never the
  // renderer submitter nor a VT callback thread.
  struct q72o_hevc *ee = e;
  uint32_t mySeq = e->slot.seq;
  pthread_mutex_unlock(&e->lock);
  dispatch_async(e->workq, ^{
    @autoreleasepool {
      IOSurfaceRef atlas = NULL;
      pthread_mutex_lock(&ee->lock);
      if (!ee->slot.used || ee->slot.seq != mySeq || ee->bad) {
        pthread_mutex_unlock(&ee->lock);
        return;
      }
      atlas = (IOSurfaceRef)CFRetain(ee->slot.surf);
      pthread_mutex_unlock(&ee->lock);

      CVPixelBufferRef eyePx[2] = {NULL, NULL};
      int fail = 0;
      NSDictionary *attrs = @{(id)kCVPixelBufferIOSurfacePropertiesKey : @{}};
      for (int k = 0; k < 2 && !fail; k++) {
        if (CVPixelBufferCreate(NULL, Q72G_EYE_W, Q72G_EYE_H,
                                kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                                (__bridge CFDictionaryRef)attrs, &eyePx[k]) || !eyePx[k]) fail = -40 - k;
        else {
          CVBufferSetAttachment(eyePx[k], kCVImageBufferYCbCrMatrixKey,
                                kCVImageBufferYCbCrMatrix_ITU_R_709_2, kCVAttachmentMode_ShouldPropagate);
          CVBufferSetAttachment(eyePx[k], kCVImageBufferColorPrimariesKey,
                                kCVImageBufferColorPrimaries_ITU_R_709_2, kCVAttachmentMode_ShouldPropagate);
          CVBufferSetAttachment(eyePx[k], kCVImageBufferTransferFunctionKey,
                                kCVImageBufferTransferFunction_ITU_R_709_2, kCVAttachmentMode_ShouldPropagate);
        }
      }
      uint64_t pixelsReady = 0;
      if (!fail) {
        MTLTextureDescriptor *ad = [MTLTextureDescriptor
            texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                         width:Q72G_COMPOSED_W height:Q72G_COMPOSED_H mipmapped:NO];
        ad.usage = MTLTextureUsageShaderRead;
        id<MTLTexture> atlasTex = [ee->dev newTextureWithDescriptor:ad iosurface:atlas plane:0];
        if (!atlasTex || atlasTex.width != Q72G_COMPOSED_W || atlasTex.height != Q72G_COMPOSED_H) {
          fail = -44;
        } else {
          CVMetalTextureRef yT[2] = {NULL, NULL}, uvT[2] = {NULL, NULL};
          id<MTLTexture> yTex[2] = {nil, nil}, uvTex[2] = {nil, nil};
          for (int k = 0; k < 2 && !fail; k++) {
            if (CVMetalTextureCacheCreateTextureFromImage(NULL, ee->cache, eyePx[k], NULL,
                    MTLPixelFormatR8Unorm, Q72G_EYE_W, Q72G_EYE_H, 0, &yT[k])) fail = -45 - k;
            else if (CVMetalTextureCacheCreateTextureFromImage(NULL, ee->cache, eyePx[k], NULL,
                    MTLPixelFormatRG8Unorm, Q72G_EYE_W / 2, Q72G_EYE_H / 2, 1, &uvT[k])) fail = -47 - k;
            else {
              yTex[k] = CVMetalTextureGetTexture(yT[k]);
              uvTex[k] = CVMetalTextureGetTexture(uvT[k]);
              if (!yTex[k] || !uvTex[k]) fail = -49 - k;
            }
          }
          if (!fail) {
            id<MTLCommandBuffer> cmd = [ee->mq commandBuffer];
            id<MTLComputeCommandEncoder> enc = cmd ? [cmd computeCommandEncoder] : nil;
            if (!cmd || !enc) fail = -50;
            else {
              [enc setComputePipelineState:ee->crop];
              // Guard per-eye source origins: eye rows y=16..1807 only.
              // Stamps at guard rows y=4..11 / 1812..1819 are never sampled.
              const uint32_t origins[2][2] = {{0, Q72G_EYE_Y0}, {Q72G_EYE_W, Q72G_EYE_Y0}};
              MTLSize tg = MTLSizeMake(16, 16, 1);
              MTLSize grid = MTLSizeMake((Q72G_EYE_W + 15) / 16, (Q72G_EYE_H + 15) / 16, 1);
              for (int k = 0; k < 2; k++) {
                [enc setTexture:atlasTex atIndex:0];
                [enc setTexture:yTex[k] atIndex:1];
                [enc setTexture:uvTex[k] atIndex:2];
                [enc setBytes:origins[k] length:sizeof(origins[k]) atIndex:0];
                [enc dispatchThreadgroups:grid threadsPerThreadgroup:tg];
              }
              [enc endEncoding];
              [cmd commit];
              [cmd waitUntilCompleted]; // CONFINED to q72o.hevc.crop serial queue only
              if (cmd.status != MTLCommandBufferStatusCompleted) fail = -51;
              else pixelsReady = q72o_hevc_now_ns();
            }
          }
          for (int k = 0; k < 2; k++) {
            if (yT[k]) CFRelease(yT[k]);
            if (uvT[k]) CFRelease(uvT[k]);
          }
        }
      }
      if (atlas) CFRelease(atlas);

      pthread_mutex_lock(&ee->lock);
      if (!ee->slot.used || ee->slot.seq != mySeq) {
        pthread_mutex_unlock(&ee->lock);
        for (int k = 0; k < 2; k++) if (eyePx[k]) CVPixelBufferRelease(eyePx[k]);
        return;
      }
      if (fail) {
        q72o_hevc_cb cb = ee->slot.cb; void *cctx = ee->slot.ctx;
        uint32_t lf = ee->slot.left, rt = ee->slot.right;
        uint64_t sS = ee->slot.stampSubmitNs, gR = ee->slot.gateReadyNs;
        int64_t pts = ee->slot.pts; uint64_t pair = ee->slot.pair;
        if (!ee->bad) { ee->bad = 1; snprintf(ee->err, sizeof(ee->err), "crop failed %d", fail); }
        if (ee->slot.surf) CFRelease(ee->slot.surf);
        q72o_slot_free_exak(&ee->slot);
        memset(&ee->slot, 0, sizeof(ee->slot));
        pthread_mutex_unlock(&ee->lock);
        for (int k = 0; k < 2; k++) if (eyePx[k]) CVPixelBufferRelease(eyePx[k]);
        if (cb) cb(cctx, mySeq, 0, lf, rt, sS, gR, 0, 0, 0, 0, pts, pair, 0, 0, 0, 0, 0, 0, fail);
        return;
      }
      ee->slot.pixelsReadyNs = pixelsReady;
      ee->slot.vtSubmitNs = q72o_hevc_now_ns();
      uint64_t pair = ee->slot.pair;
      int64_t pts = ee->slot.pts;
      pthread_mutex_unlock(&ee->lock);
      // VT submit OUTSIDE the lock (q72e takes its own). Encoder retains the
      // pixel buffers in flight; release our refs right after.
      int rc = q72e_submit_nv12_pair(ee->enc, pair, pts, eyePx[0], eyePx[1]);
      for (int k = 0; k < 2; k++) if (eyePx[k]) CVPixelBufferRelease(eyePx[k]);
      if (rc != 0) {
        pthread_mutex_lock(&ee->lock);
        q72o_hevc_cb cb = NULL; void *cctx = NULL;
        uint32_t lf = 0, rt = 0; uint64_t sS = 0, gR = 0, pR = 0, vS = 0;
        int64_t ppts = 0; uint64_t ppair = 0;
        if (ee->slot.used && ee->slot.seq == mySeq) {
          cb = ee->slot.cb; cctx = ee->slot.ctx;
          lf = ee->slot.left; rt = ee->slot.right;
          sS = ee->slot.stampSubmitNs; gR = ee->slot.gateReadyNs;
          pR = ee->slot.pixelsReadyNs; vS = ee->slot.vtSubmitNs;
          ppts = ee->slot.pts; ppair = ee->slot.pair;
          if (rc < 0 && !ee->bad) { ee->bad = 1; snprintf(ee->err, sizeof(ee->err), "vt submit refused %d", rc); }
          if (ee->slot.surf) CFRelease(ee->slot.surf);
          q72o_slot_free_exak(&ee->slot);
          memset(&ee->slot, 0, sizeof(ee->slot));
        }
        pthread_mutex_unlock(&ee->lock);
        if (cb) cb(cctx, mySeq, 0, lf, rt, sS, gR, pR, vS, 0, 0, ppts, ppair, 0, 0, 0, 0, 0, 0, rc == 1 ? 11 : rc);
      }
      // rc==0: completion arrives via q72o_hevc_on_vt per eye (exactly once each).
    }
  });
}

// Write one Annex-B eye file for the armed EXAK pair. Runs on the completing
// VT thread, one-shot only (never the paced path, never the submitter).
// Returns 1 written within caps, 0 refused (caller keeps the coded pair
// valid; only the optical export is withheld).
static int q72o_write_exak_eye(struct q72o_hevc *e, uint32_t seq, int eye,
                               const uint8_t *hvcc, size_t hvcc_len,
                               const uint8_t *au, size_t au_len) {
  if (!hvcc || hvcc_len == 0 || !au || au_len == 0) return 0;
  if (hvcc_len > Q72O_HVCC_MAX || au_len > Q72O_AU_MAX) return 0;
  size_t cap = Q72O_EYE_FILE_MAX;
  uint8_t *buf = malloc(cap);
  if (!buf) return 0;
  size_t n = q72o_hvcc_au_to_annexb(hvcc, hvcc_len, au, au_len, buf, cap);
  int ok = 0;
  if (n > 0 && n <= Q72O_EYE_FILE_MAX) {
    char path[1152];
    int w = snprintf(path, sizeof(path), "%s/exak_%u_%c.h265",
                     e->exakDir, seq, eye == 0 ? 'L' : 'R');
    if (w > 0 && (size_t)w < sizeof(path)) {
      FILE *f = fopen(path, "wb");
      if (f) {
        ok = (fwrite(buf, 1, n, f) == n) ? 1 : 0;
        fclose(f);
      }
    }
  }
  // Scrub the conversion buffer before release (parameter sets are decoder
  // config, not secrets, but the buffer must not linger past the one-shot).
  memset(buf, 0, n > 0 ? n : cap);
  free(buf);
  return ok;
}

// VT-owned threads. Pair by pair_id (callback map keyed by pair); no order
// assumption (either eye first). The sealed slot holds at most one live pair.
// EXAK retention: for the armed seq only, malloc-copy the key-frame hvcC +
// AU per eye (capped); the one-shot Annex-B write happens when the second
// eye lands, still on the VT thread, before the user callback fires.
static void q72o_hevc_on_vt(void *ctx, int eye, uint64_t pair_id,
                            int64_t pts_us, int is_key, uint32_t epoch,
                            const uint8_t *hvcc, size_t hvcc_len,
                            const uint8_t *au, size_t au_len, int vstatus) {
  (void)pts_us; (void)epoch;
  struct q72o_hevc *e = (struct q72o_hevc *)ctx;
  if (!e || eye < 0 || eye > 1) return;
  pthread_mutex_lock(&e->lock);
  if (!e->slot.used || e->slot.pair != pair_id) {
    pthread_mutex_unlock(&e->lock);
    return; // unattributed/duplicate VT completion; touch nothing
  }
  if (e->slot.got[eye]) {
    pthread_mutex_unlock(&e->lock);
    return; // duplicate eye delivery; touch nothing
  }
  e->slot.got[eye] = 1;
  e->slot.bytes[eye] = (vstatus == 0 && au) ? au_len : 0;
  e->slot.key[eye] = is_key;
  e->slot.vtStatus[eye] = vstatus;
  e->slot.cbNs[eye] = q72o_hevc_now_ns();
  // Armed-EXAK one-shot retention (key frames only; copies are capped).
  int armed = (e->exakSeq != 0 && e->slot.seq == e->exakSeq);
  if (armed && vstatus == 0 && is_key && hvcc && hvcc_len > 0 && au && au_len > 0) {
    if (hvcc_len <= Q72O_HVCC_MAX && au_len <= Q72O_AU_MAX) {
      uint8_t *hc = malloc(hvcc_len);
      uint8_t *ac = malloc(au_len);
      if (hc && ac) {
        memcpy(hc, hvcc, hvcc_len);
        memcpy(ac, au, au_len);
        e->slot.xHvcc[eye] = hc;
        e->slot.xHvccLen[eye] = hvcc_len;
        e->slot.xAu[eye] = ac;
        e->slot.xAuLen[eye] = au_len;
      } else {
        if (hc) free(hc);
        if (ac) free(ac);
        e->slot.xCopyFail = 1;
      }
    } else {
      e->slot.xCopyFail = 1; // over cap: pair stays valid, export withheld
    }
  } else if (armed) {
    // Armed pair but this eye delivered no key payload (delta or failure):
    // the EXAK key-pair gate cannot pass; withhold export, keep pair valid
    // if both eyes still coded (runner fails the optical claim, not the run).
    e->slot.xCopyFail = 1;
  }
  if (!e->slot.got[0] || !e->slot.got[1]) { pthread_mutex_unlock(&e->lock); return; }
  // Stereo gate: both eyes of ONE pair, same pair_id/PTS echo required by
  // q72e. Validity = both coded with nonzero payloads.
  int ok = (e->slot.vtStatus[0] == 0 && e->slot.vtStatus[1] == 0 &&
            e->slot.bytes[0] > 0 && e->slot.bytes[1] > 0);
  int exakL = 0, exakR = 0;
  uint32_t seq = e->slot.seq;
  // Snapshot the EXAK payload pointers under the lock; the one-shot write
  // runs unlocked on this completing VT thread (no other thread can retire
  // this pair: both eye callbacks have landed and a new submit is refused
  // while the slot is live).
  const uint8_t *wHvcc[2] = {NULL, NULL};
  size_t wHvccLen[2] = {0, 0};
  const uint8_t *wAu[2] = {NULL, NULL};
  size_t wAuLen[2] = {0, 0};
  char wDir[1024];
  int doWrite = 0;
  if (ok && armed && !e->slot.xCopyFail &&
      e->slot.key[0] && e->slot.key[1] &&
      e->slot.xHvcc[0] && e->slot.xAu[0] &&
      e->slot.xHvcc[1] && e->slot.xAu[1]) {
    for (int k = 0; k < 2; k++) {
      wHvcc[k] = e->slot.xHvcc[k]; wHvccLen[k] = e->slot.xHvccLen[k];
      wAu[k] = e->slot.xAu[k]; wAuLen[k] = e->slot.xAuLen[k];
    }
    memcpy(wDir, e->exakDir, sizeof(wDir));
    doWrite = 1;
  }
  pthread_mutex_unlock(&e->lock);
  if (doWrite) {
    // One-shot Annex-B write on the completing VT thread (EXAK only).
    struct q72o_hevc tmp;
    memset(&tmp, 0, sizeof(tmp));
    memcpy(tmp.exakDir, wDir, sizeof(tmp.exakDir));
    exakL = q72o_write_exak_eye(&tmp, seq, 0, wHvcc[0], wHvccLen[0], wAu[0], wAuLen[0]);
    exakR = q72o_write_exak_eye(&tmp, seq, 1, wHvcc[1], wHvccLen[1], wAu[1], wAuLen[1]);
    memset(&tmp, 0, sizeof(tmp));
    memset(wDir, 0, sizeof(wDir));
  }
  pthread_mutex_lock(&e->lock);
  // Re-validate the slot survived the write (no retire path could have run:
  // documented above; fail-closed if it somehow did).
  if (!e->slot.used || e->slot.seq != seq) {
    pthread_mutex_unlock(&e->lock);
    return;
  }
  q72o_hevc_cb cb = e->slot.cb; void *cctx = e->slot.ctx;
  uint32_t sq = e->slot.seq, lf = e->slot.left, rt = e->slot.right;
  uint64_t sS = e->slot.stampSubmitNs, gR = e->slot.gateReadyNs,
           pR = e->slot.pixelsReadyNs, vS = e->slot.vtSubmitNs;
  uint64_t cL = e->slot.cbNs[0], cR = e->slot.cbNs[1];
  int64_t pts = e->slot.pts; uint64_t pair = e->slot.pair;
  size_t bL = e->slot.bytes[0], bR = e->slot.bytes[1];
  int kL = e->slot.key[0], kR = e->slot.key[1];
  int st = ok ? 0 : (e->slot.vtStatus[0] ? e->slot.vtStatus[0] : (e->slot.vtStatus[1] ? e->slot.vtStatus[1] : -60));
  if (e->slot.surf) CFRelease(e->slot.surf);
  q72o_slot_free_exak(&e->slot);
  memset(&e->slot, 0, sizeof(e->slot));
  pthread_mutex_unlock(&e->lock);
  if (cb) cb(cctx, sq, ok ? 1 : 0, lf, rt, sS, gR, pR, vS, cL, cR,
             pts, pair, bL, bR, kL, kR, exakL, exakR, st);
}
