// pose-producer.m — Lane 72B LIVE pose-bound stereo test renderer (diagnostic).
//
// Renders an actual known procedural room/checker scene per eye from the
// CURRENT received pose (280-byte Q72P via q72n_read_pose) and submits exactly
// the rendered matrices with owned buffers. Physical diagnostic only: never
// prerecorded/restamped bytes, no Electron paint guess.
//
// Render path: owned IOSurface BGRA CVPixelBuffer pair -> CVMetalTextureCache
// textures -> ONE Metal command buffer (two compute dispatches, one per eye)
// -> waitUntilCompleted -> q72n_submit_bgra_pair with an immutable
// q72n_pose_t copy holding the SAME yawed C2W + capture frustum the shader
// used. Rays are generated in-shader from the true per-eye asymmetric P
// (full inverse-P unproject, no symmetric approximation).
//
// Signed camera-local Y yaw is applied to BOTH the actually rendered C2W and
// the stamped C2W (never the receiver pose). Whole-run yaw via --yaw-deg
// (separate runs for 0/+1/-1/+4/-4 preferred); in-run alternation via
// --yaw-cycle + --yaw-period-sec.
//
// Frustum: --frustum 0 = exact true P (default); 1 = candidate +6.67% H /
// +1.82% V widen; 2 = diagnostic wide +17% H / +12% V. The STAMPED P always
// equals the RENDERED P for the pair.
//
// Hardware runs are coordinator-gated: requires an enclosing GO_GPU file whose
// content starts with "<gate> " (same rule as driver_real / q72e_fixture).
// Build/compile is CPU-safe; any VT/Metal create happens only after the gate.
#import <Foundation/Foundation.h>
#import <CoreVideo/CoreVideo.h>
#import <IOSurface/IOSurface.h>
#import <Metal/Metal.h>
#include "q72n.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <stdint.h>
#include <math.h>
#include <time.h>
#include <unistd.h>
#include <libgen.h>

#define PP_MAX_PAIRS 900
#define PP_POSE_LEN 280

// ---- little-endian Q72P parse (wire.go PoseLen layout) ----
typedef struct {
  uint32_t seq;
  double sample_ms;
  uint32_t flags;
  float lcw[16], lpr[16], rcw[16], rpr[16];
} pp_pose_t;

static uint32_t pp_u32(const uint8_t *b) {
  uint32_t v; memcpy(&v, b, 4); return v;
}
static double pp_f64(const uint8_t *b) {
  uint64_t u; memcpy(&u, b, 8); double d; memcpy(&d, &u, 8); return d;
}
static float pp_f32(const uint8_t *b) {
  uint32_t u; memcpy(&u, b, 4); float f; memcpy(&f, &u, 4); return f;
}
static int pp_parse(const uint8_t *b, pp_pose_t *p) {
  if (memcmp(b, "Q72P", 4) != 0) return -1;
  // reserved word [20:24] must be zero per WIRE
  if (pp_u32(b + 20) != 0) return -2;
  p->seq = pp_u32(b + 4);
  p->sample_ms = pp_f64(b + 8);
  p->flags = pp_u32(b + 16);
  const float *dst[4] = {0};
  float *m[4] = {p->lcw, p->lpr, p->rcw, p->rpr};
  (void)dst;
  for (int k = 0; k < 4; k++)
    for (int j = 0; j < 16; j++) {
      float f = pp_f32(b + 24 + k * 64 + j * 4);
      if (!isfinite(f)) return -3;
      m[k][j] = f;
    }
  return 0;
}

// ---- column-major 4x4 math (double internally) ----
static void pp_f2d(const float *f, double *d) {
  for (int i = 0; i < 16; i++) d[i] = (double)f[i];
}
static void pp_d2f(const double *d, float *f) {
  for (int i = 0; i < 16; i++) f[i] = (float)d[i];
}
// C = A*B, column-major
static void pp_mul(const double *A, const double *B, double *C) {
  double t[16];
  for (int j = 0; j < 4; j++)
    for (int i = 0; i < 4; i++) {
      double s = 0;
      for (int k = 0; k < 4; k++) s += A[i + 4 * k] * B[k + 4 * j];
      t[i + 4 * j] = s;
    }
  memcpy(C, t, sizeof(t));
}
// Gauss-Jordan inverse, column-major. Returns 0 ok, -1 singular.
static int pp_inv(const double *M, double *O) {
  double a[4][8];
  for (int r = 0; r < 4; r++)
    for (int c = 0; c < 4; c++) a[r][c] = M[c * 4 + r];
  for (int r = 0; r < 4; r++)
    for (int c = 0; c < 4; c++) a[r][4 + c] = (r == c) ? 1.0 : 0.0;
  for (int c = 0; c < 4; c++) {
    int piv = c;
    double best = fabs(a[c][c]);
    for (int r = c + 1; r < 4; r++) {
      double v = fabs(a[r][c]);
      if (v > best) { best = v; piv = r; }
    }
    if (!(best > 1e-12)) return -1;
    if (piv != c)
      for (int k = 0; k < 8; k++) { double t = a[c][k]; a[c][k] = a[piv][k]; a[piv][k] = t; }
    double d = a[c][c];
    for (int k = 0; k < 8; k++) a[c][k] /= d;
    for (int r = 0; r < 4; r++) {
      if (r == c) continue;
      double f = a[r][c];
      if (f == 0) continue;
      for (int k = 0; k < 8; k++) a[r][k] -= f * a[c][k];
    }
  }
  for (int r = 0; r < 4; r++)
    for (int c = 0; c < 4; c++) O[c * 4 + r] = a[r][4 + c];
  return 0;
}

// ---- Metal compute shader: rays from true asymmetric P ----
static const char *kPPShader =
"#include <metal_stdlib>\n"
"using namespace metal;\n"
"struct PPUni { float4x4 invP; float4x4 c2w; uint seq; uint W; uint H; uint pad0; uint pad1; };\n"
"static float3 pp_ray(float2 ndc, constant PPUni &u) {\n"
"  float4 v = u.invP * float4(ndc.x, ndc.y, 1.0f, 1.0f);\n" // any fixed clip-z: exact ray for perspective P
"  v /= v.w;\n"
"  float3 vd = normalize(v.xyz);\n"
"  float3 wd = (u.c2w * float4(vd, 0.0f)).xyz;\n"
"  return normalize(wd);\n"
"}\n"
"static float pp_checker(float2 p) {\n"
"  float2 c = floor(p * 2.0f);\n" // 0.5 m checks
"  return fmod(c.x + c.y, 2.0f);\n"
"}\n"
"kernel void pp_eye(texture2d<float, access::write> dst [[texture(0)]],\n"
"                   constant PPUni &u [[buffer(0)]],\n"
"                   uint2 gid [[thread_position_in_grid]]) {\n"
"  if (gid.x >= u.W || gid.y >= u.H) return;\n"
"  float2 uv = (float2(gid) + 0.5f) / float2((float)u.W, (float)u.H);\n"
"  float2 ndc = float2(uv.x * 2.0f - 1.0f, 1.0f - uv.y * 2.0f);\n"
"  float3 ro = float3(u.c2w[3][0], u.c2w[3][1], u.c2w[3][2]);\n"
"  float3 rd = pp_ray(ndc, u);\n"
"  float tBest = 1e30f;\n"
"  float3 col = float3(0.10f, 0.12f, 0.16f);\n" // gradient base
"  col = mix(float3(0.05f,0.06f,0.09f), float3(0.16f,0.19f,0.24f), uv.y);\n"
"  float t;\n"
"  if (fabs(rd.y) > 1e-6f) {\n"
"    t = (-1.6f - ro.y) / rd.y;\n" // floor y=-1.6
"    if (t > 0.0f && t < tBest) { tBest = t;\n"
"      float3 hp = ro + rd * t;\n"
"      float ch = pp_checker(hp.xz);\n"
"      col = mix(float3(0.75f), float3(0.22f), ch);\n"
"      col *= 0.55f + 0.45f * clamp(1.0f - t / 14.0f, 0.0f, 1.0f);\n"
"    }\n"
"    t = (1.6f - ro.y) / rd.y;\n" // ceiling y=+1.6, dim + light bar
"    if (t > 0.0f && t < tBest) { tBest = t;\n"
"      float3 hp = ro + rd * t;\n"
"      col = float3(0.30f, 0.31f, 0.34f);\n"
"      if (fabs(hp.x) < 0.6f && hp.z > -3.0f && hp.z < -1.0f) col = float3(3.2f, 3.0f, 2.7f);\n" // lamp
"    }\n"
"  }\n"
"  if (fabs(rd.x) > 1e-6f) {\n"
"    t = ((rd.x > 0.0f ? 3.2f : -3.2f) - ro.x) / rd.x;\n"
"    if (t > 0.0f && t < tBest) { tBest = t;\n"
"      float3 hp = ro + rd * t;\n"
"      col = (rd.x > 0.0f) ? float3(0.55f, 0.16f, 0.14f) : float3(0.14f, 0.35f, 0.55f);\n"
"      col *= 0.6f + 0.4f * clamp(1.0f - t / 14.0f, 0.0f, 1.0f);\n"
"      (void)hp;\n"
"    }\n"
"  }\n"
"  if (fabs(rd.z) > 1e-6f) {\n"
"    t = (-5.0f - ro.z) / rd.z;\n" // far wall z=-5, quad accents
"    if (t > 0.0f && t < tBest) { tBest = t;\n"
"      float3 hp = ro + rd * t;\n"
"      col = float3(0.42f, 0.44f, 0.40f);\n"
"      if (fabs(hp.x + 1.2f) < 0.5f && fabs(hp.y - 0.2f) < 0.5f) col = float3(0.9f, 0.55f, 0.10f);\n"
"      if (fabs(hp.x - 1.2f) < 0.5f && fabs(hp.y - 0.2f) < 0.5f) col = float3(0.15f, 0.65f, 0.35f);\n"
"    }\n"
"  }\n"
"  { float3 sc = float3(0.5f, 0.0f, -2.0f) - ro;\n" // sphere cue at (0.5,0,-2) r=0.3
"    float b = dot(sc, rd);\n"
"    float cc = dot(sc, sc) - 0.09f;\n"
"    float hh = b * b - cc;\n"
"    if (hh > 0.0f) { float th = b - sqrt(hh); if (th > 0.0f && th < tBest) { tBest = th;\n"
"      float3 n = normalize((ro + rd * th) - float3(0.5f, 0.0f, -2.0f));\n"
"      col = float3(0.85f, 0.20f, 0.25f) * (0.35f + 0.65f * clamp(n.y * 0.5f + 0.5f, 0.0f, 1.0f));\n"
"    } }\n"
"  }\n"
"  float3 c = clamp(col, 0.0f, 1.0f);\n"
"  float b0 = c.b * 255.0f;\n"
"  if (gid.y == 0 && gid.x < 32u) {\n" // pose_seq identity bits: top-row blue LSB
"    uint bit = (u.seq >> gid.x) & 1u;\n"
"    b0 = floor(b0 / 2.0f) * 2.0f + float(bit);\n"
"  }\n"
"  dst.write(float4(c.r, c.g, b0 / 255.0f, 1.0f), gid);\n"
"}\n";

// ---- GO_GPU gate (same rule as driver_real / q72e_fixture) ----
static int pp_gate_ok(const char *gate, const char *laneDir, const char *exeDir) {
  if (!gate || !gate[0]) return 0;
  char cands[4][1024];
  int n = 0;
  if (laneDir && laneDir[0]) { snprintf(cands[n], sizeof(cands[n]), "%s/GO_GPU", laneDir); n++; }
  const char *envLane = getenv("Q72B_LANE_DIR");
  if (envLane && envLane[0] && n < 4) { snprintf(cands[n], sizeof(cands[n]), "%s/GO_GPU", envLane); n++; }
  if (n < 4) { snprintf(cands[n], sizeof(cands[n]), "GO_GPU"); n++; }
  if (exeDir && exeDir[0] && n < 4) { snprintf(cands[n], sizeof(cands[n]), "%s/GO_GPU", exeDir); n++; }
  size_t want = strlen(gate);
  char wantpfx[256];
  snprintf(wantpfx, sizeof(wantpfx), "%s ", gate);
  for (int i = 0; i < n; i++) {
    FILE *f = fopen(cands[i], "r");
    if (!f) continue;
    char buf[512];
    size_t r = fread(buf, 1, sizeof(buf) - 1, f);
    fclose(f);
    buf[r] = '\0';
    if (r > want && strncmp(buf, wantpfx, want + 1) == 0) return 1;
  }
  return 0;
}

static uint64_t pp_now_us(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000u + (uint64_t)ts.tv_nsec / 1000u;
}

static void pp_sleep_ns(long ns) {
  if (ns <= 0) return;
  struct timespec t;
  t.tv_sec = ns / 1000000000L;
  t.tv_nsec = ns % 1000000000L;
  nanosleep(&t, NULL);
}

static void usage(void) {
  fprintf(stderr,
    "usage: pose-producer --cert F --key F --gpu-gate ID [opts]\n"
    "  live pose-bound stereo procedural renderer (diagnostic; coordinator runs only)\n"
    "  --bind ADDR      default 192.168.2.1:4433 (exact native IP port)\n"
    "  --origin O       default http://127.0.0.1:60612 (bootstrap allowlist)\n"
    "  --pairs N        1..900 admitted pairs to submit (default 90)\n"
    "  --raster 0|1     0=1680x1760 1=1792x1792 (default 0)\n"
    "  --bitrate-mbps   25..30 (default 25)\n"
    "  --yaw-deg D      whole-run camera-local Y yaw applied to rendered+stamped C2W (default 0)\n"
    "  --yaw-cycle L    in-run phases e.g. 0,1,-1,4,-4 (default: whole-run yaw only)\n"
    "  --yaw-period-sec seconds per phase (default 5, used with --yaw-cycle)\n"
    "  --frustum 0|1|2  0 exact true P (default); 1 +6.67%%H/+1.82%%V; 2 wide +17%%H/+12%%V\n"
    "  --rate HZ        max render rate 1..90 (default 30; provisional low-rate diagnostic)\n"
    "  --max-sec S      wall-clock bound (default 120)\n"
    "  --jsonl PATH     identity/counter log (default ./pose-producer.jsonl)\n"
    "  --lane-dir DIR   provenance + GO_GPU candidate\n");
}

// yaw phase table (max 16 entries)
typedef struct { double vals[16]; int n; } yawtab_t;
static int parse_yaw_cycle(const char *s, yawtab_t *t) {
  t->n = 0;
  if (!s || !s[0]) return 0;
  char tmp[256];
  snprintf(tmp, sizeof(tmp), "%s", s);
  char *save = NULL;
  for (char *tok = strtok_r(tmp, ",", &save); tok; tok = strtok_r(NULL, ",", &save)) {
    if (t->n >= 16) return -1;
    char *end = NULL;
    double v = strtod(tok, &end);
    if (end == tok || !isfinite(v) || fabs(v) > 45.0) return -1;
    t->vals[t->n++] = v;
  }
  return t->n == 0 ? -1 : 0;
}

int main(int argc, char **argv) {
  const char *bind = "192.168.2.1:4433";
  const char *origin = "http://127.0.0.1:60612";
  const char *cert = NULL, *key = NULL, *gate = NULL, *laneDir = NULL;
  const char *jsonlPath = "pose-producer.jsonl";
  const char *yawCycleStr = NULL;
  int pairs = 90, raster = 0, bitrate = 25, frustum = 0;
  double yawDeg = 0.0, yawPeriodSec = 5.0, rate = 30.0, maxSec = 120.0;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--bind") && i + 1 < argc) bind = argv[++i];
    else if (!strcmp(argv[i], "--origin") && i + 1 < argc) origin = argv[++i];
    else if (!strcmp(argv[i], "--cert") && i + 1 < argc) cert = argv[++i];
    else if (!strcmp(argv[i], "--key") && i + 1 < argc) key = argv[++i];
    else if (!strcmp(argv[i], "--gpu-gate") && i + 1 < argc) gate = argv[++i];
    else if (!strcmp(argv[i], "--lane-dir") && i + 1 < argc) laneDir = argv[++i];
    else if (!strcmp(argv[i], "--jsonl") && i + 1 < argc) jsonlPath = argv[++i];
    else if (!strcmp(argv[i], "--yaw-cycle") && i + 1 < argc) yawCycleStr = argv[++i];
    else if (!strcmp(argv[i], "--pairs") && i + 1 < argc) pairs = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--raster") && i + 1 < argc) raster = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--bitrate-mbps") && i + 1 < argc) bitrate = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--frustum") && i + 1 < argc) frustum = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--yaw-deg") && i + 1 < argc) yawDeg = strtod(argv[++i], NULL);
    else if (!strcmp(argv[i], "--yaw-period-sec") && i + 1 < argc) yawPeriodSec = strtod(argv[++i], NULL);
    else if (!strcmp(argv[i], "--rate") && i + 1 < argc) rate = strtod(argv[++i], NULL);
    else if (!strcmp(argv[i], "--max-sec") && i + 1 < argc) maxSec = strtod(argv[++i], NULL);
    else { usage(); return 2; }
  }
  if (!cert || !cert[0] || !key || !key[0] || !gate || !gate[0] ||
      pairs < 1 || pairs > PP_MAX_PAIRS || (raster != 0 && raster != 1) ||
      bitrate < 25 || bitrate > 30 || frustum < 0 || frustum > 2 ||
      !isfinite(yawDeg) || fabs(yawDeg) > 45.0 ||
      !(rate >= 1.0 && rate <= 90.0) || !(maxSec > 0 && maxSec <= 600.0) ||
      !(yawPeriodSec > 0 && yawPeriodSec <= 120.0)) {
    printf("{\"tool\":\"pose-producer\",\"ok\":false,\"kind\":\"arg-validation\","
           "\"failureReasons\":[\"bad args (pairs 1..900, raster 0|1, bitrate 25..30, frustum 0|1|2, cert/key/gpu-gate required)\"]}\n");
    return 2;
  }
  yawtab_t phases;
  if (parse_yaw_cycle(yawCycleStr, &phases)) {
    printf("{\"tool\":\"pose-producer\",\"ok\":false,\"kind\":\"arg-validation\","
           "\"failureReasons\":[\"bad --yaw-cycle list\"]}\n");
    return 2;
  }
  char exeDir[1024] = {0};
  {
    const char *slash = strrchr(argv[0], '/');
    if (slash) { size_t k = (size_t)(slash - argv[0]); if (k > sizeof(exeDir)-1) k = sizeof(exeDir)-1; memcpy(exeDir, argv[0], k); }
    else exeDir[0] = '.';
  }
  if (!pp_gate_ok(gate, laneDir, exeDir)) {
    printf("{\"tool\":\"pose-producer\",\"ok\":false,\"kind\":\"go-gpu-gate\",\"measured\":false,"
           "\"failureReasons\":[\"missing enclosing GO_GPU with exact --gpu-gate: hardware runs are coordinator-gated\"]}\n");
    return 3;
  }
  int W = 0, H = 0;
  if (q72n_raster_dims(raster, &W, &H) || W <= 0) {
    printf("{\"tool\":\"pose-producer\",\"ok\":false,\"kind\":\"arg-validation\","
           "\"failureReasons\":[\"bad raster\"]}\n");
    return 2;
  }

  int exitCode = 0;
  @autoreleasepool {
    FILE *jl = fopen(jsonlPath, "w");
    if (!jl) { fprintf(stderr, "pose-producer: cannot open jsonl %s\n", jsonlPath); return 1; }

    id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
    if (!dev) {
      printf("{\"tool\":\"pose-producer\",\"ok\":false,\"kind\":\"encode-setup-failed\",\"measured\":false,"
             "\"failureReasons\":[\"no Metal device; hardware run is coordinator-only\"]}\n");
      fclose(jl);
      return 1;
    }
    const char *devName = [[dev name] UTF8String];
    NSError *merr = nil;
    id<MTLLibrary> lib = [dev newLibraryWithSource:@(kPPShader) options:nil error:&merr];
    if (!lib) {
      printf("{\"tool\":\"pose-producer\",\"ok\":false,\"kind\":\"encode-setup-failed\","
             "\"failureReasons\":[\"metal shader compile failed: %s\"]}\n",
             merr ? [[merr localizedDescription] UTF8String] : "unknown");
      fclose(jl);
      return 1;
    }
    id<MTLFunction> fn = [lib newFunctionWithName:@"pp_eye"];
    NSError *perr = nil;
    id<MTLComputePipelineState> pso = [dev newComputePipelineStateWithFunction:fn error:&perr];
    if (!pso) {
      printf("{\"tool\":\"pose-producer\",\"ok\":false,\"kind\":\"encode-setup-failed\","
             "\"failureReasons\":[\"metal pipeline failed: %s\"]}\n",
             perr ? [[perr localizedDescription] UTF8String] : "unknown");
      fclose(jl);
      return 1;
    }
    id<MTLCommandQueue> mq = [dev newCommandQueue];
    CVMetalTextureCacheRef tcache = NULL;
    if (CVMetalTextureCacheCreate(kCFAllocatorDefault, NULL, dev, NULL, &tcache)) {
      printf("{\"tool\":\"pose-producer\",\"ok\":false,\"kind\":\"encode-setup-failed\","
             "\"failureReasons\":[\"texture cache create failed\"]}\n");
      fclose(jl);
      return 1;
    }
    fprintf(jl, "{\"tool\":\"pose-producer\",\"ev\":\"startup\",\"bind\":\"%s\",\"origin\":\"%s\","
                "\"raster\":%d,\"WxH\":[%d,%d],\"bitrate\":%d,\"yaw_deg\":%.3f,"
                "\"yaw_cycle\":\"%s\",\"frustum\":%d,\"rate\":%.1f,\"draw_node\":\"%s\"}\n",
            bind, origin, raster, W, H, bitrate, yawDeg,
            yawCycleStr ? yawCycleStr : "whole-run", frustum, rate, devName ? devName : "?");
    fflush(jl);

    q72n_cfg_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    cfg.raster = raster;
    cfg.bitrate_mbps_per_eye = bitrate;
    cfg.start_transport = 1;
    snprintf(cfg.bind_ip, sizeof(cfg.bind_ip), "%s", bind);
    snprintf(cfg.cert_file, sizeof(cfg.cert_file), "%s", cert);
    snprintf(cfg.key_file, sizeof(cfg.key_file), "%s", key);
    snprintf(cfg.allowed_origins, sizeof(cfg.allowed_origins), "%s", origin);
    q72n_t *n = NULL;
    int crc = q72n_create(&cfg, &n);
    if (crc != 0 || !n) {
      fprintf(jl, "{\"tool\":\"pose-producer\",\"ev\":\"create-failed\",\"rc\":%d}\n", crc);
      fclose(jl);
      printf("{\"tool\":\"pose-producer\",\"ok\":false,\"kind\":\"encode-setup-failed\",\"measured\":false,"
             "\"failureReasons\":[\"q72n_create rc=%d; hardware run is coordinator-only\"]}\n", crc);
      return 1;
    }
    q72n_begin_session(n); // fresh viewer boundary before first admit

    double hx = 0.0, vy = 0.0; // frustum widen factors
    if (frustum == 1) { hx = 0.0667; vy = 0.0182; }
    else if (frustum == 2) { hx = 0.17; vy = 0.12; }

    long admitted = 0, rendered = 0, busy = 0, staleSub = 0, noPose = 0, staleSkip = 0;
    long badPose = 0, fatal = 0, idrReq = 0;
    uint32_t lastSeq = 0, lastIDRseq = 0, lastLogged = 0;
    long yawRendered[16] = {0}, yawAdmitted[16] = {0}, yawBusy[16] = {0};
    uint64_t t0 = pp_now_us();
    long step_ns = (long)(1e9 / rate);
    uint8_t pbuf[PP_POSE_LEN];
    while (admitted < pairs) {
      if ((double)(pp_now_us() - t0) / 1e6 > maxSec) break;
      int prc = q72n_read_pose(n, pbuf, sizeof(pbuf));
      if (prc == 0) { noPose++; pp_sleep_ns(2000000L); continue; }
      if (prc < 0) { fatal = prc; break; }
      pp_pose_t pose;
      if (pp_parse(pbuf, &pose)) { badPose++; pp_sleep_ns(2000000L); continue; }
      if (pose.seq == 0 || pose.seq <= lastSeq) { staleSkip++; pp_sleep_ns(2000000L); continue; }
      if ((pose.flags & 1u) && pose.seq != lastIDRseq) {
        q72n_request_keyframe(n); lastIDRseq = pose.seq; idrReq++;
      }
      // yaw for this pair: cycle phases by elapsed time, else whole-run yaw
      double yawUse = yawDeg;
      int phaseIdx = -1;
      if (phases.n > 0) {
        double el = (double)(pp_now_us() - t0) / 1e6;
        phaseIdx = (int)(el / yawPeriodSec) % phases.n;
        yawUse = phases.vals[phaseIdx];
      }
      double yawRad = yawUse * M_PI / 180.0;
      double cy = cos(yawRad), sy = sin(yawRad);
      double R[16] = {cy,0,-sy,0, 0,1,0,0, sy,0,cy,0, 0,0,0,1}; // camera-local Y

      // per-eye yawed C2W + frustum P (rendered == stamped)
      float outCW[2][16], outP[2][16];
      const float *inCW[2] = {pose.lcw, pose.rcw};
      const float *inP[2] = {pose.lpr, pose.rpr};
      int mOk = 1;
      double invP[2][16];
      for (int e = 0; e < 2 && mOk; e++) {
        double cw[16], cwr[16];
        pp_f2d(inCW[e], cw);
        pp_mul(cw, R, cwr);
        pp_d2f(cwr, outCW[e]);
        double P[16];
        pp_f2d(inP[e], P);
        P[0] /= (1.0 + hx);
        P[5] /= (1.0 + vy);
        pp_d2f(P, outP[e]);
        pp_f2d(outP[e], P); // Invert the exact serialized Float32 projection.
        if (pp_inv(P, invP[e])) mOk = 0; // singular projection: skip pair
      }
      if (!mOk) { badPose++; continue; }

      // owned per-pair buffers (encoder retains on admit; caller releases its ref)
      CVPixelBufferRef px[2] = {NULL, NULL};
      int allocOk = 1;
      for (int e = 0; e < 2 && allocOk; e++) {
        NSDictionary *attrs = @{(id)kCVPixelBufferIOSurfacePropertiesKey: @{}};
        if (CVPixelBufferCreate(kCFAllocatorDefault, (size_t)W, (size_t)H,
            kCVPixelFormatType_32BGRA, (__bridge CFDictionaryRef)attrs, &px[e]) || !px[e])
          allocOk = 0;
      }
      if (!allocOk) {
        for (int e = 0; e < 2; e++) if (px[e]) CVPixelBufferRelease(px[e]);
        fatal = -100; break;
      }
      uint64_t r0 = pp_now_us();
      id<MTLCommandBuffer> cb = [mq commandBuffer];
      int encOk = 1;
      for (int e = 0; e < 2 && encOk; e++) {
        CVMetalTextureRef tref = NULL;
        if (CVMetalTextureCacheCreateTextureFromImage(kCFAllocatorDefault, tcache,
            px[e], NULL, MTLPixelFormatBGRA8Unorm, (size_t)W, (size_t)H, 0, &tref) || !tref)
          { encOk = 0; break; }
        id<MTLTexture> tex = CVMetalTextureGetTexture(tref);
        if (!tex) { if (tref) CFRelease(tref); encOk = 0; break; }
        struct { float invP[16]; float c2w[16]; uint32_t seq; uint32_t W; uint32_t H; uint32_t p0; uint32_t p1; } uni;
        float invPf[16];
        pp_d2f(invP[e], invPf);
        memcpy(uni.invP, invPf, sizeof(uni.invP));
        memcpy(uni.c2w, outCW[e], sizeof(uni.c2w));
        uni.seq = pose.seq; uni.W = (uint32_t)W; uni.H = (uint32_t)H; uni.p0 = uni.p1 = 0;
        id<MTLComputeCommandEncoder> ce = [cb computeCommandEncoder];
        [ce setComputePipelineState:pso];
        [ce setTexture:tex atIndex:0];
        [ce setBytes:&uni length:sizeof(uni) atIndex:0];
        MTLSize tg = MTLSizeMake(16, 16, 1);
        MTLSize grid = MTLSizeMake(((NSUInteger)W + 15) / 16, ((NSUInteger)H + 15) / 16, 1);
        [ce dispatchThreadgroups:grid threadsPerThreadgroup:tg];
        [ce endEncoding];
        CFRelease(tref);
      }
      int renderOk = 0;
      uint64_t renderUs = 0;
      if (encOk) {
        [cb commit];
        [cb waitUntilCompleted]; // submit ONLY after this same command buffer completes
        renderUs = pp_now_us() - r0;
        renderOk = (cb.status == MTLCommandBufferStatusCompleted);
      }
      rendered++;
      if (phaseIdx >= 0) yawRendered[phaseIdx]++;
      if (!renderOk) {
        for (int e = 0; e < 2; e++) CVPixelBufferRelease(px[e]);
        fatal = -200; break;
      }
      // immutable pose copy carrying the EXACT rendered matrices
      q72n_pose_t qp;
      memset(&qp, 0, sizeof(qp));
      qp.pose_seq = pose.seq;
      qp.sample_ms = pose.sample_ms;
      qp.flags = pose.flags;
      memcpy(qp.left_cw, outCW[0], sizeof(qp.left_cw));
      memcpy(qp.left_proj, outP[0], sizeof(qp.left_proj));
      memcpy(qp.right_cw, outCW[1], sizeof(qp.right_cw));
      memcpy(qp.right_proj, outP[1], sizeof(qp.right_proj));
      int src = q72n_submit_bgra_pair(n, &qp, px[0], px[1]);
      // encoder retains its own refs on admit (rc 0); caller always drops its refs
      CVPixelBufferRelease(px[0]); CVPixelBufferRelease(px[1]);
      if (src == 0) {
        admitted++;
        lastSeq = pose.seq;
        if (phaseIdx >= 0) yawAdmitted[phaseIdx]++;
        if (admitted <= 3 || (admitted % 30) == 0 || pose.seq != lastLogged + 1) {
          uint32_t epoch = q72n_epoch(n);
          fprintf(jl, "{\"tool\":\"pose-producer\",\"ev\":\"submit\",\"pose_seq\":%u,"
                      "\"sample_ms\":%.3f,\"yaw_deg\":%.3f,\"frustum\":%d,\"render_us\":%llu,"
                      "\"rc\":0,\"epoch\":%u}\n",
                  pose.seq, pose.sample_ms, yawUse, frustum,
                  (unsigned long long)renderUs, epoch);
          fprintf(jl, "{\"tool\":\"pose-producer\",\"ev\":\"render-pose\",\"pose_seq\":%u,"
                      "\"epoch\":%u,\"sample_ms\":%.17g,\"gpu_completed\":true,\"capture_matrices\":[",
                  qp.pose_seq, epoch, qp.sample_ms);
          const float *exact[4] = {qp.left_cw, qp.left_proj, qp.right_cw, qp.right_proj};
          for (int m = 0; m < 4; m++) {
            fprintf(jl, "%s[", m ? "," : "");
            for (int z = 0; z < 16; z++) fprintf(jl, "%s%.9g", z ? "," : "", exact[m][z]);
            fputc(']', jl);
          }
          fputs("]}\n", jl);
          fflush(jl);
        }
        lastLogged = pose.seq;
      } else if (src == 1) {
        busy++;
        if (phaseIdx >= 0) yawBusy[phaseIdx]++;
        lastSeq = pose.seq; // latest-wins: do not re-render this pose
      } else if (src == 2) {
        staleSub++;
        lastSeq = pose.seq;
      } else {
        fatal = src; break;
      }
      // rate pace (deadline from pair start; bounded iterations only)
      pp_sleep_ns(step_ns - (long)((int64_t)(pp_now_us() - r0) * 1000LL));
    }

    q72n_stats_t st;
    q72n_stats(n, &st);
    if (phases.n > 0) {
      for (int k = 0; k < phases.n; k++)
        fprintf(jl, "{\"tool\":\"pose-producer\",\"ev\":\"yaw-summary\",\"yaw_deg\":%.3f,"
                    "\"rendered\":%ld,\"admitted\":%ld,\"busy\":%ld}\n",
                phases.vals[k], yawRendered[k], yawAdmitted[k], yawBusy[k]);
    } else {
      fprintf(jl, "{\"tool\":\"pose-producer\",\"ev\":\"yaw-summary\",\"yaw_deg\":%.3f,"
                  "\"rendered\":%ld,\"admitted\":%ld,\"busy\":%ld}\n",
              yawDeg, rendered, admitted, busy);
    }
    fprintf(jl, "{\"tool\":\"pose-producer\",\"ev\":\"summary\",\"pairs\":%d,\"admitted\":%ld,"
                "\"busy\":%d,\"staleSubmit\":%ld,\"noPose\":%ld,\"staleSkip\":%ld,\"badPose\":%ld,"
                "\"idrReq\":%ld,\"fatal\":%ld,\"sentL\":%llu,\"sentR\":%llu,\"faults\":%llu,"
                "\"rekeys\":%llu,\"epoch\":%u,\"lastPoseSeq\":%u,\"staleNow\":%d}\n",
            pairs, admitted, (int)busy, staleSub, noPose, staleSkip, badPose, idrReq, fatal,
            (unsigned long long)st.sent_eye[0], (unsigned long long)st.sent_eye[1],
            (unsigned long long)st.faults, (unsigned long long)st.rekeys, st.epoch,
            st.last_pose_seq, q72n_pose_stale(n));
    fclose(jl);
    q72n_destroy(n);
    if (tcache) CFRelease(tcache);
    printf("{\"tool\":\"pose-producer\",\"ok\":%s,\"synthetic\":false,\"livePoseBound\":true,"
           "\"pairs\":%d,\"admitted\":%ld,\"busy\":%d,\"fatal\":%ld,\"sentL\":%llu,\"sentR\":%llu,"
           "\"faults\":%llu,\"rekeys\":%llu,\"epoch\":%u,"
           "\"note\":\"live pose-bound procedural renderer; hardware run was coordinator-gated\"}\n",
           fatal ? "false" : "true", pairs, admitted, (int)busy, fatal,
           (unsigned long long)st.sent_eye[0], (unsigned long long)st.sent_eye[1],
           (unsigned long long)st.faults, (unsigned long long)st.rekeys, st.epoch);
    exitCode = fatal ? 1 : 0;
  }
  return exitCode;
}
