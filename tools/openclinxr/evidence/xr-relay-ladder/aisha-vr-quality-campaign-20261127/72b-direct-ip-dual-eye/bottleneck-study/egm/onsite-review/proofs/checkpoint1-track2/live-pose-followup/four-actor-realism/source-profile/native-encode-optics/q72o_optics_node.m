// q72o_optics_node.m — thin N-API async wrapper over q72o_hevc (coordinator HW).
// Electron paint handler passes the useSharedTexture IOSurface handle Buffer
// (8 bytes, same-process trusted copy), a uint32 seq (pose_seq), and a JS
// callback. The adapter retains the composed 3584x1824 surface for the
// gate+crop window, validates the top-guard stamp on a Metal completion
// thread, crops on its private serial queue (origins L(0,16) R(1792,16)), and
// submits to the sealed sibling dual-VT encoder. Delivery marshals the full
// native span + per-eye VT bytes + EXAK write flags through a threadsafe
// function. No composed CPU map, no polling, no guessed timestamps; no
// waitUntilCompleted anywhere in this file (the single confined wait lives in
// stage/q72o_hevc.m on its private serial queue only). CPU-only geometry()
// works with no GPU. Compile-only on worker.
//
// Extra exports vs the pinned guard wrapper (stage reference, never edited):
// - armExak(seq, outDir): arm the single EXAK Annex-B export (outDir must be
//   an existing directory; re-arm replaces). Returns 0 armed.
// - requestKey(): explicit rekey passthrough (next admitted pair is IDR on
//   both eyes). Call after warm draws, before the EXAK submit.
// - The submit callback result object gains exakWrL/exakWrR (1 iff the
//   accepted pair is the armed EXAK seq AND the per-eye .h265 file was
//   written within caps). No raw metadata tokens cross the bridge: the
//   object carries NO IOSurface handle bytes and NO surface id.
#define NAPI_VERSION 8
#include <node_api.h>
#import <Foundation/Foundation.h>
#import <IOSurface/IOSurface.h>
#include <string.h>
#include "q72o_hevc.h"

static q72o_hevc_t gOptics = NULL;

typedef struct {
  napi_threadsafe_function tsfn;
  uint32_t seq;
} q72o_hnctx;

typedef struct {
  uint32_t seq;
  int accepted;
  uint32_t left, right;
  uint64_t sS, gR, pR, vS, cL, cR;
  int64_t pts;
  uint64_t pair;
  size_t bL, bR;
  int kL, kR, exakL, exakR, status;
} q72o_hnres;

static void q72o_hncall(napi_env env, napi_value jsCb, void *ctx, void *data) {
  (void)ctx;
  q72o_hnres *r = (q72o_hnres *)data;
  napi_value nullv, obj, v, undef;
  napi_get_null(env, &nullv);
  napi_get_undefined(env, &undef);
  napi_create_object(env, &obj);
  napi_create_uint32(env, r->seq, &v); napi_set_named_property(env, obj, "seq", v);
  napi_create_uint32(env, (uint32_t)(r->accepted ? 1 : 0), &v); napi_set_named_property(env, obj, "accepted", v);
  napi_create_uint32(env, r->left, &v); napi_set_named_property(env, obj, "left", v);
  napi_create_uint32(env, r->right, &v); napi_set_named_property(env, obj, "right", v);
  napi_create_bigint_uint64(env, r->sS, &v); napi_set_named_property(env, obj, "stampSubmitNs", v);
  napi_create_bigint_uint64(env, r->gR, &v); napi_set_named_property(env, obj, "gateReadyNs", v);
  napi_create_bigint_uint64(env, r->pR, &v); napi_set_named_property(env, obj, "pixelsReadyNs", v);
  napi_create_bigint_uint64(env, r->vS, &v); napi_set_named_property(env, obj, "vtSubmitNs", v);
  napi_create_bigint_uint64(env, r->cL, &v); napi_set_named_property(env, obj, "cbLNs", v);
  napi_create_bigint_uint64(env, r->cR, &v); napi_set_named_property(env, obj, "cbRNs", v);
  double latMs = r->cR >= r->sS ? ((double)(r->cR - r->sS)) / 1e6 : -1.0;
  napi_create_double(env, latMs, &v); napi_set_named_property(env, obj, "latencyMs", v);
  napi_create_bigint_int64(env, r->pts, &v); napi_set_named_property(env, obj, "ptsUs", v);
  napi_create_bigint_uint64(env, r->pair, &v); napi_set_named_property(env, obj, "pairId", v);
  napi_create_bigint_uint64(env, (uint64_t)r->bL, &v); napi_set_named_property(env, obj, "bytesL", v);
  napi_create_bigint_uint64(env, (uint64_t)r->bR, &v); napi_set_named_property(env, obj, "bytesR", v);
  napi_create_int32(env, r->kL, &v); napi_set_named_property(env, obj, "keyL", v);
  napi_create_int32(env, r->kR, &v); napi_set_named_property(env, obj, "keyR", v);
  napi_create_int32(env, r->exakL, &v); napi_set_named_property(env, obj, "exakWrL", v);
  napi_create_int32(env, r->exakR, &v); napi_set_named_property(env, obj, "exakWrR", v);
  napi_create_int32(env, r->status, &v); napi_set_named_property(env, obj, "status", v);
  napi_value callArgv[2] = { nullv, obj };
  napi_call_function(env, undef, jsCb, 2, callArgv, NULL);
  free(r);
}

static void q72o_hncb(void *ctx, uint32_t seq, int accepted, uint32_t left,
                      uint32_t right, uint64_t sS, uint64_t gR,
                      uint64_t pR, uint64_t vS, uint64_t cL, uint64_t cR,
                      int64_t pts, uint64_t pair, size_t bL, size_t bR,
                      int kL, int kR, int exakL, int exakR, int status) {
  q72o_hnctx *n = (q72o_hnctx *)ctx;
  q72o_hnres *r = malloc(sizeof(*r));
  if (!r) return;
  r->seq = seq; r->accepted = accepted; r->left = left; r->right = right;
  r->sS = sS; r->gR = gR; r->pR = pR; r->vS = vS;
  r->cL = cL; r->cR = cR; r->pts = pts; r->pair = pair;
  r->bL = bL; r->bR = bR; r->kL = kL; r->kR = kR;
  r->exakL = exakL; r->exakR = exakR; r->status = status;
  napi_call_threadsafe_function(n->tsfn, r, napi_tsfn_nonblocking);
  napi_release_threadsafe_function(n->tsfn, napi_tsfn_release);
  free(n);
}

static napi_value q72o_hfail(napi_env env, const char *msg) {
  napi_throw_error(env, NULL, msg);
  return NULL;
}

static napi_value submitFn(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t argc = 3;
    napi_value argv[3];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok) return q72o_hfail(env, "arg parse failed");
    if (argc != 3) return q72o_hfail(env, "submit(handleBuffer, seq, callback) requires 3 args");
    bool isBuf = false;
    if (napi_is_buffer(env, argv[0], &isBuf) != napi_ok || !isBuf) return q72o_hfail(env, "handleBuffer must be a Buffer");
    void *bytes = NULL; size_t len = 0;
    if (napi_get_buffer_info(env, argv[0], &bytes, &len) != napi_ok) return q72o_hfail(env, "buffer info failed");
    if (len != sizeof(IOSurfaceRef)) return q72o_hfail(env, "handle Buffer must be sizeof(IOSurfaceRef)");
    uint32_t seq = 0;
    if (napi_get_value_uint32(env, argv[1], &seq) != napi_ok) return q72o_hfail(env, "seq must be uint32");
    napi_value jsCb = argv[2];
    napi_valuetype t = napi_undefined;
    if (napi_typeof(env, jsCb, &t) != napi_ok || t != napi_function) return q72o_hfail(env, "callback must be a function");
    IOSurfaceRef surf = NULL;
    memcpy(&surf, bytes, sizeof(surf));
    if (!surf) return q72o_hfail(env, "null IOSurface handle");
    if (!gOptics) {
      if (q72o_hevc_create(&gOptics) != 0 || !gOptics) return q72o_hfail(env, "optics adapter create failed");
    }
    q72o_hnctx *n = calloc(1, sizeof(*n));
    if (!n) return q72o_hfail(env, "oom");
    n->seq = seq;
    napi_value workName;
    napi_create_string_utf8(env, "q72o-optics", NAPI_AUTO_LENGTH, &workName);
    if (napi_create_threadsafe_function(env, jsCb, NULL, workName, 0, 1, NULL, NULL, n, q72o_hncall, &n->tsfn) != napi_ok) {
      free(n);
      return q72o_hfail(env, "tsfn create failed");
    }
    int rc = q72o_hevc_submit(gOptics, surf, seq, n, q72o_hncb);
    if (rc == 1) {
      napi_release_threadsafe_function(n->tsfn, napi_tsfn_abort);
      free(n);
      return q72o_hfail(env, "dropped-busy: offer the next composed surface");
    }
    if (rc != 0) {
      napi_release_threadsafe_function(n->tsfn, napi_tsfn_abort);
      free(n);
      return q72o_hfail(env, "submit fatal (geometry or no device)");
    }
    napi_value v;
    napi_create_int32(env, 0, &v);
    return v;
  }
}

static napi_value geometryFn(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok) return q72o_hfail(env, "arg parse failed");
  if (argc != 2) return q72o_hfail(env, "geometry(w,h) requires 2 args");
  int32_t w = 0, h = 0;
  if (napi_get_value_int32(env, argv[0], &w) != napi_ok) return q72o_hfail(env, "w must be int32");
  if (napi_get_value_int32(env, argv[1], &h) != napi_ok) return q72o_hfail(env, "h must be int32");
  napi_value v;
  napi_create_int32(env, q72o_hevc_geometry_ok(w, h), &v);
  return v;
}

static napi_value armExakFn(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    size_t argc = 2;
    napi_value argv[2];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok) return q72o_hfail(env, "arg parse failed");
    if (argc != 2) return q72o_hfail(env, "armExak(seq, outDir) requires 2 args");
    uint32_t seq = 0;
    if (napi_get_value_uint32(env, argv[0], &seq) != napi_ok) return q72o_hfail(env, "seq must be uint32");
    char dir[1024];
    size_t dirLen = 0;
    if (napi_get_value_string_utf8(env, argv[1], dir, sizeof(dir), &dirLen) != napi_ok) return q72o_hfail(env, "outDir must be a string");
    if (!gOptics) {
      if (q72o_hevc_create(&gOptics) != 0 || !gOptics) return q72o_hfail(env, "optics adapter create failed");
    }
    int rc = q72o_hevc_arm_exak(gOptics, seq, dir);
    if (rc != 0) return q72o_hfail(env, "armExak refused (bad seq, not a directory, or slot busy)");
    napi_value v;
    napi_create_int32(env, 0, &v);
    return v;
  }
}

static napi_value requestKeyFn(napi_env env, napi_callback_info info) {
  @autoreleasepool {
    (void)info;
    if (!gOptics) {
      if (q72o_hevc_create(&gOptics) != 0 || !gOptics) return q72o_hfail(env, "optics adapter create failed");
    }
    q72o_hevc_request_key(gOptics);
    napi_value v;
    napi_create_int32(env, 0, &v);
    return v;
  }
}

static napi_value initMod(napi_env env, napi_value exports) {
  napi_value fn;
  if (napi_create_function(env, "submit", NAPI_AUTO_LENGTH, submitFn, NULL, &fn) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "submit", fn) != napi_ok) return NULL;
  if (napi_create_function(env, "geometry", NAPI_AUTO_LENGTH, geometryFn, NULL, &fn) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "geometry", fn) != napi_ok) return NULL;
  if (napi_create_function(env, "armExak", NAPI_AUTO_LENGTH, armExakFn, NULL, &fn) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "armExak", fn) != napi_ok) return NULL;
  if (napi_create_function(env, "requestKey", NAPI_AUTO_LENGTH, requestKeyFn, NULL, &fn) != napi_ok) return NULL;
  if (napi_set_named_property(env, exports, "requestKey", fn) != napi_ok) return NULL;
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, initMod)
