// q72g_hevc.m — guard-crop -> sealed dual-VT adapter (Mac-only, own scope).
// One utility adapter, not a copy of the q72b runtime: gate = own
// q72g_guard.m (3584x1824, top-guard y=8, cap 1); crop = own
// q72g_crop_709.metal (atlas_to_nv12_72g, origins L(0,16) R(1792,16));
// encoder = sibling sealed q72e_dualvt (compiled from the bridge PIN path,
// 1792x1792, 25 Mbps floor, independent per-eye VT streams). q72b_bridge.m
// and q72s_async.m are NOT compiled here. Crop lands in NV12 (420v 709),
// never a CPU copy of the composed surface. No atlas CPU map, no submitter
// GPU wait (the single wait is CONFINED to the private serial crop queue),
// no callback-order reconstruction: the single slot is keyed by masked seq at
// the gate and by pair_id at VT delivery (either eye may finish first).
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#import <Metal/Metal.h>
#import <CoreVideo/CoreVideo.h>
#import <CoreVideo/CVMetalTextureCache.h>
#include <pthread.h>
#include <time.h>
#include <string.h>
#include <stdlib.h>
#include "q72g_guard.h"
#include "q72g_hevc.h"
#include "q72e_dualvt.h" // -I points at the sibling bridge dir (PIN, no copy)

typedef struct {
  int used;
  uint32_t seq;
  void *ctx;
  q72g_hevc_cb cb;
  IOSurfaceRef surf; // adapter-owned retain for the gate+crop window
  uint64_t stampSubmitNs;
  uint64_t gateReadyNs;
  uint64_t pixelsReadyNs;
  uint64_t vtSubmitNs;
  uint32_t left, right, sid;
  uint64_t pair;
  int64_t pts;
  int got[2];
  size_t bytes[2];
  int key[2];
  int vtStatus[2];
  uint64_t cbNs[2];
} q72g_hevc_slot_t;

struct q72g_hevc {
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
  q72g_hevc_slot_t slot; // sealed depth 1: six exact stim runs, not 90
  uint64_t lastPtsUs;
};

static uint64_t q72g_hevc_now_ns(void) {
  return clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
}
static uint64_t q72g_hevc_now_us(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000u + (uint64_t)ts.tv_nsec / 1000u;
}

int q72g_hevc_create(q72g_hevc_t *out) {
  if (!out) return -1;
  struct q72g_hevc *e = calloc(1, sizeof(*e));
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

void q72g_hevc_destroy(q72g_hevc_t e) {
  if (!e) return;
  pthread_mutex_lock(&e->lock);
  e->bad = 1;
  IOSurfaceRef s = e->slot.surf;
  e->slot.surf = NULL;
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

// Lazy HW bring-up: guard-crop pipeline (own q72g_crop_709.metal) + sealed
// encoder created once. CPU proof never calls this (no submit).
static int q72g_hevc_ensure_hw(struct q72g_hevc *e) {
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
  e->workq = dispatch_queue_create("q72g.hevc.crop", DISPATCH_QUEUE_SERIAL);
  if (!e->workq) {
    if (e->cache) CFRelease(e->cache);
    e->crop = nil; e->mq = nil; e->dev = nil;
    snprintf(e->err, sizeof(e->err), "no workq");
    return -27;
  }
  return 0;
}

static void q72g_hevc_on_gate(void *ctx, uint32_t seq, int accepted,
                              uint32_t left, uint32_t right, uint32_t sid,
                              uint64_t sNs, uint64_t cNs, int status);
static void q72g_hevc_on_vt(void *ctx, int eye, uint64_t pair_id,
                            int64_t pts_us, int is_key, uint32_t epoch,
                            const uint8_t *hvcc, size_t hvcc_len,
                            const uint8_t *au, size_t au_len, int vstatus);

// Ensure the sealed encoder with the real per-eye callback. Called with the
// adapter lock NOT held; publishes briefly. No partial session on failure.
static int q72g_hevc_ensure_enc(struct q72g_hevc *e) {
  if (e->enc) return 0;
  q72e_cfg_t cfg;
  memset(&cfg, 0, sizeof(cfg));
  cfg.raster = Q72E_RASTER_1792x1792;
  cfg.bitrate_mbps_per_eye = Q72G_HEVC_BITRATE_MBPS; // sealed floor 25
  cfg.fps = Q72G_HEVC_FPS;
  cfg.realtime_mode = 0;
  // Sibling staged source, referenced by PIN (no local copy).
  static char encMetal[1024];
  snprintf(encMetal, sizeof(encMetal), "%s",
      "/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup/four-actor-realism/source-profile/native-encode-bridge/metal_bgra_nv12_72b.metal");
  cfg.metal_lib_path = encMetal;
  q72e_t enc = NULL;
  int rc = q72e_create(&cfg, q72g_hevc_on_vt, e, &enc);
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

int q72g_hevc_submit(q72g_hevc_t e, void *iosurface, uint32_t seq,
                     void *ctx, q72g_hevc_cb cb) {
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
      int hr = q72g_hevc_ensure_hw(e);
      if (hr != 0) return hr;
      int er = q72g_hevc_ensure_enc(e);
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
    e->slot.stampSubmitNs = q72g_hevc_now_ns();
    uint64_t nowUs = q72g_hevc_now_us();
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
                         e, q72g_hevc_on_gate);
    if (rc != 0) {
      pthread_mutex_lock(&e->lock);
      if (e->slot.used && e->slot.seq == seq) {
        if (e->slot.surf) CFRelease(e->slot.surf);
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
static void q72g_hevc_on_gate(void *ctx, uint32_t seq, int accepted,
                              uint32_t left, uint32_t right, uint32_t sid,
                              uint64_t sNs, uint64_t cNs, int status) {
  struct q72g_hevc *e = (struct q72g_hevc *)ctx;
  if (!e) return;
  (void)sNs;
  pthread_mutex_lock(&e->lock);
  if (!e->slot.used || (e->slot.seq & Q72G_MASK12) != (seq & Q72G_MASK12)) {
    pthread_mutex_unlock(&e->lock);
    return; // stale gate for a retired slot; touch nothing
  }
  uint32_t expL = e->slot.seq & Q72G_MASK12;
  uint32_t expR = (e->slot.seq ^ Q72G_XOR_R) & Q72G_MASK12;
  int bitsOk = (left == expL && right == expR);
  e->slot.gateReadyNs = cNs;
  e->slot.left = left; e->slot.right = right; e->slot.sid = sid;
  if (!accepted || status != 0 || !bitsOk) {
    q72g_hevc_cb cb = e->slot.cb; void *cctx = e->slot.ctx;
    uint32_t sq = e->slot.seq, lf = e->slot.left, rt = e->slot.right, sd = e->slot.sid;
    uint64_t sS = e->slot.stampSubmitNs, gR = e->slot.gateReadyNs;
    int64_t pts = e->slot.pts; uint64_t pair = e->slot.pair;
    if (e->slot.surf) CFRelease(e->slot.surf);
    memset(&e->slot, 0, sizeof(e->slot));
    pthread_mutex_unlock(&e->lock);
    if (cb) cb(cctx, sq, 0, lf, rt, sd, sS, gR, 0, 0, 0, 0,
               pts, pair, 0, 0, 0, 0, 1);
    return;
  }
  // Accepted: hand the retained surface to the private serial crop queue.
  // The synchronous GPU wait below stays CONFINED to that queue; never the
  // renderer submitter nor a VT callback thread.
  struct q72g_hevc *ee = e;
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
              [cmd waitUntilCompleted]; // CONFINED to q72g.hevc.crop serial queue only
              if (cmd.status != MTLCommandBufferStatusCompleted) fail = -51;
              else pixelsReady = q72g_hevc_now_ns();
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
        q72g_hevc_cb cb = ee->slot.cb; void *cctx = ee->slot.ctx;
        uint32_t lf = ee->slot.left, rt = ee->slot.right, sd = ee->slot.sid;
        uint64_t sS = ee->slot.stampSubmitNs, gR = ee->slot.gateReadyNs;
        int64_t pts = ee->slot.pts; uint64_t pair = ee->slot.pair;
        if (!ee->bad) { ee->bad = 1; snprintf(ee->err, sizeof(ee->err), "crop failed %d", fail); }
        if (ee->slot.surf) CFRelease(ee->slot.surf);
        memset(&ee->slot, 0, sizeof(ee->slot));
        pthread_mutex_unlock(&ee->lock);
        for (int k = 0; k < 2; k++) if (eyePx[k]) CVPixelBufferRelease(eyePx[k]);
        if (cb) cb(cctx, mySeq, 0, lf, rt, sd, sS, gR, 0, 0, 0, 0, pts, pair, 0, 0, 0, 0, fail);
        return;
      }
      ee->slot.pixelsReadyNs = pixelsReady;
      ee->slot.vtSubmitNs = q72g_hevc_now_ns();
      uint64_t pair = ee->slot.pair;
      int64_t pts = ee->slot.pts;
      pthread_mutex_unlock(&ee->lock);
      // VT submit OUTSIDE the lock (q72e takes its own). Encoder retains the
      // pixel buffers in flight; release our refs right after.
      int rc = q72e_submit_nv12_pair(ee->enc, pair, pts, eyePx[0], eyePx[1]);
      for (int k = 0; k < 2; k++) if (eyePx[k]) CVPixelBufferRelease(eyePx[k]);
      if (rc != 0) {
        pthread_mutex_lock(&ee->lock);
        q72g_hevc_cb cb = NULL; void *cctx = NULL;
        uint32_t lf = 0, rt = 0, sd = 0; uint64_t sS = 0, gR = 0, pR = 0, vS = 0;
        int64_t ppts = 0; uint64_t ppair = 0;
        if (ee->slot.used && ee->slot.seq == mySeq) {
          cb = ee->slot.cb; cctx = ee->slot.ctx;
          lf = ee->slot.left; rt = ee->slot.right; sd = ee->slot.sid;
          sS = ee->slot.stampSubmitNs; gR = ee->slot.gateReadyNs;
          pR = ee->slot.pixelsReadyNs; vS = ee->slot.vtSubmitNs;
          ppts = ee->slot.pts; ppair = ee->slot.pair;
          if (rc < 0 && !ee->bad) { ee->bad = 1; snprintf(ee->err, sizeof(ee->err), "vt submit refused %d", rc); }
          if (ee->slot.surf) CFRelease(ee->slot.surf);
          memset(&ee->slot, 0, sizeof(ee->slot));
        }
        pthread_mutex_unlock(&ee->lock);
        if (cb) cb(cctx, mySeq, 0, lf, rt, sd, sS, gR, pR, vS, 0, 0, ppts, ppair, 0, 0, 0, 0, rc == 1 ? 11 : rc);
      }
      // rc==0: completion arrives via q72g_hevc_on_vt per eye (exactly once each).
    }
  });
}

// VT-owned threads. Pair by pair_id (callback map keyed by pair); no order
// assumption (either eye first). The sealed slot holds at most one live pair.
static void q72g_hevc_on_vt(void *ctx, int eye, uint64_t pair_id,
                            int64_t pts_us, int is_key, uint32_t epoch,
                            const uint8_t *hvcc, size_t hvcc_len,
                            const uint8_t *au, size_t au_len, int vstatus) {
  (void)pts_us; (void)epoch; (void)hvcc; (void)hvcc_len;
  struct q72g_hevc *e = (struct q72g_hevc *)ctx;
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
  e->slot.cbNs[eye] = q72g_hevc_now_ns();
  if (!e->slot.got[0] || !e->slot.got[1]) { pthread_mutex_unlock(&e->lock); return; }
  // Stereo gate: both eyes of ONE pair, same pair_id/PTS echo required by
  // q72e. Validity = both coded with nonzero payloads.
  int ok = (e->slot.vtStatus[0] == 0 && e->slot.vtStatus[1] == 0 &&
            e->slot.bytes[0] > 0 && e->slot.bytes[1] > 0);
  q72g_hevc_cb cb = e->slot.cb; void *cctx = e->slot.ctx;
  uint32_t sq = e->slot.seq, lf = e->slot.left, rt = e->slot.right, sd = e->slot.sid;
  uint64_t sS = e->slot.stampSubmitNs, gR = e->slot.gateReadyNs,
           pR = e->slot.pixelsReadyNs, vS = e->slot.vtSubmitNs;
  uint64_t cL = e->slot.cbNs[0], cR = e->slot.cbNs[1];
  int64_t pts = e->slot.pts; uint64_t pair = e->slot.pair;
  size_t bL = e->slot.bytes[0], bR = e->slot.bytes[1];
  int kL = e->slot.key[0], kR = e->slot.key[1];
  int st = ok ? 0 : (e->slot.vtStatus[0] ? e->slot.vtStatus[0] : (e->slot.vtStatus[1] ? e->slot.vtStatus[1] : -60));
  if (e->slot.surf) CFRelease(e->slot.surf);
  memset(&e->slot, 0, sizeof(e->slot));
  pthread_mutex_unlock(&e->lock);
  if (cb) cb(cctx, sq, ok ? 1 : 0, lf, rt, sd, sS, gR, pR, vS, cL, cR,
             pts, pair, bL, bR, kL, kR, st);
}
