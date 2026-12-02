// q72s_node.m — thin N-API async wrapper over q72s_async (coordinator hardware path).
// Electron paint handler passes the useSharedTexture IOSurface handle Buffer
// (8 bytes, same-process trusted copy, as in iosurface-stamp/ward-proof.cjs),
// a uint32 seq, and a JS callback. This module retains the surface via
// q72s_submit and delivers {seq,accepted,left,right,surfaceId,submitNs,
// completeNs,latencyMs,status} on the Metal completion thread marshalled
// through a threadsafe function. No CPU pixel lock, no hash, no polling, no
// guessed timestamps; no waitUntilCompleted. CPU-only geometry() works with
// no GPU. Not exercised by check.mjs (compile-only); coordinator runs it
// under the GO_GPU lock with the real offscreen BrowserWindow.
#define NAPI_VERSION 8
#include <node_api.h>
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#include <string.h>
#include "q72s_async.h"

static q72s_t gEngine = NULL;

typedef struct {
  napi_threadsafe_function tsfn;
  uint32_t seq;
} q72s_nctx;

typedef struct {
  uint32_t seq;
  int accepted;
  uint32_t left, right, sid;
  uint64_t submitNs, completeNs;
  int status;
} q72s_nres;

static void q72s_ncall(napi_env env, napi_value jsCb, void *ctx, void *data) {
  (void)ctx;
  q72s_nres *r = (q72s_nres *)data;
  napi_value nullv, obj, v, undef;
  napi_get_null(env, &nullv);
  napi_get_undefined(env, &undef);
  napi_create_object(env, &obj);
  napi_create_uint32(env, r->seq, &v); napi_set_named_property(env, obj, "seq", v);
  napi_create_uint32(env, (uint32_t)(r->accepted ? 1 : 0), &v); napi_set_named_property(env, obj, "accepted", v);
  napi_create_uint32(env, r->left, &v); napi_set_named_property(env, obj, "left", v);
  napi_create_uint32(env, r->right, &v); napi_set_named_property(env, obj, "right", v);
  napi_create_uint32(env, r->sid, &v); napi_set_named_property(env, obj, "surfaceId", v);
  napi_create_bigint_uint64(env, r->submitNs, &v); napi_set_named_property(env, obj, "submitNs", v);
  napi_create_bigint_uint64(env, r->completeNs, &v); napi_set_named_property(env, obj, "completeNs", v);
  double latMs = r->completeNs >= r->submitNs ? ((double)(r->completeNs - r->submitNs)) / 1e6 : -1.0;
  napi_create_double(env, latMs, &v); napi_set_named_property(env, obj, "latencyMs", v);
  napi_create_int32(env, r->status, &v); napi_set_named_property(env, obj, "status", v);
  napi_value callArgv[2] = { nullv, obj };
  napi_call_function(env, undef, jsCb, 2, callArgv, NULL);
  free(r);
}

static void q72s_ncb(void *ctx, uint32_t seq, int accepted, uint32_t left,
                     uint32_t right, uint32_t sid, uint64_t sNs, uint64_t cNs, int status) {
  q72s_nctx *n = (q72s_nctx *)ctx;
  q72s_nres *r = malloc(sizeof(*r));
  if (!r) return;
  r->seq = seq; r->accepted = accepted; r->left = left; r->right = right;
  r->sid = sid; r->submitNs = sNs; r->completeNs = cNs; r->status = status;
  napi_call_threadsafe_function(n->tsfn, r, napi_tsfn_nonblocking);
  // tsfn released in the js-call wrapper after delivery; keep simple: release here is unsafe
  // before delivery, so the finalizer below releases after close. We close after one call:
  napi_release_threadsafe_function(n->tsfn, napi_tsfn_release);
  free(n);
}

static napi_value q72s_fail(napi_env env, const char *msg) {
  napi_throw_error(env, NULL, msg);
  return NULL;
}

static napi_value submitFn(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t argc = 3;
    napi_value argv[3];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok) return q72s_fail(env, "arg parse failed");
    if (argc != 3) return q72s_fail(env, "submit(handleBuffer, seq, callback) requires 3 args");
    bool isBuf = false;
    if (napi_is_buffer(env, argv[0], &isBuf) != napi_ok || !isBuf) return q72s_fail(env, "handleBuffer must be a Buffer");
    void *bytes = NULL; size_t len = 0;
    if (napi_get_buffer_info(env, argv[0], &bytes, &len) != napi_ok) return q72s_fail(env, "buffer info failed");
    if (len != sizeof(IOSurfaceRef)) return q72s_fail(env, "handle Buffer must be sizeof(IOSurfaceRef)");
    uint32_t seq = 0;
    if (napi_get_value_uint32(env, argv[1], &seq) != napi_ok) return q72s_fail(env, "seq must be uint32");
    napi_value jsCb = argv[2];
    napi_valuetype t = napi_undefined;
    if (napi_typeof(env, jsCb, &t) != napi_ok || t != napi_function) return q72s_fail(env, "callback must be a function");
    IOSurfaceRef surf = NULL;
    memcpy(&surf, bytes, sizeof(surf));
    if (!surf) return q72s_fail(env, "null IOSurface handle");
    if (!gEngine) {
      if (q72s_create(&gEngine) != 0 || !gEngine) return q72s_fail(env, "engine create failed");
    }
    q72s_nctx *n = calloc(1, sizeof(*n));
    if (!n) return q72s_fail(env, "oom");
    n->seq = seq;
    napi_value workName;
    napi_create_string_utf8(env, "q72s-stamp", NAPI_AUTO_LENGTH, &workName);
    if (napi_create_threadsafe_function(env, jsCb, NULL, workName, 0, 1, NULL, NULL, n, q72s_ncall, &n->tsfn) != napi_ok) {
      free(n);
      return q72s_fail(env, "tsfn create failed");
    }
    int rc = q72s_submit(gEngine, surf, seq, 0x800u, n, q72s_ncb);
    if (rc == 1) { // dropped-busy: release tsfn, report via thrown error (caller offers next)
      napi_release_threadsafe_function(n->tsfn, napi_tsfn_abort);
      free(n);
      return q72s_fail(env, "dropped-busy: offer the next atlas");
    }
    if (rc != 0) {
      napi_release_threadsafe_function(n->tsfn, napi_tsfn_abort);
      free(n);
      return q72s_fail(env, "submit fatal (geometry or no device)");
    }
    napi_value v;
    napi_create_int32(env, 0, &v);
    return v;
  }
}

static napi_value geometryFn(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok) return q72s_fail(env, "arg parse failed");
  if (argc != 2) return q72s_fail(env, "geometry(w,h) requires 2 args");
  int32_t w = 0, h = 0;
  if (napi_get_value_int32(env, argv[0], &w) != napi_ok) return q72s_fail(env, "w must be int32");
  if (napi_get_value_int32(env, argv[1], &h) != napi_ok) return q72s_fail(env, "h must be int32");
  napi_value v;
  napi_create_int32(env, q72s_geometry_ok(w, h), &v);
  return v;
}

static napi_value initMod(napi_env env, napi_value exports) {
  napi_value fn;
  if (napi_create_function(env, "submit", NAPI_AUTO_LENGTH, submitFn, NULL, &fn) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "submit", fn) != napi_ok) return NULL;
  if (napi_create_function(env, "geometry", NAPI_AUTO_LENGTH, geometryFn, NULL, &fn) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "geometry", fn) != napi_ok) return NULL;
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, initMod)
