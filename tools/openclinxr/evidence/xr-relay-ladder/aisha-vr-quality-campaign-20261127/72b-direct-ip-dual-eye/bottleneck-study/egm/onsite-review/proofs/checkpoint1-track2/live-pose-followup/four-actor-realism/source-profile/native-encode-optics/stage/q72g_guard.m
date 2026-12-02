// q72g_guard.m — guard-band validator for the 3584x1824 composed surface.
// Mac-only. Mirrors the q72s_async.m async discipline (same-process held
// surface import, 24x 1x1 blits, addCompletedHandler validation, bounded
// retain released exactly once) but for the guard geometry: the Ward image
// occupies y=16..1807 and stamps live at guard y=4..11 (sampled y=8).
// Bottom guard y=1812..1819 is painted for parity and never gated or cropped.
//
// Prohibitions (enforced by check.mjs greps + run-guard.sh):
// - No IOSurfaceLock / CVPixelBufferLock of the composed surface anywhere in
//   this file. The only CPU-visible bytes are the 24x 256 B stride readback
//   of single texels (6144 B), exactly like q72s.
// - No per-frame hash, no polling, no guessed timestamps, no network.
// - No waitUntilCompleted on this path; completion runs on a Metal-owned
//   thread. Device/queue are created lazily on first submit so the CPU proof
//   (no submit) never touches the GPU.
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#import <Metal/Metal.h>
#include <pthread.h>
#include <time.h>
#include "q72g_guard.h"

#define Q72G_SAMPLES 24
#define Q72G_STRIDE 256

typedef struct {
  int used;
  IOSurfaceRef surf; // CFRetained until completion
  id<MTLBuffer> buf; // ARC-owned small readback
  uint32_t seq;
  uint32_t xorR;
  void *ctx;
  q72g_cb cb;
  uint64_t submit_ns;
} q72g_slot;

struct q72g {
  id<MTLDevice> dev;
  id<MTLCommandQueue> queue;
  q72g_slot slots[Q72G_MAX_INFLIGHT];
  pthread_mutex_t lock;
  int deviceTried;
};

int q72g_create(q72g_t *out) {
  if (!out) return -1;
  struct q72g *e = calloc(1, sizeof(*e));
  if (!e) return -2;
  pthread_mutex_init(&e->lock, NULL);
  *out = e;
  return 0;
}

void q72g_destroy(q72g_t e) {
  if (!e) return;
  // Quiesce: mark slots unused; in-flight completions still release their
  // own surface/buffer exactly once. Destroy is only called with no
  // in-flight work in the coordinator harness.
  pthread_mutex_destroy(&e->lock);
  e->dev = nil;
  e->queue = nil;
  free(e);
}

int q72g_submit(q72g_t e, void *iosurface, uint32_t seq,
                uint32_t expected_right_xor, void *ctx, q72g_cb cb) {
  if (!e || !iosurface || !cb) return -1;
  IOSurfaceRef surf = (IOSurfaceRef)iosurface;
  size_t w = IOSurfaceGetWidth(surf);
  size_t h = IOSurfaceGetHeight(surf);
  if (!q72g_composed_geometry_ok((int)w, (int)h)) return -2;
  uint32_t sid = IOSurfaceGetID(surf);

  pthread_mutex_lock(&e->lock);
  if (!e->dev && !e->deviceTried) {
    e->deviceTried = 1;
    e->dev = MTLCreateSystemDefaultDevice();
    if (e->dev) e->queue = [e->dev newCommandQueue];
  }
  id<MTLDevice> dev = e->dev;
  id<MTLCommandQueue> q = e->queue;
  int slot = -1;
  for (int i = 0; i < Q72G_MAX_INFLIGHT; i++) {
    if (!e->slots[i].used) { slot = i; break; }
  }
  if (!dev || !q || slot < 0) {
    pthread_mutex_unlock(&e->lock);
    return (slot < 0 && dev && q) ? 1 : -3; // busy (cap) vs no-device fatal
  }
  q72g_slot *s = &e->slots[slot];
  s->used = 1;
  s->surf = (IOSurfaceRef)CFRetain(surf); // bounded ownership: released in handler
  s->seq = seq;
  s->xorR = expected_right_xor;
  s->ctx = ctx;
  s->cb = cb;
  s->submit_ns = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
  pthread_mutex_unlock(&e->lock);

  @autoreleasepool {
    MTLTextureDescriptor *desc = [MTLTextureDescriptor
        texture2DDescriptorWithPixelFormat:MTLPixelFormatBGRA8Unorm
                                      width:Q72G_COMPOSED_W
                                     height:Q72G_COMPOSED_H
                                  mipmapped:NO];
    desc.usage = MTLTextureUsageShaderRead;
    // Same-process held surface import (no CPU mapping of composed pixels).
    id<MTLTexture> held = [dev newTextureWithDescriptor:desc iosurface:s->surf plane:0];
    if (!held || held.width != Q72G_COMPOSED_W || held.height != Q72G_COMPOSED_H) {
      pthread_mutex_lock(&e->lock);
      CFRelease(s->surf); s->surf = NULL; s->used = 0;
      pthread_mutex_unlock(&e->lock);
      q72g_cb cbv = cb; // terminal, exactly once
      uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
      if (cbv) cbv(ctx, seq, 0, 0, 0, sid, s->submit_ns, now, -10);
      return -10;
    }
    id<MTLBuffer> dst = [dev newBufferWithLength:Q72G_SAMPLES * Q72G_STRIDE
                                          options:MTLResourceStorageModeShared];
    if (!dst) {
      pthread_mutex_lock(&e->lock);
      CFRelease(s->surf); s->surf = NULL; s->used = 0;
      pthread_mutex_unlock(&e->lock);
      uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
      if (cb) cb(ctx, seq, 0, 0, 0, sid, s->submit_ns, now, -11);
      return -11;
    }
    s->buf = dst; // ARC retains for the in-flight window
    id<MTLCommandBuffer> cmdBuf = [q commandBuffer];
    if (!cmdBuf) {
      pthread_mutex_lock(&e->lock);
      CFRelease(s->surf); s->surf = NULL; s->buf = nil; s->used = 0;
      pthread_mutex_unlock(&e->lock);
      uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
      if (cb) cb(ctx, seq, 0, 0, 0, sid, s->submit_ns, now, -12);
      return -12;
    }
    id<MTLBlitCommandEncoder> enc = [cmdBuf blitCommandEncoder];
    if (!enc) {
      pthread_mutex_lock(&e->lock);
      CFRelease(s->surf); s->surf = NULL; s->buf = nil; s->used = 0;
      pthread_mutex_unlock(&e->lock);
      uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
      if (cb) cb(ctx, seq, 0, 0, 0, sid, s->submit_ns, now, -13);
      return -13;
    }
    // Guard stamp texel centers: x = eye*1792+16+bit*8 (square x0+4),
    // y = 8 (square y0+4, square y0=4 rows 4..11). Same X layout and R>=128
    // threshold as q72s; Y moved fully into the top guard band.
    for (int i = 0; i < Q72G_BITS; i++) {
      [enc copyFromTexture:held sourceSlice:0 sourceLevel:0
              sourceOrigin:MTLOriginMake(16 + i * 8, Q72G_SAMPLE_Y_TOP, 0)
                sourceSize:MTLSizeMake(1, 1, 1)
                  toBuffer:dst destinationOffset:i * Q72G_STRIDE
         destinationBytesPerRow:Q72G_STRIDE destinationBytesPerImage:Q72G_STRIDE];
      [enc copyFromTexture:held sourceSlice:0 sourceLevel:0
              sourceOrigin:MTLOriginMake(Q72G_EYE_W + 16 + i * 8, Q72G_SAMPLE_Y_TOP, 0)
                sourceSize:MTLSizeMake(1, 1, 1)
                  toBuffer:dst destinationOffset:(12 + i) * Q72G_STRIDE
         destinationBytesPerRow:Q72G_STRIDE destinationBytesPerImage:Q72G_STRIDE];
    }
    [enc endEncoding];
    // NO waitUntilCompleted on this path. Validation happens below, on a
    // Metal-owned completion thread. The submitter returns immediately.
    struct q72g *ee = e;
    int slotIdx = slot;
    [cmdBuf addCompletedHandler:^(id<MTLCommandBuffer> cbBuf) {
      @autoreleasepool {
        uint64_t done_ns = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
        uint32_t left = 0, right = 0;
        int status = 0;
        uint32_t seqv = 0,xorv = 0,sidv = sid;
        void *ctxv = NULL; q72g_cb cbv = NULL; uint64_t submitv = 0;
        IOSurfaceRef rel = NULL; id<MTLBuffer> relBuf = nil;
        pthread_mutex_lock(&ee->lock);
        q72g_slot *ss = &ee->slots[slotIdx];
        // Slot must still be ours; otherwise touch nothing (defensive).
        if (ss->used && ss->surf) {
          seqv = ss->seq; xorv = ss->xorR; ctxv = ss->ctx; cbv = ss->cb;
          submitv = ss->submit_ns;
          rel = ss->surf; relBuf = ss->buf;
          ss->surf = NULL; ss->buf = nil; ss->used = 0;
        }
        pthread_mutex_unlock(&ee->lock);
        if (cbBuf.status == MTLCommandBufferStatusCompleted && rel && relBuf) {
          const uint8_t *p = (const uint8_t *)relBuf.contents; // shared readback only; never the composed surface
          if (p) {
            for (int i = 0; i < Q72G_BITS; i++) {
              if (p[i * Q72G_STRIDE + 2] >= 128) left |= (1u << i);
              if (p[(12 + i) * Q72G_STRIDE + 2] >= 128) right |= (1u << i);
            }
            int accepted = (left == seqv && right == (seqv ^ xorv)) ? 1 : 0;
            status = accepted ? 0 : 1;
            if (cbv) cbv(ctxv, seqv, accepted, left, right, sidv, submitv, done_ns, status);
          } else if (cbv) {
            cbv(ctxv, seqv, 0, 0, 0, sidv, submitv, done_ns, -14);
          }
        } else if (cbv) {
          cbv(ctxv, seqv, 0, 0, 0, sidv, submitv, done_ns, -15);
        }
        if (rel) CFRelease(rel);
        (void)relBuf; // ARC releases on exit from this scope
      }
    }];
    [cmdBuf commit];
  }
  return 0;
}
