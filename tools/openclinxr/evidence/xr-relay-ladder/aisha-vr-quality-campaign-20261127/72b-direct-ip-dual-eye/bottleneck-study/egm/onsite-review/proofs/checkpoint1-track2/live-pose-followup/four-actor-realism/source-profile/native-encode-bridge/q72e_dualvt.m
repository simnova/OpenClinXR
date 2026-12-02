// q72e_dualvt.m — Lane 72B dual-eye hardware HEVC encoder (ObjC, ARC, CLT only).
// Two persistent required-hardware VT sessions (1680x1760 or 1792x1792 per
// eye, 25-30 Mbps/eye, video-range 420v BT.709). Async VT completion only
// (no polling), AllowFrameReordering=NO (no B-frames), MaxKeyFrameInterval
// 16200 = 180 s @90 fps (no periodic IDR in any bounded 60/120 s run;
// final runs reject non-explicit periodic keys). Per-pair latest-only
// admission (depth 1 default; 2 only via q72e_set_max_inflight candidate)
// before any GPU work or VT submit; per-eye independent completion.
// Property model: strict set+readback only for HW-required / Main8 / 420v
// 709 / no-B-frame / no-periodic-key keys; RealTime (0 observe driver
// default / 1 force TRUE / 2 force FALSE, recorded), MaxFrameDelayCount
// (observe-only: M1 AVE read-only), PrioritizeEncodingSpeedOverQuality and
// the duration key are recorded, never required. EncoderID descriptive only.
// Actual coded config is sampled from hvcC (Main8 420 check), never assumed
// from the setter. No marker readback, no hashing, no render, no network.
#import <Foundation/Foundation.h>
#import <VideoToolbox/VideoToolbox.h>
#import <CoreVideo/CoreVideo.h>
#import <CoreVideo/CVMetalTextureCache.h>
#import <IOSurface/IOSurface.h>
#import <Metal/Metal.h>
#import <pthread.h>
#import <string.h>
#import "q72e_dualvt.h"

#define Q72E_POOL 4
#define Q72E_FPS 90
// No periodic IDR: 16200 frames = 180 s @90 fps, beyond any bounded 60/120 s
// run. Count key is strict; duration key is observe/record-only (may be
// unsupported on some OS builds; the count alone covers bounded runs).
#define Q72E_GOP_FAR 16200
#define Q72E_GOP_DURATION_S 180.0
#define Q72E_W0 1680
#define Q72E_H0 1760
#define Q72E_W1 1792
#define Q72E_H1 1792
#ifndef kVTVideoEncoderNotReadyErr
#define kVTVideoEncoderNotReadyErr -12908
#endif

int q72e_raster_dims(int raster, int *w, int *h) {
  if (raster == Q72E_RASTER_1680x1760) { if (w) *w = Q72E_W0; if (h) *h = Q72E_H0; return 0; }
  if (raster == Q72E_RASTER_1792x1792) { if (w) *w = Q72E_W1; if (h) *h = Q72E_H1; return 0; }
  return -1;
}

typedef struct {
  int used;
  uint64_t pair;
  int64_t pts;
  CVPixelBufferRef pix; // retained while in flight; callback releases
  int poolSlot;         // NV12 pool index for bgra path, else -1
  int forceKey;         // this admission must be IDR
  uint32_t epoch;       // epoch captured at admission
} q72e_slot;

struct q72e {
  int W, H, raster, bitrateMbps;
  q72e_frame_cb cb;
  void *ctx;
  pthread_mutex_t lock;
  VTCompressionSessionRef sess[2];
  q72e_slot slots[2][Q72E_POOL];
  CFDataRef hvcc[2];
  uint32_t epoch;       // starts at 1; bumped on explicit rekey
  int forceKeyPending;  // next admitted pair is IDR on both eyes
  int bad;
  char error[160];
  int maxInflight; // 1 = sealed live profile (default); 2 = separate candidate via setter only
  // stats
  uint64_t admittedPairs, droppedPairs;
  uint64_t admittedEye[2], completedEye[2], keyEye[2], droppedEye[2], bytesEye[2];
  // Metal BGRA->NV12 (video-range 709)
  id<MTLDevice> mdev;
  id<MTLCommandQueue> mq;
  CVMetalTextureCacheRef mcache;
  id<MTLComputePipelineState> mps;
  CVPixelBufferRef nv12pool[2][Q72E_POOL];
  int nv12busy[2][Q72E_POOL];
  dispatch_queue_t workq; // serial: owns all convert+encode scheduling for bgra path
  NSString *encoderID[2];
  BOOL hwOK[2];
  char propReport[6144]; // startup-only per-property set-vs-readback rows
  char createErr[256];   // startup failure identity (property name + statuses)
};

static void q72e_fault_locked(struct q72e *e, const char *t) {
  e->bad = 1;
  snprintf(e->error, sizeof(e->error), "%s", t);
}

static char gLastErr[256] = {0};
const char *q72e_last_error(void) { return gLastErr; }

// Startup-only property instrumentation. One row per eye per key:
// eye|key|reqKind|setStatus|readStatus|exact|actualKind|actual
// Strict keys fail create on mismatch; optional keys record only.
// MaxFrameDelayCount is OBSERVE-ONLY (legacy M1 AVE reports it read-only);
// never set it. EncoderID is descriptive-only; never gates create.
typedef struct { OSStatus setSt, readSt; BOOL exact, numEq; char actual[128]; } q72e_prow;

static const char *q72e_cfkind(CFTypeRef v) {
  if (!v) return "NULL";
  CFTypeID t = CFGetTypeID(v);
  if (t == CFBooleanGetTypeID()) return CFBooleanGetValue((CFBooleanRef)v) ? "CFBoolean:true" : "CFBoolean:false";
  if (t == CFNumberGetTypeID()) return "CFNumber";
  if (t == CFStringGetTypeID()) return "CFString";
  if (t == CFArrayGetTypeID()) return "CFArray";
  if (t == CFDictionaryGetTypeID()) return "CFDictionary";
  if (t == CFDataGetTypeID()) return "CFData";
  return "CFType:other";
}

static void q72e_append_row(struct q72e *e, int eye, const char *key, const char *reqKind,
                            OSStatus setSt, OSStatus readSt, BOOL exact, BOOL numEq, CFTypeRef actual) {
  char row[320];
  snprintf(row, sizeof(row), "eye%d|%s|req=%s|set=%d|read=%d|exact=%d|numEq=%d|actual=%s:%s\n",
           eye, key, reqKind, (int)setSt, (int)readSt, exact ? 1 : 0, numEq ? 1 : 0,
           q72e_cfkind(actual), "...");
  // Append actual value description compactly (string/number only).
  char val[96] = {0};
  if (actual) {
    if (CFGetTypeID(actual) == CFStringGetTypeID()) {
      NSString *s = (__bridge NSString *)actual;
      const char *u = [s UTF8String];
      snprintf(val, sizeof(val), "%s", u ? u : "?");
    } else if (CFGetTypeID(actual) == CFNumberGetTypeID()) {
      double d = 0;
      CFNumberGetValue((CFNumberRef)actual, kCFNumberDoubleType, &d);
      snprintf(val, sizeof(val), "%g", d);
    } else if (CFGetTypeID(actual) == CFBooleanGetTypeID()) {
      snprintf(val, sizeof(val), "%s", CFEqual(actual, kCFBooleanTrue) ? "true" : "false");
    }
  }
  // Replace trailing "..." with the compact value.
  char *ph = strstr(row, ":...\n");
  if (ph) { snprintf(ph, (size_t)((row + sizeof(row)) - ph), ":%s\n", val); }
  size_t used = strlen(e->propReport);
  size_t room = sizeof(e->propReport) > used + 1 ? sizeof(e->propReport) - used - 1 : 0;
  if (room) strncat(e->propReport, row, room);
}

static BOOL q72e_numeq(CFTypeRef req, CFTypeRef act) {
  if (!req || !act) return NO;
  if (CFGetTypeID(req) != CFNumberGetTypeID() || CFGetTypeID(act) != CFNumberGetTypeID()) return NO;
  return CFNumberCompare((CFNumberRef)req, (CFNumberRef)act, NULL) == kCFCompareEqualTo;
}

// Strict CFString set (ProfileLevel, color tags): set==0 && typed-exact.
static BOOL q72e_set_strict_str(struct q72e *e, int eye, VTCompressionSessionRef s,
                                CFStringRef key, const char *kname, CFTypeRef reqVal) {
  OSStatus setSt = VTSessionSetProperty(s, key, reqVal);
  CFTypeRef act = NULL;
  OSStatus readSt = VTSessionCopyProperty(s, key, NULL, &act);
  BOOL exact = (!setSt && !readSt && act && CFGetTypeID(act) == CFStringGetTypeID() && CFEqual(act, reqVal));
  q72e_append_row(e, eye, kname, "CFString", setSt, readSt, exact, NO, act);
  if (act) CFRelease(act);
  return exact;
}
// Strict CFNumber set (bitrate / interval count): set==0 && numeric-equal
// (storage may differ int vs float/double across drivers; value must match).
static BOOL q72e_set_strict_num(struct q72e *e, int eye, VTCompressionSessionRef s,
                                CFStringRef key, const char *kname, CFTypeRef reqVal) {
  OSStatus setSt = VTSessionSetProperty(s, key, reqVal);
  CFTypeRef act = NULL;
  OSStatus readSt = VTSessionCopyProperty(s, key, NULL, &act);
  BOOL numEq = (!setSt && !readSt && q72e_numeq(reqVal, act));
  BOOL exact = (!setSt && !readSt && act && CFEqual(act, reqVal));
  q72e_append_row(e, eye, kname, "CFNumber", setSt, readSt, exact, numEq, act);
  if (act) CFRelease(act);
  return numEq;
}
// Strict CFBoolean set (AllowFrameReordering only): set==0 && typed-exact.
static BOOL q72e_set_strict_bool(struct q72e *e, int eye, VTCompressionSessionRef s,
                                 CFStringRef key, const char *kname, BOOL v) {
  CFBooleanRef b = v ? kCFBooleanTrue : kCFBooleanFalse;
  OSStatus setSt = VTSessionSetProperty(s, key, b);
  CFTypeRef act = NULL;
  OSStatus readSt = VTSessionCopyProperty(s, key, NULL, &act);
  BOOL exact = (!setSt && !readSt && act && CFGetTypeID(act) == CFBooleanGetTypeID() && CFEqual(act, b));
  q72e_append_row(e, eye, kname, "CFBoolean", setSt, readSt, exact, NO, act);
  if (act) CFRelease(act);
  return exact;
}
// Optional set: attempt, record, never fail. Returns nothing.
static void q72e_set_optional(struct q72e *e, int eye, VTCompressionSessionRef s,
                              CFStringRef key, const char *kname, CFTypeRef reqVal, const char *reqKind) {
  OSStatus setSt = VTSessionSetProperty(s, key, reqVal);
  CFTypeRef act = NULL;
  OSStatus readSt = VTSessionCopyProperty(s, key, NULL, &act);
  BOOL exact = (!setSt && !readSt && act && CFEqual(act, reqVal));
  q72e_append_row(e, eye, kname, reqKind, setSt, readSt, exact, q72e_numeq(reqVal, act), act);
  if (act) CFRelease(act);
}
// Observe-only: no set attempted (for read-only keys like MaxFrameDelayCount).
static void q72e_observe(struct q72e *e, int eye, VTCompressionSessionRef s,
                         CFStringRef key, const char *kname) {
  CFTypeRef act = NULL;
  OSStatus readSt = VTSessionCopyProperty(s, key, NULL, &act);
  q72e_append_row(e, eye, kname, "omitted(observe-only)", 0x7fffffff, readSt, NO, NO, act);
  if (act) CFRelease(act);
}

static BOOL q72e_attach_ok(CVBufferRef b, CFStringRef key, CFTypeRef expected) {
  CFTypeRef v = CVBufferCopyAttachment(b, key, NULL);
  BOOL eq = (v && CFEqual(v, expected));
  if (v) CFRelease(v);
  return eq;
}

// Sampled-SPS check on the actual hvcC bytes (never trust the ProfileLevel
// setter alone): Main (profile_idc 1), 4:2:0 8-bit. Same predicate the
// legacy vt-color codec() helper enforces on coded config records.
static BOOL q72e_hvcc_main8_420(CFDataRef hv) {
  if (!hv || CFGetTypeID(hv) != CFDataGetTypeID()) return NO;
  CFIndex n = CFDataGetLength(hv);
  if (n < 23) return NO;
  const uint8_t *p = CFDataGetBytePtr(hv);
  if (p[0] != 1) return NO;
  if ((p[1] & 31) != 1) return NO;   // general_profile_idc == Main
  if ((p[16] & 3) != 1) return NO;   // chroma_format_idc == 4:2:0
  if ((p[17] & 7) != 0) return NO;
  if ((p[18] & 7) != 0) return NO;   // bitDepthLuma/ChromaMinus8 == 0 (8-bit)
  return YES;
}

// Deliver one terminal user callback WITHOUT holding the lock. Caller must
// have released the slot and captured cb/ctx/ids beforehand.
static void q72e_deliver_terminal(q72e_frame_cb cb, void *ctx, int eye,
                                  uint64_t pair, int64_t pts, uint32_t epoch, int status) {
  if (cb) cb(ctx, eye, pair, pts, 0, epoch, NULL, 0, NULL, 0, status);
}

// Output callback: ONLY thread that retires slots. Invokes the user callback
// WITHOUT holding the lock (AU bytes are malloc-copied first; hvcc pointer is
// session-owned and stable after first retain).
static void q72e_output(void *ref, void *srcFrame, OSStatus status,
                         VTEncodeInfoFlags flags, CMSampleBufferRef sample) {
  struct q72e *e = (struct q72e *)ref;
  uintptr_t tok = (uintptr_t)srcFrame;
  uint32_t epoch = (uint32_t)(tok >> 32);
  uint32_t low = (uint32_t)tok;
  uint32_t eye = (low >> 16) & 0xFFFFu;
  uint32_t slot = low & 0xFFFFu;
  if (eye > 1 || slot >= Q72E_POOL || !e) return; // fail-closed below needs lock; token corrupt -> drop
  uint8_t *auCopy = NULL;
  size_t auLen = 0;
  const uint8_t *hvccPtr = NULL;
  size_t hvccLen = 0;
  int isKey = 0;
  uint64_t pair = 0;
  int64_t pts = 0;
  uint32_t cbEpoch = 0;
  int cbStatus = 0;
  BOOL deliver = NO;
  pthread_mutex_lock(&e->lock);
  do {
    // NOTE (RED3 audit): every admitted eye-frame must retire here with
    // exactly one user callback unless q72e_destroy retired the handle first.
    // A fail-closed fault in one eye (bad=1) must NOT silently swallow the
    // other eye's still-completing frame: fault paths below still release the
    // slot and deliver a terminal (nonzero-status) callback. Destroy is the
    // sole zero-callback exception: it sets bad=1, then CompleteFrames pumps
    // the remaining callbacks while e is still alive, so in-flight frames
    // still deliver before invalidate/free.
    if (epoch != e->epoch) {
      // RED #4 (stale generation): an old in-flight callback racing an
      // explicit rekey retires here as a RECOVERABLE stale result (-102),
      // never as a session-fatal fault. bad stays 0; later submits keep
      // working (rc 0/1, never -100 from this path). Native metadata (pix
      // retain) is released exactly once below.
      // Single-free + no-reuse-after-free guard: only retire when the slot
      // still holds this exact generation (s->epoch == token epoch). If the
      // slot is empty or already reused for the new epoch, touch nothing
      // (no pool clear, no bad) so a newer frame never loses its buffer.
      q72e_slot *s = (slot < Q72E_POOL) ? &e->slots[eye][slot] : NULL;
      if (s && s->used && s->pix && s->epoch == epoch) {
        pair = s->pair; pts = s->pts; cbEpoch = s->epoch;
        cbStatus = -102; // stale epoch (rekey raced an old frame); recoverable
        e->droppedEye[eye]++;
        CVPixelBufferRelease(s->pix); s->pix = NULL;
        if (s->poolSlot >= 0) e->nv12busy[eye][s->poolSlot] = 0; // sole pool free for this frame
        s->used = 0; s->poolSlot = -1;
        deliver = YES; // terminal callback below, WITHOUT lock; bad untouched
      } else {
        // Empty or reused slot: nothing to retire. Count the stale arrival
        // as a drop for telemetry, deliver nothing, never mark bad, never
        // clear a newer occupant's pool slot.
        e->droppedEye[eye]++;
        deliver = NO;
      }
      break;
    }
    q72e_slot *s = &e->slots[eye][slot];
    if (!s->used || !s->pix) { if (!e->bad) q72e_fault_locked(e, "stale/duplicate callback"); break; }
    pair = s->pair; pts = s->pts; cbEpoch = s->epoch;
    int wantKey = s->forceKey;
    if (e->bad && 0) break; // (kept explicit: bad never suppresses delivery)
    if (status || !sample || (flags & kVTEncodeInfo_FrameDropped)) {
      cbStatus = status ? (int)status : -12908; // encoder-not-ready/drop terminal
      e->droppedEye[eye]++;
      CVPixelBufferRelease(s->pix); s->pix = NULL;
      if (s->poolSlot >= 0) e->nv12busy[eye][s->poolSlot] = 0;
      s->used = 0; s->poolSlot = -1;
      deliver = YES;
      break;
    }
    if (CMTimeCompare(CMSampleBufferGetPresentationTimeStamp(sample), CMTimeMake(pts, 1000000)) != 0) {
      if (!e->bad) q72e_fault_locked(e, "callback PTS mismatch");
      cbStatus = -103; // terminal: buffer misattributed
      e->droppedEye[eye]++;
      CVPixelBufferRelease(s->pix); s->pix = NULL;
      if (s->poolSlot >= 0) e->nv12busy[eye][s->poolSlot] = 0;
      s->used = 0; s->poolSlot = -1;
      deliver = YES;
      break;
    }
    CMBlockBufferRef block = CMSampleBufferGetDataBuffer(sample);
    size_t n = block ? CMBlockBufferGetDataLength(block) : 0;
    if (!n) {
      cbStatus = -1; e->droppedEye[eye]++;
      CVPixelBufferRelease(s->pix); s->pix = NULL;
      if (s->poolSlot >= 0) e->nv12busy[eye][s->poolSlot] = 0;
      s->used = 0; s->poolSlot = -1;
      deliver = YES;
      break;
    }
    // hvcC from the sample format description (first sample pins it).
    CMFormatDescriptionRef fmt = CMSampleBufferGetFormatDescription(sample);
    CFDictionaryRef ext = fmt ? CMFormatDescriptionGetExtensions(fmt) : NULL;
    CFTypeRef atoms = ext ? CFDictionaryGetValue(ext, kCMFormatDescriptionExtension_SampleDescriptionExtensionAtoms) : NULL;
    CFTypeRef hv = (atoms && CFGetTypeID(atoms) == CFDictionaryGetTypeID())
        ? CFDictionaryGetValue((CFDictionaryRef)atoms, CFSTR("hvcC")) : NULL;
    if (!hv || !q72e_hvcc_main8_420(hv)) {
      if (!e->bad) q72e_fault_locked(e, "hvcC missing/invalid/not-Main8-420(sampled)");
      cbStatus = -104; // terminal: no usable decoder config in sample
      e->droppedEye[eye]++;
      CVPixelBufferRelease(s->pix); s->pix = NULL;
      if (s->poolSlot >= 0) e->nv12busy[eye][s->poolSlot] = 0;
      s->used = 0; s->poolSlot = -1;
      deliver = YES;
      break;
    }
    if (!e->hvcc[eye]) { e->hvcc[eye] = CFDataCreateCopy(NULL, hv); }
    else if (!CFEqual(e->hvcc[eye], hv)) {
      if (!e->bad) q72e_fault_locked(e, "hvcC changed mid-session");
      free(auCopy); auCopy = NULL;
      cbStatus = -105; // terminal: decoder config changed mid-session
      e->droppedEye[eye]++;
      CVPixelBufferRelease(s->pix); s->pix = NULL;
      if (s->poolSlot >= 0) e->nv12busy[eye][s->poolSlot] = 0;
      s->used = 0; s->poolSlot = -1;
      deliver = YES;
      break;
    }
    auCopy = malloc(n);
    if (!auCopy) {
      cbStatus = -2; e->droppedEye[eye]++;
      CVPixelBufferRelease(s->pix); s->pix = NULL;
      if (s->poolSlot >= 0) e->nv12busy[eye][s->poolSlot] = 0;
      s->used = 0; s->poolSlot = -1;
      deliver = YES;
      break;
    }
    if (CMBlockBufferCopyDataBytes(block, 0, n, auCopy)) {
      free(auCopy); auCopy = NULL;
      cbStatus = -3; e->droppedEye[eye]++;
      CVPixelBufferRelease(s->pix); s->pix = NULL;
      if (s->poolSlot >= 0) e->nv12busy[eye][s->poolSlot] = 0;
      s->used = 0; s->poolSlot = -1;
      deliver = YES;
      break;
    }
    auLen = n;
    CFArrayRef at = CMSampleBufferGetSampleAttachmentsArray(sample, false);
    BOOL notSync = NO;
    if (at && CFArrayGetCount(at)) {
      CFTypeRef v = CFDictionaryGetValue(CFArrayGetValueAtIndex(at, 0), kCMSampleAttachmentKey_NotSync);
      notSync = (v && CFEqual(v, kCFBooleanTrue));
    }
    isKey = notSync ? 0 : 1;
    if (wantKey && !isKey) { // forced IDR did not produce a key: decoder could not recover
      free(auCopy); auCopy = NULL;
      if (!e->bad) q72e_fault_locked(e, "forced IDR returned delta");
      cbStatus = -106; // terminal: explicit rekey failed to produce IDR
      e->droppedEye[eye]++;
      CVPixelBufferRelease(s->pix); s->pix = NULL;
      if (s->poolSlot >= 0) e->nv12busy[eye][s->poolSlot] = 0;
      s->used = 0; s->poolSlot = -1;
      deliver = YES;
      break;
    }
    hvccPtr = CFDataGetBytePtr(e->hvcc[eye]);
    hvccLen = isKey ? (size_t)CFDataGetLength(e->hvcc[eye]) : 0;
    if (isKey && !hvccPtr) hvccLen = 0;
    e->completedEye[eye]++;
    e->bytesEye[eye] += auLen;
    if (isKey) e->keyEye[eye]++;
    CVPixelBufferRelease(s->pix); s->pix = NULL;
    if (s->poolSlot >= 0) e->nv12busy[eye][s->poolSlot] = 0;
    s->used = 0; s->poolSlot = -1;
    deliver = YES;
  } while (0);
  q72e_frame_cb cb = e->cb;
  void *ctx = e->ctx;
  pthread_mutex_unlock(&e->lock);
  if (deliver && cb) cb(ctx, (int)eye, pair, pts, isKey, cbEpoch,
                        isKey ? hvccPtr : NULL, isKey ? hvccLen : 0,
                        auCopy, auLen, cbStatus);
  if (auCopy) free(auCopy);
}

int q72e_create_verbose(const q72e_cfg_t *cfg, q72e_frame_cb cb, void *ctx, q72e_t *out,
                        char *errbuf, size_t errcap, char *propbuf, size_t propcap) {
  if (!cfg || !cb || !out) return -1;
  *out = NULL;
  int W = 0, H = 0;
  if (q72e_raster_dims(cfg->raster, &W, &H)) return -1;
  if (cfg->bitrate_mbps_per_eye < 25 || cfg->bitrate_mbps_per_eye > 30) return -1;
  if (cfg->fps != Q72E_FPS) return -1;
  if (cfg->realtime_mode != 0 && cfg->realtime_mode != 1 && cfg->realtime_mode != 2) return -1;
  @autoreleasepool {
    struct q72e *e = calloc(1, sizeof(*e));
    if (!e) return -1;
    e->W = W; e->H = H; e->raster = cfg->raster;
    e->bitrateMbps = cfg->bitrate_mbps_per_eye;
    e->cb = cb; e->ctx = ctx;
    e->epoch = 1;
    e->forceKeyPending = 1; // first admitted pair is the session IDR
    e->maxInflight = 1; // sealed live profile; 2 only via q72e_set_max_inflight
    pthread_mutex_init(&e->lock, NULL);
    for (int eye = 0; eye < 2; eye++)
      for (int i = 0; i < Q72E_POOL; i++) e->slots[eye][i].poolSlot = -1;

    // Metal device + video-range BGRA->NV12 pipeline (fail closed, no fallback).
    e->mdev = MTLCreateSystemDefaultDevice();
    if (!e->mdev) { free(e); return -20; }
    e->mq = [e->mdev newCommandQueue];
    if (!e->mq) { e->mdev = nil; free(e); return -21; }
    if (CVMetalTextureCacheCreate(kCFAllocatorDefault, NULL, e->mdev, NULL, &e->mcache)) {
      e->mq = nil; e->mdev = nil; free(e); return -22;
    }
    NSString *mp = cfg->metal_lib_path ? [NSString stringWithUTF8String:cfg->metal_lib_path] : nil;
    if (!mp) {
      const char *env = getenv("Q72E_METAL_PATH");
      if (env) mp = [NSString stringWithUTF8String:env];
    }
    if (!mp) {
      NSString *self = [[NSString stringWithUTF8String:__FILE__] stringByDeletingLastPathComponent];
      mp = [self stringByAppendingPathComponent:@"metal_bgra_nv12_72b.metal"];
    }
    NSError *rerr = nil;
    NSString *msrc = [NSString stringWithContentsOfFile:mp encoding:NSUTF8StringEncoding error:&rerr];
    if (!msrc) { if (e->mcache) CFRelease(e->mcache); e->mq = nil; e->mdev = nil; free(e); return -23; }
    MTLCompileOptions *co = [[MTLCompileOptions alloc] init];
    co.languageVersion = MTLLanguageVersion2_4;
    NSError *cerr = nil;
    id<MTLLibrary> lib = [e->mdev newLibraryWithSource:msrc options:co error:&cerr];
    if (!lib) { if (e->mcache) CFRelease(e->mcache); e->mq = nil; e->mdev = nil; free(e); return -24; }
    id<MTLFunction> fn = [lib newFunctionWithName:@"bgra_to_nv12_72b"];
    if (!fn) { if (e->mcache) CFRelease(e->mcache); e->mq = nil; e->mdev = nil; free(e); return -25; }
    NSError *perr = nil;
    e->mps = [e->mdev newComputePipelineStateWithFunction:fn error:&perr];
    if (!e->mps) { if (e->mcache) CFRelease(e->mcache); e->mq = nil; e->mdev = nil; free(e); return -26; }

    // Preallocated NV12 video-range 420v pool per eye (BT.709 propagate).
    NSDictionary *attrs = @{(id)kCVPixelBufferIOSurfacePropertiesKey : @{}};
    for (int eye = 0; eye < 2; eye++) {
      for (int i = 0; i < Q72E_POOL; i++) {
        CVPixelBufferRef px = NULL;
        if (CVPixelBufferCreate(NULL, W, H, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                                (__bridge CFDictionaryRef)attrs, &px) || !px) {
          q72e_destroy(e); return -27;
        }
        CVBufferSetAttachment(px, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2,
                              kCVAttachmentMode_ShouldPropagate);
        CVBufferSetAttachment(px, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2,
                              kCVAttachmentMode_ShouldPropagate);
        CVBufferSetAttachment(px, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2,
                              kCVAttachmentMode_ShouldPropagate);
        if (!q72e_attach_ok(px, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2) ||
            !q72e_attach_ok(px, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2) ||
            !q72e_attach_ok(px, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2)) {
          CVPixelBufferRelease(px); q72e_destroy(e); return -28;
        }
        e->nv12pool[eye][i] = px;
        e->nv12busy[eye][i] = 0;
      }
    }
    e->workq = dispatch_queue_create("q72e.72b.convert", DISPATCH_QUEUE_SERIAL);
    if (!e->workq) { q72e_destroy(e); return -29; }

    // Two persistent sessions, identical configuration.
    // STRICT (fail create on mismatch): HW-required, ProfileLevel Main_Auto,
    // AverageBitRate, ExpectedFrameRate (numeric-equal: CFNumber storage may
    // differ int vs float across drivers), AllowFrameReordering=NO (no
    // B-frames), MaxKeyFrameInterval count (no periodic keys), and the three
    // BT.709 session color tags (video-range 420v contract).
    // OPTIONAL/OBSERVE (record only, never fail): RealTime, MaxFrameDelay-
    // Count (observe-only: legacy M1 AVE reports it read-only), Prioritize-
    // EncodingSpeedOverQuality (transport-irrelevant hint), MaxKeyFrame-
    // IntervalDuration (count alone covers bounded runs if unsupported).
    for (int eye = 0; eye < 2; eye++) {
      NSDictionary *spec = @{(__bridge NSString *)kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder : @YES};
      OSStatus st = VTCompressionSessionCreate(NULL, W, H, kCMVideoCodecType_HEVC,
                                               (__bridge CFDictionaryRef)spec, NULL, NULL,
                                               q72e_output, e, &e->sess[eye]);
      if (st || !e->sess[eye]) {
        snprintf(e->createErr, sizeof(e->createErr), "eye%d session create status=%d", eye, (int)st);
        snprintf(gLastErr, sizeof(gLastErr), "%s", e->createErr);
        if (errbuf && errcap) snprintf(errbuf, errcap, "%s", e->createErr);
        if (propbuf && propcap) snprintf(propbuf, propcap, "%s", e->propReport);
        q72e_destroy(e); return -30 - eye;
      }
      BOOL good = YES;
      NSNumber *br = @( (long long)e->bitrateMbps * 1000000LL );
      NSNumber *fps = @(Q72E_FPS); // CFNumber int; numeric-equal tolerates float/double actuals
      NSNumber *gop = @( (long long)Q72E_GOP_FAR );
      if (!q72e_set_strict_str(e, eye, e->sess[eye], kVTCompressionPropertyKey_ProfileLevel,
                               "ProfileLevel",
                               (CFTypeRef)kVTProfileLevel_HEVC_Main_AutoLevel)) {
        snprintf(e->createErr, sizeof(e->createErr), "eye%d strict ProfileLevel mismatch (see report)", eye);
        good = NO;
      }
      if (good && !q72e_set_strict_num(e, eye, e->sess[eye], kVTCompressionPropertyKey_AverageBitRate,
                                       "AverageBitRate", (__bridge CFTypeRef)br)) {
        snprintf(e->createErr, sizeof(e->createErr), "eye%d strict AverageBitRate mismatch (see report)", eye);
        good = NO;
      }
      if (good && !q72e_set_strict_num(e, eye, e->sess[eye], kVTCompressionPropertyKey_ExpectedFrameRate,
                                       "ExpectedFrameRate", (__bridge CFTypeRef)fps)) {
        snprintf(e->createErr, sizeof(e->createErr), "eye%d strict ExpectedFrameRate mismatch (see report)", eye);
        good = NO;
      }
      if (good && !q72e_set_strict_bool(e, eye, e->sess[eye], kVTCompressionPropertyKey_AllowFrameReordering,
                                        "AllowFrameReordering", NO)) {
        snprintf(e->createErr, sizeof(e->createErr), "eye%d strict AllowFrameReordering mismatch (see report)", eye);
        good = NO;
      }
      if (good && !q72e_set_strict_num(e, eye, e->sess[eye], kVTCompressionPropertyKey_MaxKeyFrameInterval,
                                       "MaxKeyFrameInterval", (__bridge CFTypeRef)gop)) {
        snprintf(e->createErr, sizeof(e->createErr), "eye%d strict MaxKeyFrameInterval mismatch (see report)", eye);
        good = NO;
      }
      if (good && !q72e_set_strict_str(e, eye, e->sess[eye], kVTCompressionPropertyKey_ColorPrimaries,
                                       "ColorPrimaries",
                                       (CFTypeRef)kCMFormatDescriptionColorPrimaries_ITU_R_709_2)) {
        snprintf(e->createErr, sizeof(e->createErr), "eye%d strict ColorPrimaries mismatch (see report)", eye);
        good = NO;
      }
      if (good && !q72e_set_strict_str(e, eye, e->sess[eye], kVTCompressionPropertyKey_TransferFunction,
                                       "TransferFunction",
                                       (CFTypeRef)kCMFormatDescriptionTransferFunction_ITU_R_709_2)) {
        snprintf(e->createErr, sizeof(e->createErr), "eye%d strict TransferFunction mismatch (see report)", eye);
        good = NO;
      }
      if (good && !q72e_set_strict_str(e, eye, e->sess[eye], kVTCompressionPropertyKey_YCbCrMatrix,
                                       "YCbCrMatrix",
                                       (CFTypeRef)kCMFormatDescriptionYCbCrMatrix_ITU_R_709_2)) {
        snprintf(e->createErr, sizeof(e->createErr), "eye%d strict YCbCrMatrix mismatch (see report)", eye);
        good = NO;
      }
      // Optional / observe-only rows: recorded, never gate creation.
      // RealTime is TYPED-CONFIGURABLE (Task 1.1 ABBA):
      // realtime_mode==1 forces RealTime=TRUE (diagnostic); ==2 forces
      // RealTime=FALSE (explicit, matches vt-pixel-scaling 6.84ms p95 arm);
      // 0 (default, compatibility) leaves the driver default untouched and
      // OBSERVES it, so legacy regions that measure lower latency on driver
      // default are unaffected. Either way the actual readback lands in
      // propReport.
      if (cfg->realtime_mode == 1) {
        q72e_set_optional(e, eye, e->sess[eye], kVTCompressionPropertyKey_RealTime,
                          "RealTime", kCFBooleanTrue, "CFBoolean");
      } else if (cfg->realtime_mode == 2) {
        q72e_set_optional(e, eye, e->sess[eye], kVTCompressionPropertyKey_RealTime,
                          "RealTime", kCFBooleanFalse, "CFBoolean");
      } else {
        q72e_observe(e, eye, e->sess[eye], kVTCompressionPropertyKey_RealTime,
                     "RealTime");
      }
      q72e_observe(e, eye, e->sess[eye], kVTCompressionPropertyKey_MaxFrameDelayCount,
                   "MaxFrameDelayCount");
      q72e_set_optional(e, eye, e->sess[eye], kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality,
                        "PrioritizeEncodingSpeedOverQuality", kCFBooleanTrue, "CFBoolean");
      NSNumber *gopDur = @(Q72E_GOP_DURATION_S);
      q72e_set_optional(e, eye, e->sess[eye], kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration,
                        "MaxKeyFrameIntervalDuration", (__bridge CFTypeRef)gopDur, "CFNumber");
      if (!good) {
        snprintf(gLastErr, sizeof(gLastErr), "%s", e->createErr);
        if (errbuf && errcap) snprintf(errbuf, errcap, "%s", e->createErr);
        if (propbuf && propcap) snprintf(propbuf, propcap, "%s", e->propReport);
        q72e_destroy(e); return -40 - eye;
      }
      // Hardware readback (fail closed on software). EncoderID descriptive only.
      CFTypeRef hw = NULL, ident = NULL;
      OSStatus hs = VTSessionCopyProperty(e->sess[eye], kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder, NULL, &hw);
      OSStatus is = VTSessionCopyProperty(e->sess[eye], kVTCompressionPropertyKey_EncoderID, NULL, &ident);
      BOOL hwYes = (!hs && hw && CFGetTypeID(hw) == CFBooleanGetTypeID() && CFEqual(hw, kCFBooleanTrue));
      {
        char hwrow[192];
        snprintf(hwrow, sizeof(hwrow), "eye%d|UsingHW|req=true|set=n/a|read=%d|exact=%d|actual=%s:%s\n",
                 eye, (int)hs, hwYes ? 1 : 0, q72e_cfkind(hw),
                 (hw && CFGetTypeID(hw) == CFBooleanGetTypeID())
                   ? (CFEqual(hw, kCFBooleanTrue) ? "true" : "false") : "");
        size_t used = strlen(e->propReport);
        size_t room = sizeof(e->propReport) > used + 1 ? sizeof(e->propReport) - used - 1 : 0;
        if (room) strncat(e->propReport, hwrow, room);
      }
      if (hw) CFRelease(hw);
      if (!hwYes) {
        snprintf(e->createErr, sizeof(e->createErr), "eye%d software encoder refused (UsingHW!=true)", eye);
        if (ident) CFRelease(ident);
        snprintf(gLastErr, sizeof(gLastErr), "%s", e->createErr);
        if (errbuf && errcap) snprintf(errbuf, errcap, "%s", e->createErr);
        if (propbuf && propcap) snprintf(propbuf, propcap, "%s", e->propReport);
        q72e_destroy(e); return -50 - eye;
      }
      if (!is && ident && CFGetTypeID(ident) == CFStringGetTypeID()) {
        e->encoderID[eye] = [(__bridge NSString *)ident copy];
        char idrow[256];
        NSString *ids = (__bridge NSString *)ident;
        snprintf(idrow, sizeof(idrow), "eye%d|EncoderID|req=descriptive|set=n/a|read=%d|exact=n/a|actual=CFString:%s\n",
                 eye, (int)is, [[ids substringToIndex:MIN((NSUInteger)80, ids.length)] UTF8String]);
        size_t used = strlen(e->propReport);
        size_t room = sizeof(e->propReport) > used + 1 ? sizeof(e->propReport) - used - 1 : 0;
        if (room) strncat(e->propReport, idrow, room);
      } else {
        char idrow[192];
        snprintf(idrow, sizeof(idrow), "eye%d|EncoderID|req=descriptive|set=n/a|read=%d|exact=n/a|actual=%s:\n",
                 eye, (int)is, q72e_cfkind(ident));
        size_t used = strlen(e->propReport);
        size_t room = sizeof(e->propReport) > used + 1 ? sizeof(e->propReport) - used - 1 : 0;
        if (room) strncat(e->propReport, idrow, room);
      }
      if (ident) CFRelease(ident);
      e->hwOK[eye] = YES;
      OSStatus prep = VTCompressionSessionPrepareToEncodeFrames(e->sess[eye]);
      if (prep) {
        snprintf(e->createErr, sizeof(e->createErr), "eye%d PrepareToEncodeFrames status=%d", eye, (int)prep);
        snprintf(gLastErr, sizeof(gLastErr), "%s", e->createErr);
        if (errbuf && errcap) snprintf(errbuf, errcap, "%s", e->createErr);
        if (propbuf && propcap) snprintf(propbuf, propcap, "%s", e->propReport);
        q72e_destroy(e); return -60 - eye;
      }
    }
    if (errbuf && errcap) snprintf(errbuf, errcap, "%s", "");
    if (propbuf && propcap) snprintf(propbuf, propcap, "%s", e->propReport);
    snprintf(gLastErr, sizeof(gLastErr), "%s", "");
    *out = e;
    return 0;
  }
}

int q72e_create(const q72e_cfg_t *cfg, q72e_frame_cb cb, void *ctx, q72e_t *out) {
  return q72e_create_verbose(cfg, cb, ctx, out, NULL, 0, NULL, 0);
}

size_t q72e_startup_report(q72e_t e, char *out, size_t cap) {
  if (!e || !out || !cap) return 0;
  pthread_mutex_lock(&e->lock);
  snprintf(out, cap, "%s", e->propReport);
  size_t n = strlen(out);
  pthread_mutex_unlock(&e->lock);
  return n;
}

void q72e_destroy(q72e_t e) {
  if (!e) return;
  pthread_mutex_lock(&e->lock);
  e->bad = 1; // quiesce: late callbacks fault out instead of delivering
  pthread_mutex_unlock(&e->lock);
  if (e->workq) { dispatch_sync(e->workq, ^{ }); e->workq = nil; }
  for (int eye = 0; eye < 2; eye++) {
    if (e->sess[eye]) {
      VTCompressionSessionCompleteFrames(e->sess[eye], kCMTimeInvalid);
      VTCompressionSessionInvalidate(e->sess[eye]);
      CFRelease(e->sess[eye]);
      e->sess[eye] = NULL;
    }
    if (e->hvcc[eye]) { CFRelease(e->hvcc[eye]); e->hvcc[eye] = NULL; }
    for (int i = 0; i < Q72E_POOL; i++) {
      if (e->slots[eye][i].pix) { CVPixelBufferRelease(e->slots[eye][i].pix); e->slots[eye][i].pix = NULL; }
      if (e->nv12pool[eye][i]) { CVPixelBufferRelease(e->nv12pool[eye][i]); e->nv12pool[eye][i] = NULL; }
    }
    e->encoderID[eye] = nil;
  }
  if (e->mcache) CFRelease(e->mcache);
  e->mps = nil; e->mq = nil; e->mdev = nil;
  pthread_mutex_destroy(&e->lock);
  free(e);
}

// Common encode submit for one eye. Caller holds NO lock.
// poolSlot: NV12 pool index (>=0) for bgra path, -1 for direct NV12.
static int q72e_encode_eye(struct q72e *e, int eye, uint64_t pair, int64_t pts,
                           CVPixelBufferRef pix, int poolSlot, int forceKey, uint32_t epoch) {
  int slot = -1;
  pthread_mutex_lock(&e->lock);
  if (e->bad) { pthread_mutex_unlock(&e->lock); return -100; } // destroy path: no delivery (handle retiring)
  for (int i = 0; i < Q72E_POOL; i++) if (!e->slots[eye][i].used) { slot = i; break; }
  if (slot < 0) { // unreachable via the pair-admission gate, but keep exactly-once: terminal now
    q72e_frame_cb tcb = e->cb; void *tctx = e->ctx;
    e->droppedEye[eye]++;
    pthread_mutex_unlock(&e->lock);
    q72e_deliver_terminal(tcb, tctx, eye, pair, pts, epoch, -12908);
    return 1; // eye busy: drop (latest-only)
  }
  e->slots[eye][slot].used = 1;
  e->slots[eye][slot].pair = pair;
  e->slots[eye][slot].pts = pts;
  e->slots[eye][slot].pix = CVPixelBufferRetain(pix);
  e->slots[eye][slot].poolSlot = poolSlot;
  e->slots[eye][slot].forceKey = forceKey;
  e->slots[eye][slot].epoch = epoch;
  VTCompressionSessionRef sess = e->sess[eye];
  pthread_mutex_unlock(&e->lock);
  uintptr_t tok = (((uintptr_t)epoch) << 32) | (((uintptr_t)(uint32_t)eye) << 16) | (uintptr_t)(uint32_t)slot;
  CFDictionaryRef props = NULL;
  CFDictionaryRef force = NULL;
  if (forceKey) {
    force = CFDictionaryCreate(NULL, (const void **)&kVTEncodeFrameOptionKey_ForceKeyFrame,
                               (const void **)&kCFBooleanTrue, 1, NULL, NULL);
    props = force;
  }
  OSStatus es = VTCompressionSessionEncodeFrame(sess, pix, CMTimeMake(pts, 1000000),
                                                CMTimeMake(1, Q72E_FPS), props, (void *)tok, NULL);
  if (force) CFRelease(force);
  if (es) {
    q72e_frame_cb tcb = NULL; void *tctx = NULL;
    pthread_mutex_lock(&e->lock);
    q72e_slot *s = &e->slots[eye][slot];
    if (s->used && s->pair == pair) {
      CVPixelBufferRelease(s->pix); s->pix = NULL;
      // Pool ownership: the BGRA caller (q72e_bgra_work) frees nv12busy[poolSlot]
      // exactly once for every rc!=0 return. Clearing here as well would
      // double-free / alias a newer frame that reused the pool index, so this
      // path intentionally does NOT touch nv12busy. The slot is retired
      // (used=0, poolSlot=-1) so the async output path can never clear it.
      s->used = 0; s->poolSlot = -1;
      if (es == kVTVideoEncoderNotReadyErr) { e->droppedEye[eye]++; }
      else if (!e->bad) { q72e_fault_locked(e, "EncodeFrame rejected"); }
      tcb = e->cb; tctx = e->ctx; // exactly-once terminal delivery below
    }
    pthread_mutex_unlock(&e->lock);
    // Synchronous VT reject still owes exactly one callback for the admitted
    // eye-frame (no VT output callback will ever come for this slot).
    q72e_deliver_terminal(tcb, tctx, eye, pair, pts, epoch, (int)es);
    return (es == kVTVideoEncoderNotReadyErr) ? 1 : -101;
  }
  pthread_mutex_lock(&e->lock);
  e->admittedEye[eye]++;
  pthread_mutex_unlock(&e->lock);
  return 0;
}

static BOOL q72e_nv12_ok(CVPixelBufferRef px, int W, int H) {
  if (!px) return NO;
  if (CVPixelBufferGetWidth(px) != (size_t)W || CVPixelBufferGetHeight(px) != (size_t)H) return NO;
  if (CVPixelBufferGetPixelFormatType(px) != kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange) return NO;
  return q72e_attach_ok(px, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2) &&
         q72e_attach_ok(px, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2) &&
         q72e_attach_ok(px, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2);
}

int q72e_submit_nv12_pair(q72e_t e, uint64_t pair_id, int64_t pts_us,
                          CVPixelBufferRef left_nv12, CVPixelBufferRef right_nv12) {
  if (!e || pair_id == 0) return -1;
  if (!q72e_nv12_ok(left_nv12, e->W, e->H) || !q72e_nv12_ok(right_nv12, e->W, e->H)) return -2;
  int forceKey = 0;
  uint32_t epoch = 0;
  pthread_mutex_lock(&e->lock);
  if (e->bad) { pthread_mutex_unlock(&e->lock); return -100; }
  // Per-pair latest-only BEFORE any GPU work or VT submit. Default depth 1:
  // EITHER eye busy -> drop the whole pair. Depth 2 (separate candidate via
  // q72e_set_max_inflight only): drop only when an eye already holds 2.
  // Counting (not any-used) keeps 1-in-flight behavior identical.
  for (int eye = 0; eye < 2; eye++) {
    int used = 0;
    for (int i = 0; i < Q72E_POOL; i++) if (e->slots[eye][i].used) used++;
    if (used >= e->maxInflight) { e->droppedPairs++; pthread_mutex_unlock(&e->lock); return 1; }
  }
  forceKey = e->forceKeyPending; e->forceKeyPending = 0;
  epoch = e->epoch;
  e->admittedPairs++;
  pthread_mutex_unlock(&e->lock);
  int rl = q72e_encode_eye(e, 0, pair_id, pts_us, left_nv12, -1, forceKey, epoch);
  int rr = q72e_encode_eye(e, 1, pair_id, pts_us, right_nv12, -1, forceKey, epoch);
  if (rl == 0 && rr == 0) return 0;
  // One eye raced busy after pair admission (should not happen: single
  // admission gate above, but VT reject is still terminal-per-eye). Count it.
  pthread_mutex_lock(&e->lock);
  e->droppedPairs++;
  pthread_mutex_unlock(&e->lock);
  return (rl < 0 || rr < 0) ? -101 : 1;
}

// Metal BGRA(IOSurface) -> pooled NV12, then encode. Runs on the serial work
// queue; admission (pool slot reserve) happens synchronously BEFORE dispatch
// so the latest-only decision costs no GPU work.
static void q72e_bgra_work(struct q72e *e, int eye, uint64_t pair, int64_t pts,
                           CVPixelBufferRef bgra, int poolSlot, int forceKey, uint32_t epoch) {
  CVPixelBufferRef dst = e->nv12pool[eye][poolSlot];
  BOOL ok = NO;
  CVPixelBufferLockBaseAddress(bgra, kCVPixelBufferLock_ReadOnly);
  CVPixelBufferLockBaseAddress(dst, 0);
  do {
    CVMetalTextureRef tSrc = NULL, tY = NULL, tUV = NULL;
    size_t bw = CVPixelBufferGetWidth(bgra), bh = CVPixelBufferGetHeight(bgra);
    if (CVMetalTextureCacheCreateTextureFromImage(NULL, e->mcache, bgra, NULL,
        MTLPixelFormatBGRA8Unorm, bw, bh, 0, &tSrc)) break;
    if (CVMetalTextureCacheCreateTextureFromImage(NULL, e->mcache, dst, NULL,
        MTLPixelFormatR8Unorm, (size_t)e->W, (size_t)e->H, 0, &tY)) { if (tSrc) CFRelease(tSrc); break; }
    if (CVMetalTextureCacheCreateTextureFromImage(NULL, e->mcache, dst, NULL,
        MTLPixelFormatRG8Unorm, (size_t)e->W / 2, (size_t)e->H / 2, 1, &tUV)) {
      if (tSrc) CFRelease(tSrc); if (tY) CFRelease(tY); break;
    }
    id<MTLTexture> src = CVMetalTextureGetTexture(tSrc);
    id<MTLTexture> dstY = CVMetalTextureGetTexture(tY);
    id<MTLTexture> dstUV = CVMetalTextureGetTexture(tUV);
    if (!src || !dstY || !dstUV) {
      if (tSrc) CFRelease(tSrc); if (tY) CFRelease(tY); if (tUV) CFRelease(tUV); break;
    }
    id<MTLCommandBuffer> cmd = [e->mq commandBuffer];
    id<MTLComputeCommandEncoder> enc = [cmd computeCommandEncoder];
    [enc setComputePipelineState:e->mps];
    [enc setTexture:src atIndex:0];
    [enc setTexture:dstY atIndex:1];
    [enc setTexture:dstUV atIndex:2];
    MTLSize tg = MTLSizeMake(16, 16, 1);
    MTLSize grid = MTLSizeMake(((NSUInteger)e->W + 15) / 16, ((NSUInteger)e->H + 15) / 16, 1);
    [enc dispatchThreadgroups:grid threadsPerThreadgroup:tg];
    [enc endEncoding];
    [cmd commit];
    [cmd waitUntilCompleted];
    ok = (cmd.status == MTLCommandBufferStatusCompleted);
    if (tSrc) CFRelease(tSrc); if (tY) CFRelease(tY); if (tUV) CFRelease(tUV);
  } while (0);
  CVPixelBufferUnlockBaseAddress(dst, 0);
  CVPixelBufferUnlockBaseAddress(bgra, kCVPixelBufferLock_ReadOnly);
  CVPixelBufferRelease(bgra); // worker-owned retain from submit
  if (!ok) {
    // Metal convert failure: exactly-once terminal callback for this eye.
    // GPU wait stays confined to this private serial queue (never the
    // submitter or a VT callback thread); failure here faults the handle and
    // the sibling eye's in-flight frame still completes with its own callback.
    q72e_frame_cb tcb = NULL; void *tctx = NULL;
    pthread_mutex_lock(&e->lock);
    e->nv12busy[eye][poolSlot] = 0;
    e->droppedEye[eye]++;
    if (!e->bad) q72e_fault_locked(e, "metal convert failed");
    tcb = e->cb; tctx = e->ctx;
    pthread_mutex_unlock(&e->lock);
    q72e_deliver_terminal(tcb, tctx, eye, pair, pts, epoch, -200);
    return;
  }
  int rc = q72e_encode_eye(e, eye, pair, pts, dst, poolSlot, forceKey, epoch);
  if (rc != 0) {
    // Single pool free for this BGRA reservation: q72e_encode_eye retires
    // the slot without touching nv12busy on sync reject (see above), and
    // touches nothing on the busy path, so this is the SOLE clear for all
    // rc!=0 outcomes. rc==0 transfers ownership to the slot; the async
    // output callback is then the sole clearer. No extra fault here:
    // encode_eye already faulted (or counted a drop) as appropriate, and a
    // second fault would overwrite the precise error identity.
    pthread_mutex_lock(&e->lock);
    e->nv12busy[eye][poolSlot] = 0;
    pthread_mutex_unlock(&e->lock);
  }
}

int q72e_submit_bgra_pair(q72e_t e, uint64_t pair_id, int64_t pts_us,
                          CVPixelBufferRef left_bgra, CVPixelBufferRef right_bgra) {
  if (!e || pair_id == 0) return -1;
  for (int k = 0; k < 2; k++) {
    CVPixelBufferRef px = k ? right_bgra : left_bgra;
    if (!px) return -2;
    if (CVPixelBufferGetWidth(px) != (size_t)e->W || CVPixelBufferGetHeight(px) != (size_t)e->H) return -2;
    if (CVPixelBufferGetPixelFormatType(px) != kCVPixelFormatType_32BGRA) return -2;
    if (!CVPixelBufferGetIOSurface(px)) return -2; // shared-IOSurface entry required
  }
  int slotL = -1, slotR = -1, forceKey = 0;
  uint32_t epoch = 0;
  pthread_mutex_lock(&e->lock);
  if (e->bad) { pthread_mutex_unlock(&e->lock); return -100; }
  for (int eye = 0; eye < 2; eye++) {
    int used = 0;
    for (int i = 0; i < Q72E_POOL; i++) if (e->slots[eye][i].used) used++;
    if (used >= e->maxInflight) { e->droppedPairs++; pthread_mutex_unlock(&e->lock); return 1; }
  }
  for (int i = 0; i < Q72E_POOL; i++) {
    if (slotL < 0 && !e->nv12busy[0][i]) slotL = i;
    if (slotR < 0 && !e->nv12busy[1][i]) slotR = i;
  }
  if (slotL < 0 || slotR < 0) { e->droppedPairs++; pthread_mutex_unlock(&e->lock); return 1; }
  e->nv12busy[0][slotL] = 1;
  e->nv12busy[1][slotR] = 1;
  forceKey = e->forceKeyPending; e->forceKeyPending = 0;
  epoch = e->epoch;
  e->admittedPairs++;
  CVPixelBufferRetain(left_bgra);
  CVPixelBufferRetain(right_bgra);
  struct q72e *ee = e;
  pthread_mutex_unlock(&e->lock);
  // Independent per-eye completion: two work items, same pair/PTS/epoch.
  dispatch_async(e->workq, ^{ q72e_bgra_work(ee, 0, pair_id, pts_us, left_bgra, slotL, forceKey, epoch); });
  dispatch_async(e->workq, ^{ q72e_bgra_work(ee, 1, pair_id, pts_us, right_bgra, slotR, forceKey, epoch); });
  return 0;
}

// Backpressure depth (separate 2-in-flight candidate). Default 1 preserves
// the sealed live profile and the native producer ABI (setter only; no
// q72e_cfg_t layout change). 2 is SAFE here: VT callbacks retire by slot
// token (order-independent, paired by pair_id downstream), each slot owns a
// distinct nv12 pool index freed exactly once, and Q72E_POOL (4) covers 2
// outstanding pairs per eye. Rejects anything but 1|2.
int q72e_set_max_inflight(q72e_t e, int n) {
  if (!e || (n != 1 && n != 2)) return -1;
  pthread_mutex_lock(&e->lock);
  e->maxInflight = n;
  pthread_mutex_unlock(&e->lock);
  return 0;
}

void q72e_request_keyframe(q72e_t e) {
  if (!e) return;
  pthread_mutex_lock(&e->lock);
  if (e->epoch < UINT32_MAX) e->epoch++; // simultaneous bump, both eyes
  e->forceKeyPending = 1;
  pthread_mutex_unlock(&e->lock);
}

uint32_t q72e_epoch(q72e_t e) {
  if (!e) return 0;
  pthread_mutex_lock(&e->lock);
  uint32_t v = e->epoch;
  pthread_mutex_unlock(&e->lock);
  return v;
}

size_t q72e_cached_hvcc(q72e_t e, int eye, const uint8_t **out) {
  if (out) *out = NULL;
  if (!e || eye < 0 || eye > 1) return 0;
  pthread_mutex_lock(&e->lock);
  CFDataRef d = e->hvcc[eye];
  if (d) { if (out) *out = CFDataGetBytePtr(d); }
  size_t n = d ? (size_t)CFDataGetLength(d) : 0;
  pthread_mutex_unlock(&e->lock);
  return n;
}

void q72e_stats(q72e_t e, q72e_stats_t *out) {
  if (!e || !out) return;
  pthread_mutex_lock(&e->lock);
  memset(out, 0, sizeof(*out));
  out->admitted_pairs = e->admittedPairs;
  out->dropped_pairs = e->droppedPairs;
  for (int i = 0; i < 2; i++) {
    out->admitted_eye[i] = e->admittedEye[i];
    out->completed_eye[i] = e->completedEye[i];
    out->key_eye[i] = e->keyEye[i];
    out->dropped_eye[i] = e->droppedEye[i];
    out->bytes_eye[i] = e->bytesEye[i];
  }
  out->epoch = e->epoch;
  out->bad = e->bad;
  snprintf(out->error, sizeof(out->error), "%s", e->error);
  pthread_mutex_unlock(&e->lock);
}
