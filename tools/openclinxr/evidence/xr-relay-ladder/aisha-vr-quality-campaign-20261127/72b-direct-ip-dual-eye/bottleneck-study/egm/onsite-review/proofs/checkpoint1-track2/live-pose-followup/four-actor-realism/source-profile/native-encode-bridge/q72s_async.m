// q72s_async.m — async stamped-atlas validator (Stage-1 isolate, Mac-only).
// Reuses the measured exact-texture plumbing from
// rate-study/iosurface-stamp/probe.m (same 3584x1792 BGRA8 plane-0 import,
// same 24x 1x1 blit offsets, same R>=128 bit decode) but removes the
// diagnostic synchronous wait: the runtime path commits and returns, and
// validation runs in addCompletedHandler. No IOSurfaceLock, no hash, no
// polling, no guessed timestamps anywhere in this file (enforced by
// check.mjs greps). Device/queue/cache are created lazily on first submit
// so CPU-only proof (no submit) never touches the GPU.
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#import <Metal/Metal.h>
#include <pthread.h>
#include <time.h>
#include "q72s_async.h"

#define Q72S_SAMPLES 24
#define Q72S_STRIDE 256

typedef struct {
  int used;
  IOSurfaceRef surf; // CFRetained until completion
  id<MTLBuffer> buf; // ARC-owned small readback
  uint32_t seq;
  uint32_t xorR;
  void *ctx;
  q72s_cb cb;
  uint64_t submit_ns;
} q72s_slot;

struct q72s {
  id<MTLDevice> dev;
  id<MTLCommandQueue> queue;
  q72s_slot slots[Q72S_MAX_INFLIGHT];
  pthread_mutex_t lock;
  int deviceTried;
};

int q72s_create(q72s_t *out) {
  if (!out) return -1;
  struct q72s *e = calloc(1, sizeof(*e));
  if (!e) return -2;
  pthread_mutex_init(&e->lock, NULL);
  *out = e;
  return 0;
}

void q72s_destroy(q72s_t e) {
  if (!e) return;
  // Quiesce: mark slots unused; in-flight completions still release their
  // own surface/buffer exactly once via the handler below. Destroy is only
  // called with no in-flight work in the coordinator harness.
  pthread_mutex_destroy(&e->lock);
  e->dev = nil;
  e->queue = nil;
  free(e);
}

int q72s_submit(q72s_t e, void *iosurface, uint32_t seq,
                uint32_t expected_right_xor, void *ctx, q72s_cb cb) {
  if (!e || !iosurface || !cb) return -1;
  IOSurfaceRef surf = (IOSurfaceRef)iosurface;
  size_t w = IOSurfaceGetWidth(surf);
  size_t h = IOSurfaceGetHeight(surf);
  if (!q72s_geometry_ok((int)w, (int)h)) return -2;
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
  for (int i = 0; i < Q72S_MAX_INFLIGHT; i++) {
    if (!e->slots[i].used) { slot = i; break; }
  }
  if (!dev || !q || slot < 0) {
    pthread_mutex_unlock(&e->lock);
    return (slot < 0 && dev && q) ? 1 : -3; // busy (cap) vs no-device fatal
  }
  q72s_slot *s = &e->slots[slot];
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
                                     width:Q72S_ATLAS_W
                                    height:Q72S_ATLAS_H
                                 mipmapped:NO];
    desc.usage = MTLTextureUsageShaderRead;
    // Same-process held surface import (no CPU mapping of atlas pixels).
    id<MTLTexture> held = [dev newTextureWithDescriptor:desc iosurface:s->surf plane:0];
    if (!held || held.width != Q72S_ATLAS_W || held.height != Q72S_ATLAS_H) {
      pthread_mutex_lock(&e->lock);
      CFRelease(s->surf); s->surf = NULL; s->used = 0;
      pthread_mutex_unlock(&e->lock);
      q72s_cb cbv = cb; // terminal, exactly once
      uint64_t now = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
      if (cbv) cbv(ctx, seq, 0, 0, 0, sid, s->submit_ns, now, -10);
      return -10;
    }
    id<MTLBuffer> dst = [dev newBufferWithLength:Q72S_SAMPLES * Q72S_STRIDE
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
    for (int i = 0; i < Q72S_BITS; i++) {
      [enc copyFromTexture:held sourceSlice:0 sourceLevel:0
              sourceOrigin:MTLOriginMake(16 + i * 8, 16, 0)
                sourceSize:MTLSizeMake(1, 1, 1)
                  toBuffer:dst destinationOffset:i * Q72S_STRIDE
         destinationBytesPerRow:Q72S_STRIDE destinationBytesPerImage:Q72S_STRIDE];
      [enc copyFromTexture:held sourceSlice:0 sourceLevel:0
              sourceOrigin:MTLOriginMake(Q72S_EYE_W + 16 + i * 8, 16, 0)
                sourceSize:MTLSizeMake(1, 1, 1)
                  toBuffer:dst destinationOffset:(12 + i) * Q72S_STRIDE
         destinationBytesPerRow:Q72S_STRIDE destinationBytesPerImage:Q72S_STRIDE];
    }
    [enc endEncoding];
    // NO waitUntilCompleted on this path. Validation happens below, on a
    // Metal-owned completion thread. The submitter returns immediately.
    struct q72s *ee = e;
    int slotIdx = slot;
    [cmdBuf addCompletedHandler:^(id<MTLCommandBuffer> cbBuf) {
      @autoreleasepool {
        uint64_t done_ns = clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW);
        uint32_t left = 0, right = 0;
        int status = 0;
        uint32_t seqv = 0,xorv = 0,sidv = sid;
        void *ctxv = NULL; q72s_cb cbv = NULL; uint64_t submitv = 0;
        IOSurfaceRef rel = NULL; id<MTLBuffer> relBuf = nil;
        pthread_mutex_lock(&ee->lock);
        q72s_slot *ss = &ee->slots[slotIdx];
        // Slot must still be ours; otherwise touch nothing (defensive).
        if (ss->used && ss->surf) {
          seqv = ss->seq; xorv = ss->xorR; ctxv = ss->ctx; cbv = ss->cb;
          submitv = ss->submit_ns;
          rel = ss->surf; relBuf = ss->buf;
          ss->surf = NULL; ss->buf = nil; ss->used = 0;
        }
        pthread_mutex_unlock(&ee->lock);
        if (cbBuf.status == MTLCommandBufferStatusCompleted && rel && relBuf) {
          const uint8_t *p = (const uint8_t *)relBuf.contents; // shared readback only; never the atlas
          if (p) {
            for (int i = 0; i < Q72S_BITS; i++) {
              if (p[i * Q72S_STRIDE + 2] >= 128) left |= (1u << i);
              if (p[(12 + i) * Q72S_STRIDE + 2] >= 128) right |= (1u << i);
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
