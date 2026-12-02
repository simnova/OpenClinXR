// q72b_bridge.m — Lane 72B source->encoder bridge (Mac-only).
// Bounded in-flight book (depth 1 sealed default, 2 paced candidate):
// q72s stamp auth (exact 3584x1792 atlas) -> private serial crop
// (atlas_to_nv12_72s straight crop, DIAGNOSTIC markers included) -> sealed
// q72e dual HW HEVC (1792x1792, 25 Mbps floor). No atlas CPU map, no
// submitter-thread GPU wait, no callback-order reconstruction.
// Admission is per-book latest-only BEFORE any GPU work: when every slot is
// held the pair drops with 1 (offer the next pair). Depth1 cannot hold a 90
// request rate (warmed ~18ms/pair); the admissible coarse adjustment is
// drop-busy + offer-next, never queue. Stamp/slot/PTS preserved at any
// depth: pair_id = pose_seq = seq, PTS strictly monotonic host us.
// Gate lookup keys the actual 12-bit stamp verified for BOTH eyes; VT
// results pair by pair_id only (either eye may finish first, never paired
// by arrival order). Each slot retains its own surface until its conversion
// output; eye pixel buffers are encoder-retained at submit, released here.
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#import <Metal/Metal.h>
#import <CoreVideo/CoreVideo.h>
#import <CoreVideo/CVMetalTextureCache.h>
#include <pthread.h>
#include <time.h>
#include <string.h>
#include <stdlib.h>
#include "q72b_bridge.h"
#include "q72s_async.h"
#include "q72e_dualvt.h"

typedef struct {
  int used;
  uint32_t seq;
  void *ctx;
  q72b_cb cb;
  IOSurfaceRef surf; // bridge-owned retain for the crop window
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
} q72b_pend_t;

struct q72b {
  q72s_t stamp;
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
  q72b_pend_t slots[Q72B_MAX_INFLIGHT];
  int maxInflight; // 1 default sealed, 2 paced candidate
  uint64_t lastPtsUs;
};

static uint64_t q72b_now_ns(void) {
  return clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
}
static uint64_t q72b_now_us(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000u + (uint64_t)ts.tv_nsec / 1000u;
}

int q72b_create(q72b_t *out) {
  if (!out) return -1;
  struct q72b *e = calloc(1, sizeof(*e));
  if (!e) return -2;
  pthread_mutex_init(&e->lock, NULL);
  e->maxInflight = Q72B_DEFAULT_INFLIGHT;
  if (q72s_create(&e->stamp) != 0 || !e->stamp) {
    pthread_mutex_destroy(&e->lock);
    free(e);
    return -3;
  }
  *out = e;
  return 0;
}

int q72b_set_max_inflight(q72b_t e, int n) {
  if (!e) return -1;
  if (!q72b_depth_ok(n)) return -1;
  pthread_mutex_lock(&e->lock);
  if (e->bad) { pthread_mutex_unlock(&e->lock); return -100; }
  q72e_t enc = e->enc;
  e->maxInflight = n;
  pthread_mutex_unlock(&e->lock);
  if (enc) {
    int rc = q72e_set_max_inflight(enc, n);
    if (rc != 0) return rc;
  }
  return 0;
}

int q72b_get_max_inflight(q72b_t e) {
  if (!e) return Q72B_DEFAULT_INFLIGHT;
  pthread_mutex_lock(&e->lock);
  int n = e->maxInflight;
  if (n != 1 && n != 2) n = Q72B_DEFAULT_INFLIGHT;
  pthread_mutex_unlock(&e->lock);
  return n;
}

void q72b_destroy(q72b_t e) {
  if (!e) return;
  pthread_mutex_lock(&e->lock);
  e->bad = 1;
  q72b_pend_t copy[Q72B_MAX_INFLIGHT];
  memcpy(copy, e->slots, sizeof(copy));
  memset(e->slots, 0, sizeof(e->slots));
  pthread_mutex_unlock(&e->lock);
  for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {
    if (copy[i].surf) CFRelease(copy[i].surf);
  }
  if (e->stamp) q72s_destroy(e->stamp);
  if (e->enc) q72e_destroy(e->enc);
  if (e->workq) { dispatch_sync(e->workq, ^{ }); e->workq = nil; }
  if (e->cache) CFRelease(e->cache);
  e->crop = nil; e->mq = nil; e->dev = nil;
  pthread_mutex_destroy(&e->lock);
  free(e);
}

// Lazy HW bring-up: Metal crop pipeline (staged q72s_crop_709.metal) +
// sealed encoder constructed ONCE. CPU proof never calls this (no submit).
static int q72b_ensure_hw(struct q72b *e) {
  if (e->hwReady && e->dev && e->workq && e->crop) return 0;
  if (e->dev && e->workq && e->crop && e->cache) return 0; // half-ready reuse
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
  NSString *mp = [self stringByAppendingPathComponent:@"q72s_crop_709.metal"];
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
  id<MTLFunction> fn = [lib newFunctionWithName:@"atlas_to_nv12_72s"];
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
  e->workq = dispatch_queue_create("q72b.crop", DISPATCH_QUEUE_SERIAL);
  if (!e->workq) {
    if (e->cache) CFRelease(e->cache);
    e->crop = nil; e->mq = nil; e->dev = nil;
    snprintf(e->err, sizeof(e->err), "no workq");
    return -27;
  }
  // Sealed encoder is created separately in q72b_ensure_enc_locked with the
  // real per-eye VT callback (q72e requires non-NULL cb). Nothing here
  // touches VT, so a Metal-only failure never leaves a partial session.
  return 0;
}

// Forward declarations.
static void q72b_on_gate(void *ctx, uint32_t seq, int accepted, uint32_t left,
                          uint32_t right, uint32_t sid, uint64_t sNs, uint64_t cNs, int status);
static void q72b_on_vt(void *ctx, int eye, uint64_t pair_id, int64_t pts_us,
                        int is_key, uint32_t epoch, const uint8_t *hvcc, size_t hvcc_len,
                        const uint8_t *au, size_t au_len, int vstatus);

// Ensure encoder with the real per-eye callback. Called with bridge lock
// NOT held on entry; takes it briefly to publish. Applies pinned depth.
static int q72b_ensure_enc_locked(struct q72b *e) {
  if (e->enc) return 0;
  q72e_cfg_t cfg;
  memset(&cfg, 0, sizeof(cfg));
  cfg.raster = Q72E_RASTER_1792x1792;
  cfg.bitrate_mbps_per_eye = Q72B_BITRATE_MBPS;
  cfg.fps = Q72B_FPS;
  cfg.realtime_mode = 0;
  NSString *self = [[NSString stringWithUTF8String:__FILE__] stringByDeletingLastPathComponent];
  NSString *encMetal = [self stringByAppendingPathComponent:@"metal_bgra_nv12_72b.metal"];
  char encBuf[1024];
  snprintf(encBuf, sizeof(encBuf), "%s", [encMetal UTF8String]);
  cfg.metal_lib_path = encBuf;
  q72e_t enc = NULL;
  int rc = q72e_create(&cfg, q72b_on_vt, e, &enc);
  if (rc != 0 || !enc) {
    snprintf(e->err, sizeof(e->err), "encoder create refused rc=%d (%s)",
             rc, q72e_last_error());
    return -30;
  }
  // Apply pinned bridge depth to the fresh session (1 default, 2 candidate).
  int depth = 0;
  pthread_mutex_lock(&e->lock);
  depth = e->maxInflight;
  if (depth != 1 && depth != 2) depth = Q72B_DEFAULT_INFLIGHT;
  pthread_mutex_unlock(&e->lock);
  if (depth == 2) {
    int sr = q72e_set_max_inflight(enc, 2);
    if (sr != 0) {
      q72e_destroy(enc);
      snprintf(e->err, sizeof(e->err), "encoder depth2 refused rc=%d", sr);
      return -31;
    }
  }
  pthread_mutex_lock(&e->lock);
  e->enc = enc;
  pthread_mutex_unlock(&e->lock);
  return 0;
}

int q72b_submit_atlas(q72b_t e, void *iosurface, uint32_t seq, void *ctx, q72b_cb cb) {
  if (!e || !iosurface || !cb || seq == 0) return -1;
  IOSurfaceRef surf = (IOSurfaceRef)iosurface;
  if (!q72b_geometry_ok((int)IOSurfaceGetWidth(surf), (int)IOSurfaceGetHeight(surf))) return -2;
  @autoreleasepool {
    pthread_mutex_lock(&e->lock);
    if (e->bad) { pthread_mutex_unlock(&e->lock); return -100; }
    int used = 0;
    for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) if (e->slots[i].used) used++;
    int depth = e->maxInflight;
    if (depth != 1 && depth != 2) depth = Q72B_DEFAULT_INFLIGHT;
    if (used >= depth) { pthread_mutex_unlock(&e->lock); return 1; } // backpressure: offer next
    // Unambiguous pair_id: refuse a duplicate live seq (masked or full) so
    // gate/VT lookups stay one-to-one at any depth.
    for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {
      if (e->slots[i].used && e->slots[i].seq == seq) {
        pthread_mutex_unlock(&e->lock);
        return 1;
      }
    }
    int idx = -1;
    for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {
      if (!e->slots[i].used) { idx = i; break; }
    }
    if (idx < 0) { pthread_mutex_unlock(&e->lock); return 1; }
    int needHw = !e->hwReady;
    pthread_mutex_unlock(&e->lock);
    if (needHw) {
      // Lazy HW (fail closed, no partial session): device/crop + encoder once.
      int hr = q72b_ensure_hw(e);
      if (hr != 0) return hr;
      int er = q72b_ensure_enc_locked(e);
      if (er != 0) return er;
      pthread_mutex_lock(&e->lock);
      e->hwReady = 1;
      pthread_mutex_unlock(&e->lock);
      // Re-check under fresh depth: another submitter may have filled book.
      pthread_mutex_lock(&e->lock);
      if (e->bad) { pthread_mutex_unlock(&e->lock); return -100; }
      int used2 = 0;
      for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) if (e->slots[i].used) used2++;
      int depth2 = e->maxInflight;
      if (depth2 != 1 && depth2 != 2) depth2 = Q72B_DEFAULT_INFLIGHT;
      if (used2 >= depth2) { pthread_mutex_unlock(&e->lock); return 1; }
      for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {
        if (e->slots[i].used && e->slots[i].seq == seq) {
          pthread_mutex_unlock(&e->lock);
          return 1;
        }
      }
      idx = -1;
      for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {
        if (!e->slots[i].used) { idx = i; break; }
      }
      if (idx < 0) { pthread_mutex_unlock(&e->lock); return 1; }
      // Reserve the slot BEFORE any GPU work.
      e->slots[idx].used = 1;
      e->slots[idx].seq = seq;
      e->slots[idx].ctx = ctx;
      e->slots[idx].cb = cb;
      e->slots[idx].surf = (IOSurfaceRef)CFRetain(surf); // crop window retain
      e->slots[idx].stampSubmitNs = q72b_now_ns();
      uint64_t nowUs = q72b_now_us();
      if (nowUs <= e->lastPtsUs) nowUs = e->lastPtsUs + 11111;
      e->lastPtsUs = nowUs;
      e->slots[idx].pts = (int64_t)nowUs;
      e->slots[idx].pair = (uint64_t)seq; // pair_id = pose_seq = seq (unambiguous)
      e->slots[idx].got[0] = e->slots[idx].got[1] = 0;
      pthread_mutex_unlock(&e->lock);
    } else {
      pthread_mutex_lock(&e->lock);
      if (e->bad) { pthread_mutex_unlock(&e->lock); return -100; }
      // Re-validate book under lock (depth may have changed).
      int used3 = 0;
      for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) if (e->slots[i].used) used3++;
      int depth3 = e->maxInflight;
      if (depth3 != 1 && depth3 != 2) depth3 = Q72B_DEFAULT_INFLIGHT;
      if (used3 >= depth3) { pthread_mutex_unlock(&e->lock); return 1; }
      for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {
        if (e->slots[i].used && e->slots[i].seq == seq) {
          pthread_mutex_unlock(&e->lock);
          return 1;
        }
      }
      idx = -1;
      for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {
        if (!e->slots[i].used) { idx = i; break; }
      }
      if (idx < 0) { pthread_mutex_unlock(&e->lock); return 1; }
      e->slots[idx].used = 1;
      e->slots[idx].seq = seq;
      e->slots[idx].ctx = ctx;
      e->slots[idx].cb = cb;
      e->slots[idx].surf = (IOSurfaceRef)CFRetain(surf); // crop window retain
      e->slots[idx].stampSubmitNs = q72b_now_ns();
      uint64_t nowUs = q72b_now_us();
      if (nowUs <= e->lastPtsUs) nowUs = e->lastPtsUs + 11111;
      e->lastPtsUs = nowUs;
      e->slots[idx].pts = (int64_t)nowUs;
      e->slots[idx].pair = (uint64_t)seq; // pair_id = pose_seq = seq (unambiguous)
      e->slots[idx].got[0] = e->slots[idx].got[1] = 0;
      pthread_mutex_unlock(&e->lock);
    }
    // Authenticated-surface gate: q72s retains its own reference and
    // validates on a Metal completion thread. No atlas CPU map here.
    int rc = q72s_submit(e->stamp, surf, seq & Q72B_MASK12, Q72B_XOR_R, e, q72b_on_gate);
    if (rc != 0) {
      pthread_mutex_lock(&e->lock);
      for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {
        if (e->slots[i].used && e->slots[i].seq == seq) {
          if (e->slots[i].surf) CFRelease(e->slots[i].surf);
          memset(&e->slots[i], 0, sizeof(e->slots[i]));
          break;
        }
      }
      pthread_mutex_unlock(&e->lock);
      return rc; // 1 busy-cap or <0 fatal/geometry; nothing encoded
    }
    return 0;
  }
}

// q72s gate callback (Metal completion thread). Never blocks, never waits.
// Keys the actual 12-bit stamp verified for BOTH eyes against the slot's
// expectation; stale/mismatched gates retire exactly one slot, never touch
// a sibling slot at depth 2.
static void q72b_on_gate(void *ctx, uint32_t seq, int accepted, uint32_t left,
                         uint32_t right, uint32_t sid, uint64_t sNs, uint64_t cNs, int status) {
  struct q72b *e = (struct q72b *)ctx;
  if (!e) return;
  uint32_t want = seq & Q72B_MASK12;
  pthread_mutex_lock(&e->lock);
  int idx = -1;
  for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {
    if (e->slots[i].used && (e->slots[i].seq & Q72B_MASK12) == want) {
      idx = i;
      break;
    }
  }
  if (idx < 0) {
    pthread_mutex_unlock(&e->lock);
    return; // stale gate for an already-retired slot; touch nothing
  }
  q72b_pend_t *p = &e->slots[idx];
  // Both-eyes verification: the decoded bits must equal this slot's exact
  // expectation, not merely q72s's accepted flag for the echoed seq.
  uint32_t expL = q72b_exp_left(p->seq);
  uint32_t expR = q72b_exp_right(p->seq);
  int bitsOk = (left == expL && right == expR);
  p->gateReadyNs = cNs;
  p->left = left; p->right = right; p->sid = sid;
  (void)sNs;
  if (!accepted || status != 0 || !bitsOk) {
    // Stale/mismatch: nothing encoded. Terminal exactly once for this slot.
    q72b_cb cb = p->cb; void *cctx = p->ctx;
    uint32_t sq = p->seq, lf = p->left, rt = p->right, sd = p->sid;
    uint64_t sSubmit = p->stampSubmitNs, gReady = p->gateReadyNs;
    int64_t pts = p->pts; uint64_t pair = p->pair;
    if (p->surf) CFRelease(p->surf);
    memset(p, 0, sizeof(*p));
    pthread_mutex_unlock(&e->lock);
    if (cb) cb(cctx, sq, 0, lf, rt, sd, sSubmit, gReady, 0, 0, 0, 0,
               pts, pair, 0, 0, 0, 0, 1);
    return;
  }
  // Accepted: hand the retained surface to the private serial crop queue.
  // The synchronous GPU wait below stays CONFINED to that queue (mirrors the
  // q72e_bgra_work precedent); never the submitter nor a VT callback thread.
  struct q72b *ee = e;
  int myIdx = idx;
  uint32_t mySeq = p->seq;
  pthread_mutex_unlock(&e->lock);
  dispatch_async(e->workq, ^{
    @autoreleasepool {
      IOSurfaceRef atlas = NULL;
      uint32_t sq = 0;
      pthread_mutex_lock(&ee->lock);
      if (myIdx < 0 || myIdx >= Q72B_MAX_INFLIGHT ||
          !ee->slots[myIdx].used || (ee->slots[myIdx].seq & Q72B_MASK12) != want ||
          ee->slots[myIdx].seq != mySeq || ee->bad) {
        pthread_mutex_unlock(&ee->lock);
        return;
      }
      atlas = (IOSurfaceRef)CFRetain(ee->slots[myIdx].surf);
      sq = ee->slots[myIdx].seq;
      pthread_mutex_unlock(&ee->lock);

      CVPixelBufferRef eyePx[2] = {NULL, NULL};
      int fail = 0;
      NSDictionary *attrs = @{(id)kCVPixelBufferIOSurfacePropertiesKey : @{}};
      for (int k = 0; k < 2 && !fail; k++) {
        if (CVPixelBufferCreate(NULL, Q72B_EYE_W, Q72B_EYE_H,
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
                                         width:Q72B_ATLAS_W height:Q72B_ATLAS_H mipmapped:NO];
        ad.usage = MTLTextureUsageShaderRead;
        id<MTLTexture> atlasTex = [ee->dev newTextureWithDescriptor:ad iosurface:atlas plane:0];
        if (!atlasTex || atlasTex.width != Q72B_ATLAS_W || atlasTex.height != Q72B_ATLAS_H) {
          fail = -44;
        } else {
          CVMetalTextureRef yT[2] = {NULL, NULL}, uvT[2] = {NULL, NULL};
          id<MTLTexture> yTex[2] = {nil, nil}, uvTex[2] = {nil, nil};
          for (int k = 0; k < 2 && !fail; k++) {
            if (CVMetalTextureCacheCreateTextureFromImage(NULL, ee->cache, eyePx[k], NULL,
                    MTLPixelFormatR8Unorm, Q72B_EYE_W, Q72B_EYE_H, 0, &yT[k])) fail = -45 - k;
            else if (CVMetalTextureCacheCreateTextureFromImage(NULL, ee->cache, eyePx[k], NULL,
                    MTLPixelFormatRG8Unorm, Q72B_EYE_W / 2, Q72B_EYE_H / 2, 1, &uvT[k])) fail = -47 - k;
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
              const uint32_t origins[2][2] = {{0, 0}, {Q72B_EYE_W, 0}};
              MTLSize tg = MTLSizeMake(16, 16, 1);
              MTLSize grid = MTLSizeMake((Q72B_EYE_W + 15) / 16, (Q72B_EYE_H + 15) / 16, 1);
              for (int k = 0; k < 2; k++) {
                [enc setTexture:atlasTex atIndex:0];
                [enc setTexture:yTex[k] atIndex:1];
                [enc setTexture:uvTex[k] atIndex:2];
                [enc setBytes:origins[k] length:sizeof(origins[k]) atIndex:0];
                [enc dispatchThreadgroups:grid threadsPerThreadgroup:tg];
              }
              [enc endEncoding];
              [cmd commit];
              [cmd waitUntilCompleted]; // CONFINED to q72b.crop serial queue only
              if (cmd.status != MTLCommandBufferStatusCompleted) fail = -51;
              else pixelsReady = q72b_now_ns();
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
      if (myIdx < 0 || myIdx >= Q72B_MAX_INFLIGHT ||
          !ee->slots[myIdx].used || ee->slots[myIdx].seq != sq) {
        // Slot retired while cropping (destroy path); drop buffers.
        pthread_mutex_unlock(&ee->lock);
        for (int k = 0; k < 2; k++) if (eyePx[k]) CVPixelBufferRelease(eyePx[k]);
        return;
      }
      if (fail) {
        q72b_cb cb = ee->slots[myIdx].cb; void *cctx = ee->slots[myIdx].ctx;
        uint32_t lf = ee->slots[myIdx].left, rt = ee->slots[myIdx].right, sd = ee->slots[myIdx].sid;
        uint64_t sS = ee->slots[myIdx].stampSubmitNs, gR = ee->slots[myIdx].gateReadyNs;
        int64_t pts = ee->slots[myIdx].pts; uint64_t pair = ee->slots[myIdx].pair;
        if (!ee->bad) { ee->bad = 1; snprintf(ee->err, sizeof(ee->err), "crop failed %d", fail); }
        if (ee->slots[myIdx].surf) CFRelease(ee->slots[myIdx].surf);
        memset(&ee->slots[myIdx], 0, sizeof(ee->slots[myIdx]));
        pthread_mutex_unlock(&ee->lock);
        for (int k = 0; k < 2; k++) if (eyePx[k]) CVPixelBufferRelease(eyePx[k]);
        if (cb) cb(cctx, sq, 0, lf, rt, sd, sS, gR, 0, 0, 0, 0, pts, pair, 0, 0, 0, 0, fail);
        return;
      }
      ee->slots[myIdx].pixelsReadyNs = pixelsReady;
      ee->slots[myIdx].vtSubmitNs = q72b_now_ns();
      uint64_t pair = ee->slots[myIdx].pair;
      int64_t pts = ee->slots[myIdx].pts;
      pthread_mutex_unlock(&ee->lock);
      // VT submit OUTSIDE the lock (q72e takes its own). Encoder retains
      // the pixel buffers in flight; release our refs right after.
      int rc = q72e_submit_nv12_pair(ee->enc, pair, pts, eyePx[0], eyePx[1]);
      for (int k = 0; k < 2; k++) if (eyePx[k]) CVPixelBufferRelease(eyePx[k]);
      if (rc != 0) {
        pthread_mutex_lock(&ee->lock);
        q72b_cb cb = NULL; void *cctx = NULL;
        uint32_t lf = 0, rt = 0, sd = 0; uint64_t sS = 0, gR = 0, pR = 0, vS = 0;
        int64_t ppts = 0; uint64_t ppair = 0;
        if (myIdx >= 0 && myIdx < Q72B_MAX_INFLIGHT &&
            ee->slots[myIdx].used && ee->slots[myIdx].seq == sq) {
          cb = ee->slots[myIdx].cb; cctx = ee->slots[myIdx].ctx;
          lf = ee->slots[myIdx].left; rt = ee->slots[myIdx].right; sd = ee->slots[myIdx].sid;
          sS = ee->slots[myIdx].stampSubmitNs; gR = ee->slots[myIdx].gateReadyNs;
          pR = ee->slots[myIdx].pixelsReadyNs; vS = ee->slots[myIdx].vtSubmitNs;
          ppts = ee->slots[myIdx].pts; ppair = ee->slots[myIdx].pair;
          if (rc < 0 && !ee->bad) { ee->bad = 1; snprintf(ee->err, sizeof(ee->err), "vt submit refused %d", rc); }
          if (ee->slots[myIdx].surf) CFRelease(ee->slots[myIdx].surf);
          memset(&ee->slots[myIdx], 0, sizeof(ee->slots[myIdx]));
        }
        pthread_mutex_unlock(&ee->lock);
        if (cb) cb(cctx, sq, 0, lf, rt, sd, sS, gR, pR, vS, 0, 0, ppts, ppair, 0, 0, 0, 0, rc == 1 ? 11 : rc);
      }
      // rc==0: completion arrives via q72b_on_vt per eye (exactly once each).
    }
  });
}

// VT-owned threads. Pair by pair_id; no order assumption (either eye first).
// At depth 2 two pairs are live; each eye result retires into its own pair's
// slot, never paired by arrival order.
static void q72b_on_vt(void *ctx, int eye, uint64_t pair_id, int64_t pts_us,
                        int is_key, uint32_t epoch, const uint8_t *hvcc, size_t hvcc_len,
                        const uint8_t *au, size_t au_len, int vstatus) {
  (void)pts_us; (void)epoch; (void)hvcc; (void)hvcc_len;
  struct q72b *e = (struct q72b *)ctx;
  if (!e || eye < 0 || eye > 1) return;
  pthread_mutex_lock(&e->lock);
  int idx = -1;
  for (int i = 0; i < Q72B_MAX_INFLIGHT; i++) {
    if (e->slots[i].used && e->slots[i].pair == pair_id) { idx = i; break; }
  }
  if (idx < 0) {
    pthread_mutex_unlock(&e->lock);
    return; // unattributed/duplicate VT completion; touch nothing
  }
  q72b_pend_t *p = &e->slots[idx];
  if (p->got[eye]) {
    pthread_mutex_unlock(&e->lock);
    return; // duplicate eye delivery; touch nothing
  }
  p->got[eye] = 1;
  p->bytes[eye] = (vstatus == 0 && au) ? au_len : 0;
  p->key[eye] = is_key;
  p->vtStatus[eye] = vstatus;
  p->cbNs[eye] = q72b_now_ns();
  if (!p->got[0] || !p->got[1]) { pthread_mutex_unlock(&e->lock); return; }
  // Stereo gate: both eyes of ONE pair, same pair_id/PTS echo required by
  // q72e (PTS mismatch already faults there). Validity = both coded.
  int ok = (p->vtStatus[0] == 0 && p->vtStatus[1] == 0 && p->bytes[0] > 0 && p->bytes[1] > 0);
  q72b_cb cb = p->cb; void *cctx = p->ctx;
  uint32_t sq = p->seq, lf = p->left, rt = p->right, sd = p->sid;
  uint64_t sS = p->stampSubmitNs, gR = p->gateReadyNs, pR = p->pixelsReadyNs, vS = p->vtSubmitNs;
  uint64_t cL = p->cbNs[0], cR = p->cbNs[1];
  int64_t pts = p->pts; uint64_t pair = p->pair;
  size_t bL = p->bytes[0], bR = p->bytes[1];
  int kL = p->key[0], kR = p->key[1];
  int st = ok ? 0 : (p->vtStatus[0] ? p->vtStatus[0] : (p->vtStatus[1] ? p->vtStatus[1] : -60));
  if (p->surf) CFRelease(p->surf);
  memset(p, 0, sizeof(*p));
  pthread_mutex_unlock(&e->lock);
  if (cb) cb(cctx, sq, ok ? 1 : 0, lf, rt, sd, sS, gR, pR, vS, cL, cR,
             pts, pair, bL, bR, kL, kR, st);
}
