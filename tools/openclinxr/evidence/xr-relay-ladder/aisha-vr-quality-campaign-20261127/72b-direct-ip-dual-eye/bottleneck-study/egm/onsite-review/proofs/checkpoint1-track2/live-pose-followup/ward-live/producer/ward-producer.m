// ward-producer.m — Lane 72B LIVE Ward pose-bound stereo producer (diagnostic).
//
// Real sealed Aisha Ward pixels, bound per frame to the exact completed ward
// pose. The Ward draws in headed Chrome (orig-lane ward-server.mjs + ward.mjs
// render({views,frame}), 4x MSAA bound, pinned actor, live speech timeline);
// in the SAME task the in-page driver crops per-eye regions and readbacks
// pixels (drawImage+getImageData: the GPU-completion fence for that pose),
// then POSTs raw RGBA (left+right) to this process over loopback HTTP with the
// pose_seq echo. This process verifies the echo, swizzle-copies into owned
// IOSurface-backed 32BGRA CVPixelBuffers, and submits via q72n_submit_bgra_pair
// with an immutable q72n_pose_t holding the EXACT float32 matrices the page
// rendered (camera-local Y yaw + wide frustum, %.9g-exact across IPC).
//
// Any seq mismatch / late / malformed frame is counted and NEVER submitted:
// no silent dropped-pose association. GPU transfer + CPU copies are measured
// honestly (page render/readback ms, stage->POST ipc us, native copy us);
// no zero-copy claim.
//
// Data plane is page<->native direct (binary POST, no base64, no per-frame
// CDP). Node ward-renderer.mjs owns the control plane only (ward-server +
// Chrome spawn + one-shot CDP inject).
//
// Hardware runs are coordinator-gated: requires an enclosing GO_GPU file
// whose content starts with "<gate> " (same rule as pose-producer).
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
#include <signal.h>
#include <pthread.h>
#include <errno.h>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>

#define WP_MAX_PAIRS 4200
#define WP_POSE_LEN 280
#define WP_HTTP_CAP 8192

// ---- little-endian Q72P parse (wire.go PoseLen layout) ----
typedef struct {
  uint32_t seq;
  double sample_ms;
  uint32_t flags;
  float lcw[16], lpr[16], rcw[16], rpr[16];
} wp_pose_t;

static uint32_t wp_u32(const uint8_t *b) {
  uint32_t v; memcpy(&v, b, 4); return v;
}
static double wp_f64(const uint8_t *b) {
  uint64_t u; memcpy(&u, b, 8); double d; memcpy(&d, &u, 8); return d;
}
static float wp_f32(const uint8_t *b) {
  uint32_t u; memcpy(&u, b, 4); float f; memcpy(&f, &u, 4); return f;
}
static int wp_parse(const uint8_t *b, wp_pose_t *p) {
  if (memcmp(b, "Q72P", 4) != 0) return -1;
  if (wp_u32(b + 20) != 0) return -2;
  p->seq = wp_u32(b + 4);
  p->sample_ms = wp_f64(b + 8);
  p->flags = wp_u32(b + 16);
  float *m[4] = {p->lcw, p->lpr, p->rcw, p->rpr};
  for (int k = 0; k < 4; k++)
    for (int j = 0; j < 16; j++) {
      float f = wp_f32(b + 24 + k * 64 + j * 4);
      if (!isfinite(f)) return -3;
      m[k][j] = f;
    }
  return 0;
}

// ---- column-major 4x4 math (double internally) ----
static void wp_f2d(const float *f, double *d) {
  for (int i = 0; i < 16; i++) d[i] = (double)f[i];
}
static void wp_d2f(const double *d, float *f) {
  for (int i = 0; i < 16; i++) f[i] = (float)d[i];
}
static void wp_mul(const double *A, const double *B, double *C) {
  double t[16];
  for (int j = 0; j < 4; j++)
    for (int i = 0; i < 4; i++) {
      double s = 0;
      for (int k = 0; k < 4; k++) s += A[i + 4 * k] * B[k + 4 * j];
      t[i + 4 * j] = s;
    }
  memcpy(C, t, sizeof(t));
}

// ---- shared ingest state (HTTP server thread <-> submit loop) ----
typedef struct {
  pthread_mutex_t lock;
  pthread_cond_t cond;
  int stop;                 // shutdown requested
  int W, H;                 // per-eye raster
  // staged pose (exactly one in flight)
  int staged_valid;
  uint32_t staged_seq;
  double staged_sample_ms;
  uint32_t staged_flags;
  double staged_yaw;
  float staged_m[4][16];    // L_C2W, L_P, R_C2W, R_P (exact submit/render matrices)
  uint64_t staged_us;       // stage timestamp (ipc wait origin)
  int pose_consumed;        // page GET /pose delivered it
  // completed frame from page
  int frame_ready;
  int atlas_bottom_up;
  uint32_t frame_seq;
  double page_render_ms, page_readback_ms;
  uint64_t frame_arrival_us, frame_header_us, pose_handoff_us;
  uint8_t *frame_buf;       // 2*W*H*4 RGBA (left ++ right)
  size_t frame_cap;
  // page readiness
  int page_ready;
  char page_receipt[1024];
  // counters
  long late_frames, bad_frames, ready_posts;
} wp_ingest_t;

static uint64_t wp_now_us(void) {
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return (uint64_t)ts.tv_sec * 1000000u + (uint64_t)ts.tv_nsec / 1000u;
}

static volatile sig_atomic_t wp_sig = 0;
static void wp_on_sig(int s) { (void)s; wp_sig = 1; }

// ---- minimal HTTP/1.1 loopback server (POSIX sockets, keep-alive) ----
typedef struct { wp_ingest_t *ing; int fd; char prefix[34]; } wp_srv_t;
/* One request at a time on the owned loopback server. */
static char wp_request_origin[64];

static ssize_t wp_send_all(int fd, const void *buf, size_t n) {
  const uint8_t *p = buf;
  size_t off = 0;
  while (off < n) {
    ssize_t w = send(fd, p + off, n - off, 0);
    if (w <= 0) {
      if (w < 0 && errno == EINTR) continue;
      return -1;
    }
    off += (size_t)w;
  }
  return (ssize_t)off;
}

static void wp_reply(int fd, int code, const char *ctype, const void *body, size_t n, int close_it) {
  const char *msg = code == 200 ? "OK" : code == 204 ? "No Content" : code == 400 ? "Bad Request"
    : code == 404 ? "Not Found" : code == 409 ? "Conflict" : code == 410 ? "Gone" : "Error";
  char cors[320] = "";
  if (wp_request_origin[0]) {
    snprintf(cors, sizeof(cors), "Access-Control-Allow-Origin: %s\r\n"
      "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n"
      "Access-Control-Allow-Headers: content-type,x-pose-seq,x-render-ms,x-readback-ms,x-layout,x-atlas,x-eye,x-capture\r\n"
      "Access-Control-Max-Age: 600\r\nVary: Origin\r\n", wp_request_origin);
  }
  (void)close_it;
  char h[512];
  int hl = snprintf(h, sizeof(h),
    "HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %zu\r\nConnection: close\r\n%s\r\n",
    code, msg, ctype ? ctype : "text/plain", n, cors);
  wp_send_all(fd, h, (size_t)hl);
  if (n) wp_send_all(fd, body, n);
}

// Print one float[16] as JSON array with %.9g (float32 round-trip exact).
static int wp_print_f16(char *dst, size_t cap, const float *m) {
  size_t o = 0;
  o += snprintf(dst + o, cap - o, "[");
  for (int i = 0; i < 16; i++) {
    o += snprintf(dst + o, cap - o, "%s%.9g", i ? "," : "", (double)m[i]);
    if (o >= cap - 32) return -1;
  }
  o += snprintf(dst + o, cap - o, "]");
  return (int)o;
}

static void wp_handle_conn(wp_srv_t *srv, int cfd) {
  wp_ingest_t *ing = srv->ing;
  uint8_t hdr[WP_HTTP_CAP + 1];
  // Idle keep-alive must not block shutdown: 2 s recv timeout; the page
  // transparently reconnects (every mismatch/drop is counted downstream).
  struct timeval rtv = {2, 0};
  setsockopt(cfd, SOL_SOCKET, SO_RCVTIMEO, &rtv, sizeof(rtv));
  for (;;) {
    wp_request_origin[0] = 0;
    // read until end of headers
    size_t hn = 0;
    int complete = 0;
    while (!complete) {
      if (hn >= sizeof(hdr) - 1) goto close_conn;
      ssize_t r = recv(cfd, hdr + hn, sizeof(hdr) - 1 - hn, 0);
      if (r <= 0) goto close_conn;
      hn += (size_t)r;
      hdr[hn] = '\0';
      if (strstr((char *)hdr, "\r\n\r\n")) complete = 1;
    }
    const uint64_t header_us = wp_now_us();
    char *eoh = strstr((char *)hdr, "\r\n\r\n");
    size_t hlen = (size_t)(eoh - (char *)hdr) + 4;
    char method[8] = {0}, target[128] = {0};
    if (sscanf((char *)hdr, "%7s %127s", method, target) != 2) {
      wp_reply(cfd, 400, "text/plain", "bad request", 11, 1);
      goto close_conn;
    }
    const size_t prefix_len = strlen(srv->prefix);
    if (strncmp(target, srv->prefix, prefix_len) || target[prefix_len] != '/') {
      wp_reply(cfd, 404, "text/plain", "not found", 9, 1);
      goto close_conn;
    }
    memmove(target, target + prefix_len, strlen(target + prefix_len) + 1);
    size_t content_len = 0;
    long x_seq = -1;
    int atlas_bottom_up = 0;
    double x_render = 0, x_readback = 0;
    char *line = strtok((char *)hdr, "\r\n");
    for (; line; line = strtok(NULL, "\r\n")) {
      if (!strncasecmp(line, "Origin: http://127.0.0.1:", 25)) {
        const char *candidate = line + 8;
        const char *port = candidate + strlen("http://127.0.0.1:");
        if (strlen(port) >= 1 && strlen(port) <= 5 && strspn(port, "0123456789") == strlen(port))
          snprintf(wp_request_origin, sizeof(wp_request_origin), "%s", candidate);
      } else if (!strncasecmp(line, "Content-Length:", 15)) content_len = strtoul(line + 15, NULL, 10);
      else if (!strcasecmp(line, "X-Layout: sbs-atlas-gl-bottom-up")) atlas_bottom_up = 1;
      else if (!strncasecmp(line, "X-Pose-Seq:", 11)) x_seq = strtol(line + 11, NULL, 10);
      else if (!strncasecmp(line, "X-Render-Ms:", 12)) x_render = strtod(line + 12, NULL);
      else if (!strncasecmp(line, "X-Readback-Ms:", 14)) x_readback = strtod(line + 14, NULL);
    }
    if (!wp_request_origin[0]) {
      wp_reply(cfd, 404, "text/plain", "not found", 9, 1);
      goto close_conn;
    }
    if (!strcmp(method, "OPTIONS")) {
      wp_reply(cfd, 204, "text/plain", NULL, 0, 1);
      goto close_conn;
    }
    uint8_t *body0 = (uint8_t *)eoh + 4;
    size_t have0 = hn > hlen ? hn - hlen : 0;

    if (!strcmp(method, "GET") && !strcmp(target, "/pose")) {
      pthread_mutex_lock(&ing->lock);
      int ok = ing->staged_valid && !ing->pose_consumed && ing->page_ready && !ing->stop;
      uint32_t seq = ing->staged_seq;
      double sms = ing->staged_sample_ms;
      uint32_t fl = ing->staged_flags;
      double yaw = ing->staged_yaw;
      float m[4][16];
      if (ok) { memcpy(m, ing->staged_m, sizeof(m)); ing->pose_consumed = 1; ing->pose_handoff_us = wp_now_us(); }
      int stopping = ing->stop;
      pthread_mutex_unlock(&ing->lock);
      if (stopping) { wp_reply(cfd, 410, "text/plain", "shutdown", 8, 0); continue; }
      if (!ok) { wp_reply(cfd, 204, "text/plain", NULL, 0, 0); continue; }
      char jb[4096];
      size_t o = 0;
      o += snprintf(jb + o, sizeof(jb) - o,
        "{\"seq\":%u,\"sample_ms\":%.17g,\"flags\":%u,\"yaw_deg\":%.3f,",
        seq, sms, fl, yaw);
      const char *nm[4] = {"lcw", "lp", "rcw", "rp"};
      for (int k = 0; k < 4; k++) {
        o += snprintf(jb + o, sizeof(jb) - o, "%s\"%s\":", k ? "," : "", nm[k]);
        char fb[16 * 24 + 32];
        if (wp_print_f16(fb, sizeof(fb), m[k]) < 0) { ok = 0; break; }
        o += snprintf(jb + o, sizeof(jb) - o, "%s", fb);
      }
      o += snprintf(jb + o, sizeof(jb) - o, "}");
      if (!ok) { wp_reply(cfd, 500, "text/plain", "encode", 6, 0); continue; }
      wp_reply(cfd, 200, "application/json", jb, o, 0);
      goto close_conn;
    }
    if (!strcmp(method, "POST") && !strcmp(target, "/ready")) {
      size_t expect = content_len > 4096 ? 0 : content_len;
      if (!content_len || content_len > 4096) {
        wp_reply(cfd, 400, "text/plain", "bad ready length", 16, 0);
        // drain nothing (no body read); close to resync
        goto close_conn;
      }
      // read body fully (have0 may already hold it)
      char rb[4096];
      size_t got = have0 < expect ? have0 : expect;
      if (have0) memcpy(rb, body0, got);
      while (got < expect) {
        ssize_t r = recv(cfd, rb + got, expect - got, 0);
        if (r <= 0) goto close_conn;
        got += (size_t)r;
      }
      rb[got] = '\0';
      pthread_mutex_lock(&ing->lock);
      snprintf(ing->page_receipt, sizeof(ing->page_receipt), "%.*s", (int)(sizeof(ing->page_receipt) - 1), rb);
      ing->page_ready = 1;
      ing->ready_posts++;
      pthread_cond_broadcast(&ing->cond);
      pthread_mutex_unlock(&ing->lock);
      wp_reply(cfd, 200, "application/json", "{\"ok\":true}", 11, 0);
      goto close_conn;
    }
    if (!strcmp(method, "POST") && !strcmp(target, "/frame")) {
      size_t want = (size_t)ing->W * (size_t)ing->H * 4u * 2u;
      if (content_len != want || x_seq < 1) {
        // drain body then reject (count, never submit)
        size_t drop = content_len;
        uint8_t tmp[65536];
        size_t skip = have0;
        while (drop > 0) {
          size_t chunk = drop < sizeof(tmp) ? drop : sizeof(tmp);
          size_t from_have = skip < chunk ? skip : chunk;
          if (from_have) { skip -= from_have; drop -= from_have; continue; }
          ssize_t r = recv(cfd, tmp, chunk, 0);
          if (r <= 0) goto close_conn;
          drop -= (size_t)r;
        }
        pthread_mutex_lock(&ing->lock);
        ing->bad_frames++;
        pthread_mutex_unlock(&ing->lock);
        wp_reply(cfd, 400, "text/plain", "bad frame length/seq", 21, 0);
        goto close_conn;
      }
      // read body into the single frame slot only if seq matches staged;
      // otherwise drain to temp and count (never associate).
      pthread_mutex_lock(&ing->lock);
      int match = ing->staged_valid && !ing->frame_ready &&
        (uint32_t)x_seq == ing->staged_seq;
      pthread_mutex_unlock(&ing->lock);
      if (!match) {
        size_t drop = content_len;
        uint8_t tmp[65536];
        size_t skip = have0;
        while (drop > 0) {
          size_t chunk = drop < sizeof(tmp) ? drop : sizeof(tmp);
          size_t from_have = skip < chunk ? skip : chunk;
          if (from_have) { skip -= from_have; drop -= from_have; continue; }
          ssize_t r = recv(cfd, tmp, chunk, 0);
          if (r <= 0) goto close_conn;
          drop -= (size_t)r;
        }
        pthread_mutex_lock(&ing->lock);
        ing->late_frames++;
        pthread_mutex_unlock(&ing->lock);
        wp_reply(cfd, 409, "text/plain", "seq mismatch", 12, 0);
        goto close_conn;
      }
      if (ing->frame_cap < want) {
        uint8_t *nb = realloc(ing->frame_buf, want);
        if (!nb) { wp_reply(cfd, 500, "text/plain", "oom", 3, 1); goto close_conn; }
        ing->frame_buf = nb;
        ing->frame_cap = want;
      }
      size_t got = 0;
      if (have0) {
        size_t cp = have0 < want ? have0 : want;
        memcpy(ing->frame_buf, body0, cp);
        got = cp;
      }
      // Bulk body recv runs WITHOUT the mutex (only this server thread touches
      // frame_buf/frame_cap; publication happens under lock below). The main
      // loop reads the buffer only after frame_ready is set.
      while (got < want) {
        ssize_t r = recv(cfd, ing->frame_buf + got, want - got, 0);
        if (r <= 0) goto close_conn; // partial body discarded; frame_ready unset
        got += (size_t)r;
      }
      pthread_mutex_lock(&ing->lock);
      if (ing->staged_valid && ing->staged_seq == (uint32_t)x_seq && !ing->frame_ready) {
        ing->frame_seq = (uint32_t)x_seq;
      ing->atlas_bottom_up = atlas_bottom_up;
        ing->page_render_ms = x_render;
        ing->page_readback_ms = x_readback;
        ing->frame_header_us = header_us;
      ing->frame_arrival_us = wp_now_us();
        ing->frame_ready = 1;
        pthread_cond_broadcast(&ing->cond);
        pthread_mutex_unlock(&ing->lock);
        wp_reply(cfd, 200, "application/json", "{\"ok\":true}", 11, 0);
      } else {
        // Staged pose moved on while this body was in flight: counted, never
        // associated (publish-time re-validation under the same lock).
        ing->late_frames++;
        pthread_mutex_unlock(&ing->lock);
        wp_reply(cfd, 409, "text/plain", "seq mismatch", 12, 0);
      }
      goto close_conn;
    }
    wp_reply(cfd, 404, "text/plain", "not found", 9, 1);
    goto close_conn;
  }
close_conn:
  close(cfd);
}

static void *wp_serve_thread(void *arg) {
  wp_srv_t *srv = arg;
  for (;;) {
    pthread_mutex_lock(&srv->ing->lock);
    int stop = srv->ing->stop;
    pthread_mutex_unlock(&srv->ing->lock);
    if (stop || wp_sig) break;
    fd_set rfds;
    FD_ZERO(&rfds);
    FD_SET(srv->fd, &rfds);
    struct timeval tv = {0, 200000};
    int rc = select(srv->fd + 1, &rfds, NULL, NULL, &tv);
    if (rc <= 0) continue;
    int cfd = accept(srv->fd, NULL, NULL);
    if (cfd < 0) continue;
    wp_handle_conn(srv, cfd);
  }
  return NULL;
}

// ---- GO_GPU gate (same rule as pose-producer) ----
static int wp_gate_ok(const char *gate, const char *laneDir, const char *exeDir) {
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

static void wp_sleep_ns(long ns) {
  if (ns <= 0) return;
  struct timespec t;
  t.tv_sec = ns / 1000000000L;
  t.tv_nsec = ns % 1000000000L;
  nanosleep(&t, NULL);
}

static void usage(void) {
  fprintf(stderr,
    "usage: ward-producer --cert F --key F --gpu-gate ID [opts]\n"
    "  live Ward pose-bound stereo producer (diagnostic; coordinator runs only)\n"
    "  --bind ADDR      default 192.168.2.1:4433 (exact native IP port)\n"
    "  --origin O       default http://127.0.0.1:60612 (bootstrap allowlist)\n"
    "  --pairs N        1..4200 admitted pairs to submit (default 90)\n"
    "  --raster 0|1     0=1680x1760 1=1792x1792 (default 1)\n"
    "  --bitrate-mbps   25..30 (default 25)\n"
    "  --yaw-deg D      whole-run camera-local Y yaw applied to rendered+stamped C2W (default 0)\n"
    "  --yaw-cycle L    in-run phases e.g. 0,1,-1,4,-4 (default: whole-run yaw only)\n"
    "  --yaw-period-sec seconds per phase (default 5, used with --yaw-cycle)\n"
    "  --frustum 0|1|2  0 exact true P (default 2 = wide +17%%H/+12%%V); 1 +6.67%%H/+1.82%%V\n"
    "  --rate HZ        max paced pair rate 1..90 (default 20; ladder 20|45|60|72|90; measured, never claimed)\n"
    "  --max-sec S      wall-clock bound (default 120)\n"
    "  --page-timeout-ms staged-pose wait for page frame (default 1500)\n"
    "  --jsonl PATH     identity/counter log (default ./ward-producer.jsonl)\n"
    "  --lane-dir DIR   provenance + GO_GPU candidate\n");
}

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
  const char *bindAddr = "192.168.2.1:4433";
  const char *origin = "http://127.0.0.1:60612";
  const char *cert = NULL, *key = NULL, *gate = NULL, *laneDir = NULL;
  const char *jsonlPath = "ward-producer.jsonl";
  const char *yawCycleStr = NULL;
  int pairs = 90, raster = 1, bitrate = 25, frustum = 2;
  double yawDeg = 0.0, yawPeriodSec = 5.0, rate = 20.0, maxSec = 120.0;
  double pageTimeoutMs = 1500.0;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--bind") && i + 1 < argc) bindAddr = argv[++i];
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
    else if (!strcmp(argv[i], "--page-timeout-ms") && i + 1 < argc) pageTimeoutMs = strtod(argv[++i], NULL);
    else { usage(); return 2; }
  }
  if (!cert || !cert[0] || !key || !key[0] || !gate || !gate[0] ||
      pairs < 1 || pairs > WP_MAX_PAIRS || (raster != 0 && raster != 1) ||
      bitrate < 8 || bitrate > 30 || frustum < 0 || frustum > 2 ||
      !isfinite(yawDeg) || fabs(yawDeg) > 45.0 ||
      !(rate >= 1.0 && rate <= 90.0) || !(maxSec > 0 && maxSec <= 600.0) ||
      !(yawPeriodSec > 0 && yawPeriodSec <= 120.0) ||
      !(pageTimeoutMs >= 200 && pageTimeoutMs <= 10000)) {
    printf("{\"tool\":\"ward-producer\",\"ok\":false,\"kind\":\"arg-validation\","
           "\"failureReasons\":[\"bad args (pairs 1..4200, raster 0|1, bitrate 8..30, frustum 0|1|2, cert/key/gpu-gate required, rate 1..90)\"]}\n");
    return 2;
  }
  yawtab_t phases;
  if (parse_yaw_cycle(yawCycleStr, &phases)) {
    printf("{\"tool\":\"ward-producer\",\"ok\":false,\"kind\":\"arg-validation\","
           "\"failureReasons\":[\"bad --yaw-cycle list\"]}\n");
    return 2;
  }
  char exeDir[1024] = {0};
  {
    const char *slash = strrchr(argv[0], '/');
    if (slash) { size_t k = (size_t)(slash - argv[0]); if (k > sizeof(exeDir)-1) k = sizeof(exeDir)-1; memcpy(exeDir, argv[0], k); }
    else exeDir[0] = '.';
  }
  if (!wp_gate_ok(gate, laneDir, exeDir)) {
    printf("{\"tool\":\"ward-producer\",\"ok\":false,\"kind\":\"go-gpu-gate\",\"measured\":false,"
           "\"failureReasons\":[\"missing enclosing GO_GPU with exact --gpu-gate: hardware runs are coordinator-gated\"]}\n");
    return 3;
  }
  int W = 0, H = 0;
  if (q72n_raster_dims(raster, &W, &H) || W <= 0) {
    printf("{\"tool\":\"ward-producer\",\"ok\":false,\"kind\":\"arg-validation\","
           "\"failureReasons\":[\"bad raster\"]}\n");
    return 2;
  }

  struct sigaction sa;
  memset(&sa, 0, sizeof(sa));
  sa.sa_handler = wp_on_sig;
  sigaction(SIGINT, &sa, NULL);
  sigaction(SIGTERM, &sa, NULL);
  signal(SIGPIPE, SIG_IGN);

  int exitCode = 0;
  @autoreleasepool {
    FILE *jl = fopen(jsonlPath, "w");
    if (!jl) { fprintf(stderr, "ward-producer: cannot open jsonl %s\n", jsonlPath); return 1; }

    id<MTLDevice> dev = MTLCreateSystemDefaultDevice();
    if (!dev) {
      printf("{\"tool\":\"ward-producer\",\"ok\":false,\"kind\":\"encode-setup-failed\",\"measured\":false,"
             "\"failureReasons\":[\"no Metal device; hardware run is coordinator-only\"]}\n");
      fclose(jl);
      return 1;
    }
    const char *devName = [[dev name] UTF8String];

    // Loopback ingest server (page data plane). Ephemeral port, printed for launch.sh.
    int sfd = socket(AF_INET, SOCK_STREAM, 0);
    if (sfd < 0) { fprintf(jl, "{\"tool\":\"ward-producer\",\"ev\":\"socket-failed\"}\n"); fclose(jl); return 1; }
    int one = 1;
    setsockopt(sfd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof(one));
    struct sockaddr_in sa4;
    memset(&sa4, 0, sizeof(sa4));
    sa4.sin_family = AF_INET;
    sa4.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    sa4.sin_port = 0;
    if (bind(sfd, (struct sockaddr *)&sa4, sizeof(sa4)) || listen(sfd, 16)) {
      fprintf(jl, "{\"tool\":\"ward-producer\",\"ev\":\"bind-failed\"}\n");
      fclose(jl);
      close(sfd);
      return 1;
    }
    socklen_t sl = sizeof(sa4);
    getsockname(sfd, (struct sockaddr *)&sa4, &sl);
    int dport = ntohs(sa4.sin_port);

    wp_ingest_t ing;
    memset(&ing, 0, sizeof(ing));
    pthread_mutex_init(&ing.lock, NULL);
    pthread_cond_init(&ing.cond, NULL);
    ing.W = W;
    ing.H = H;
    wp_srv_t srv = {.ing = &ing, .fd = sfd};
    snprintf(srv.prefix, sizeof(srv.prefix), "/%08x%08x%08x%08x",
             arc4random(), arc4random(), arc4random(), arc4random());
    pthread_t srv_th;
    pthread_create(&srv_th, NULL, wp_serve_thread, &srv);

    // Genuine startup readiness: VT device + HTTP plane up, before q72n.
    fprintf(jl, "{\"tool\":\"ward-producer\",\"ev\":\"startup\",\"bind\":\"%s\",\"origin\":\"%s\","
                "\"raster\":%d,\"WxH\":[%d,%d],\"bitrate\":%d,\"yaw_deg\":%.3f,"
                "\"yaw_cycle\":\"%s\",\"frustum\":%d,\"rate\":%.1f,\"page_timeout_ms\":%.0f,"
                "\"driver_base\":\"http://127.0.0.1:%d\",\"draw_node\":\"%s\","
                "\"ward\":\"sealed lane71 one-actor (ward-server pinned actor, 4x MSAA bound, live timeline)\"}\n",
            bindAddr, origin, raster, W, H, bitrate, yawDeg,
            yawCycleStr ? yawCycleStr : "whole-run", frustum, rate, pageTimeoutMs,
            dport, devName ? devName : "?");
    fflush(jl);
    printf("WARD_PRODUCER_DRIVER_BASE=http://127.0.0.1:%d%s\n", dport, srv.prefix);
    fflush(stdout);

    q72n_cfg_t cfg;
    memset(&cfg, 0, sizeof(cfg));
    cfg.raster = raster;
    cfg.bitrate_mbps_per_eye = bitrate;
    cfg.start_transport = 1;
    snprintf(cfg.bind_ip, sizeof(cfg.bind_ip), "%s", bindAddr);
    snprintf(cfg.cert_file, sizeof(cfg.cert_file), "%s", cert);
    snprintf(cfg.key_file, sizeof(cfg.key_file), "%s", key);
    snprintf(cfg.allowed_origins, sizeof(cfg.allowed_origins), "%s", origin);
    q72n_t *n = NULL;
    int crc = q72n_create(&cfg, &n);
    if (crc != 0 || !n) {
      fprintf(jl, "{\"tool\":\"ward-producer\",\"ev\":\"create-failed\",\"rc\":%d}\n", crc);
      fclose(jl);
      pthread_mutex_lock(&ing.lock);
      ing.stop = 1;
      pthread_cond_broadcast(&ing.cond);
      pthread_mutex_unlock(&ing.lock);
      pthread_join(srv_th, NULL);
      close(sfd);
      printf("{\"tool\":\"ward-producer\",\"ok\":false,\"kind\":\"encode-setup-failed\",\"measured\":false,"
             "\"failureReasons\":[\"q72n_create rc=%d; hardware run is coordinator-only\"]}\n", crc);
      return 1;
    }
    q72n_begin_session(n);

    double hx = 0.0, vy = 0.0;
    if (frustum == 1) { hx = 0.0667; vy = 0.0182; }
    else if (frustum == 2) { hx = 0.17; vy = 0.12; }

    // Wait for genuine page readiness (bounded by max-sec).
    uint64_t t0 = wp_now_us();
    int saw_ready = 0;
    while (!wp_sig) {
      pthread_mutex_lock(&ing.lock);
      saw_ready = ing.page_ready;
      pthread_mutex_unlock(&ing.lock);
      if (saw_ready) break;
      if ((double)(wp_now_us() - t0) / 1e6 > maxSec) break;
      wp_sleep_ns(100000000L);
    }
    pthread_mutex_lock(&ing.lock);
    char receipt[1024];
    snprintf(receipt, sizeof(receipt), "%s", ing.page_receipt);
    pthread_mutex_unlock(&ing.lock);
    fprintf(jl, "{\"tool\":\"ward-producer\",\"ev\":\"ward-ready\",\"ready\":%s,\"receipt\":%s}\n",
            saw_ready ? "true" : "false", saw_ready ? receipt : "null");
    fflush(jl);
    if (!saw_ready) {
      fprintf(jl, "{\"tool\":\"ward-producer\",\"ev\":\"summary\",\"fatal\":\"no-ward-ready\"}\n");
      fclose(jl);
      printf("{\"tool\":\"ward-producer\",\"ok\":false,\"kind\":\"no-ward-ready\",\"measured\":false,"
             "\"failureReasons\":[\"sealed Ward page never posted /ready (headed Chrome + ward-server required)\"]}\n");
      pthread_mutex_lock(&ing.lock);
      ing.stop = 1;
      pthread_cond_broadcast(&ing.cond);
      pthread_mutex_unlock(&ing.lock);
      pthread_join(srv_th, NULL);
      q72n_destroy(n);
      close(sfd);
      return 1;
    }

    t0 = wp_now_us();
    uint64_t first_pose_us = 0;
    double room_offset[3] = {0};
    long admitted = 0, submitted = 0, busy = 0, staleSub = 0, noPose = 0, staleSkip = 0;
    long badPose = 0, fatal = 0, idrReq = 0;
    long ipcTimeout = 0;
    uint32_t lastSeq = 0;
    uint64_t lastIDR_at = 0;
    int was_requesting = 0;
    uint64_t observed_faults = 0;
    long yawRendered[16] = {0}, yawAdmitted[16] = {0}, yawBusy[16] = {0};
    long step_ns = (long)(1e9 / rate);
    uint64_t wait_budget_us = (uint64_t)(pageTimeoutMs * 1000.0);
    uint8_t pbuf[WP_POSE_LEN];
    while (admitted < pairs && !wp_sig) {
      if ((double)(wp_now_us() - t0) / 1e6 > maxSec) break;
      int prc = q72n_read_pose(n, pbuf, sizeof(pbuf));
      if (prc == 0) { noPose++; wp_sleep_ns(2000000L); continue; }
      if (prc < 0) { fatal = prc; break; }
      wp_pose_t pose;
      if (wp_parse(pbuf, &pose)) { badPose++; wp_sleep_ns(2000000L); continue; }
      if (pose.seq == 0 || pose.seq <= lastSeq) { staleSkip++; wp_sleep_ns(2000000L); continue; }
      q72n_stats_t current;
      q72n_stats(n, &current);
      if (current.faults != observed_faults) {
        if (observed_faults < 10 || current.faults % 60 == 0)
          fprintf(jl, "{\"ev\":\"native-fault\",\"n\":%llu,\"reason\":\"%s\"}\n",
                  (unsigned long long)current.faults, current.error);
        observed_faults = current.faults;
      }
      const int requesting = (pose.flags & 1u) != 0;
      const uint64_t now = wp_now_us();
      // Viewer bit 0 is level-triggered for up to 1.5 seconds. Keep a
      // rekey in flight until it retires before honoring another request.
      if (requesting && !current.need_rekey &&
          (!was_requesting || now - lastIDR_at >= 500000)) {
        q72n_request_keyframe(n);
        lastIDR_at = now;
        idrReq++;
      }
      was_requesting = requesting;
      if (!first_pose_us) {
        first_pose_us = wp_now_us();
        // The validated in-room camera centre. Translate both eyes once;
        // subsequent physical position changes retain their original scale.
        const double anchor[] = {0.0, 1.55, 1.4};
        for (int i = 0; i < 3; i++)
          room_offset[i] = anchor[i] - 0.5 * (pose.lcw[12+i] + pose.rcw[12+i]);
      }
      double yawUse = yawDeg;
      int phaseIdx = -1;
      if (phases.n > 0) {
        double el = (double)(wp_now_us() - first_pose_us) / 1e6;
        phaseIdx = (int)(el / yawPeriodSec) % phases.n;
        yawUse = phases.vals[phaseIdx];
      }
      double yawRad = yawUse * M_PI / 180.0;
      double cy = cos(yawRad), sy = sin(yawRad);
      double R[16] = {cy,0,-sy,0, 0,1,0,0, sy,0,cy,0, 0,0,0,1};

      float outCW[2][16], outP[2][16];
      const float *inCW[2] = {pose.lcw, pose.rcw};
      const float *inP[2] = {pose.lpr, pose.rpr};
      int mOk = 1;
      for (int e = 0; e < 2 && mOk; e++) {
        double cw[16], cwr[16];
        wp_f2d(inCW[e], cw);
        for (int i = 0; i < 3; i++) cw[12+i] += room_offset[i];
        wp_mul(cw, R, cwr);
        wp_d2f(cwr, outCW[e]);
        double P[16];
        wp_f2d(inP[e], P);
        P[0] /= (1.0 + hx);
        P[5] /= (1.0 + vy);
        wp_d2f(P, outP[e]);
        for (int z = 0; z < 16; z++)
          if (!isfinite(outCW[e][z]) || !isfinite(outP[e][z])) mOk = 0;
      }
      if (!mOk) { badPose++; continue; }

      // Stage exactly one pose for the page; wait for its frame echo.
      uint64_t stage_us = wp_now_us();
      pthread_mutex_lock(&ing.lock);
      ing.staged_valid = 1;
      ing.staged_seq = pose.seq;
      ing.staged_sample_ms = pose.sample_ms;
      ing.staged_flags = pose.flags;
      ing.staged_yaw = yawUse;
      memcpy(ing.staged_m[0], outCW[0], sizeof(outCW[0]));
      memcpy(ing.staged_m[1], outP[0], sizeof(outP[0]));
      memcpy(ing.staged_m[2], outCW[1], sizeof(outCW[1]));
      memcpy(ing.staged_m[3], outP[1], sizeof(outP[1]));
      ing.staged_us = stage_us;
      ing.pose_consumed = 0;
      ing.frame_ready = 0;
      pthread_mutex_unlock(&ing.lock);

      int got = 0;
      int atlas_bottom_up = 0;
      double pg_render = 0, pg_readback = 0;
      uint64_t ipc_us = 0, pose_wait_us = 0, post_issue_us = 0, body_receive_us = 0;
      {
        struct timespec dl;
        clock_gettime(CLOCK_REALTIME, &dl);
        uint64_t now_rt_us = (uint64_t)dl.tv_sec * 1000000u + (uint64_t)dl.tv_nsec / 1000u;
        uint64_t end_rt = now_rt_us + wait_budget_us;
        dl.tv_sec = (time_t)(end_rt / 1000000u);
        dl.tv_nsec = (long)((end_rt % 1000000u) * 1000u);
        pthread_mutex_lock(&ing.lock);
        while (!ing.frame_ready && !ing.stop && !wp_sig) {
          int wrc = pthread_cond_timedwait(&ing.cond, &ing.lock, &dl);
          if (wrc == ETIMEDOUT) break;
        }
        if (ing.frame_ready && ing.frame_seq == pose.seq) {
          got = 1;
          atlas_bottom_up = ing.atlas_bottom_up;
          pg_render = ing.page_render_ms;
          pg_readback = ing.page_readback_ms;
          ipc_us = ing.frame_arrival_us >= ing.staged_us
            ? ing.frame_arrival_us - ing.staged_us : 0;
          if (ing.pose_handoff_us >= ing.staged_us && ing.frame_header_us >= ing.pose_handoff_us &&
              ing.frame_arrival_us >= ing.frame_header_us) {
            pose_wait_us = ing.pose_handoff_us - ing.staged_us;
            post_issue_us = ing.frame_header_us - ing.pose_handoff_us;
            body_receive_us = ing.frame_arrival_us - ing.frame_header_us;
          }
        }
        ing.staged_valid = 0; // single in-flight resolved either way
        ing.frame_ready = 0; // consumed or dropped: a late publish re-validates, never associates
        pthread_mutex_unlock(&ing.lock);
      }
      if (wp_sig) break;
      if (!got) {
        ipcTimeout++;
        lastSeq = pose.seq; // latest-wins: drop this pose, never submit without pixels
        wp_sleep_ns(step_ns / 4);
        continue;
      }

      // Owned per-pair IOSurface buffers; swizzle RGBA->BGRA during copy.
      CVPixelBufferRef px[2] = {NULL, NULL};
      int allocOk = 1;
      for (int e = 0; e < 2 && allocOk; e++) {
        NSDictionary *attrs = @{(id)kCVPixelBufferIOSurfacePropertiesKey: @{}};
        if (CVPixelBufferCreate(kCFAllocatorDefault, (size_t)W, (size_t)H,
            kCVPixelFormatType_32BGRA, (__bridge CFDictionaryRef)attrs, &px[e]) || !px[e])
          allocOk = 0;
      }
      uint64_t copy_us = 0;
      int copyOk = allocOk;
      if (allocOk) {
        uint64_t c0 = wp_now_us();
        size_t eyeBytes = (size_t)W * (size_t)H * 4u;
        for (int e = 0; e < 2 && copyOk; e++) {
          if (CVPixelBufferLockBaseAddress(px[e], 0)) { copyOk = 0; break; }
          uint8_t *dst = CVPixelBufferGetBaseAddress(px[e]);
          size_t row = CVPixelBufferGetBytesPerRow(px[e]);
          size_t ph = CVPixelBufferGetHeight(px[e]);
          if (!dst || row < (size_t)W * 4u || ph < (size_t)H) { CVPixelBufferUnlockBaseAddress(px[e], 0); copyOk = 0; break; }
          const uint8_t *src = ing.frame_buf + (size_t)e * eyeBytes;
          for (int y = 0; y < H; y++) {
            const size_t eye_row = (size_t)W * 4u;
            const uint8_t *sr = atlas_bottom_up
              ? ing.frame_buf + (size_t)(H - 1 - y) * eye_row * 2 + (size_t)e * eye_row
              : src + (size_t)y * eye_row;
            uint8_t *dr = dst + (size_t)y * row;
            for (int x = 0; x < W; x++) {
              uint8_t r0 = sr[0], g0 = sr[1], b0 = sr[2], a0 = sr[3];
              dr[0] = b0; dr[1] = g0; dr[2] = r0; dr[3] = a0;
              sr += 4; dr += 4;
            }
          }
          CVPixelBufferUnlockBaseAddress(px[e], 0);
        }
        copy_us = wp_now_us() - c0;
      }
      if (!copyOk) {
        for (int e = 0; e < 2; e++) if (px[e]) CVPixelBufferRelease(px[e]);
        fatal = -200;
        break;
      }
      uint64_t s0 = wp_now_us();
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
      uint64_t submit_us = wp_now_us() - s0;
      CVPixelBufferRelease(px[0]);
      CVPixelBufferRelease(px[1]);
      submitted++;
      if (phaseIdx >= 0) yawRendered[phaseIdx]++;
      else yawRendered[0]++;
      if (src == 0) {
        admitted++;
        lastSeq = pose.seq;
        if (phaseIdx >= 0) yawAdmitted[phaseIdx]++;
        {
          uint32_t epoch = q72n_epoch(n);
          fprintf(jl, "{\"tool\":\"ward-producer\",\"ev\":\"submit\",\"pose_seq\":%u,"
                      "\"sample_ms\":%.3f,\"yaw_deg\":%.3f,\"frustum\":%d,"
                      "\"page_render_ms\":%.3f,\"page_readback_ms\":%.3f,\"capture\":\"%s\","
                      "\"ipc_us\":%llu,\"copy_us\":%llu,\"submit_us\":%llu,"
                      "\"pose_wait_us\":%llu,\"post_issue_us\":%llu,\"body_receive_us\":%llu,\"mono_us\":%llu,\"rc\":0,\"epoch\":%u}\n",
                  pose.seq, pose.sample_ms, yawUse, frustum,
                  pg_render, pg_readback, atlas_bottom_up ? "webgl-atlas" : "canvas2d",
                  (unsigned long long)ipc_us, (unsigned long long)copy_us,
                  (unsigned long long)submit_us,
                  (unsigned long long)pose_wait_us, (unsigned long long)post_issue_us,
                  (unsigned long long)body_receive_us, (unsigned long long)(s0 + submit_us), epoch);
          fprintf(jl, "{\"tool\":\"ward-producer\",\"ev\":\"render-pose\",\"pose_seq\":%u,"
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
      wp_sleep_ns(step_ns - (long)((int64_t)(wp_now_us() - stage_us) * 1000LL));
    }

    q72n_stats_t st;
    q72n_stats(n, &st);
    if (phases.n > 0) {
      for (int k = 0; k < phases.n; k++)
        fprintf(jl, "{\"tool\":\"ward-producer\",\"ev\":\"yaw-summary\",\"yaw_deg\":%.3f,"
                    "\"rendered\":%ld,\"admitted\":%ld,\"busy\":%ld}\n",
                phases.vals[k], yawRendered[k], yawAdmitted[k], yawBusy[k]);
    } else {
      fprintf(jl, "{\"tool\":\"ward-producer\",\"ev\":\"yaw-summary\",\"yaw_deg\":%.3f,"
                  "\"rendered\":%ld,\"admitted\":%ld,\"busy\":%ld}\n",
              yawDeg, submitted, admitted, busy);
    }
    pthread_mutex_lock(&ing.lock);
    long lateF = ing.late_frames, badF = ing.bad_frames;
    pthread_mutex_unlock(&ing.lock);
    fprintf(jl, "{\"tool\":\"ward-producer\",\"ev\":\"summary\",\"pairs\":%d,\"admitted\":%ld,"
                "\"submitted\":%ld,\"busy\":%d,\"staleSubmit\":%ld,\"noPose\":%ld,\"staleSkip\":%ld,\"badPose\":%ld,"
                "\"ipcTimeout\":%ld,\"lateFrames\":%ld,\"badFrames\":%ld,"
                "\"idrReq\":%ld,\"fatal\":%ld,\"sentL\":%llu,\"sentR\":%llu,\"faults\":%llu,"
                "\"rekeys\":%llu,\"epoch\":%u,\"lastPoseSeq\":%u,\"staleNow\":%d,\"sig\":%d}\n",
            pairs, admitted, submitted, (int)busy, staleSub, noPose, staleSkip, badPose,
            ipcTimeout, lateF, badF,
            idrReq, fatal,
            (unsigned long long)st.sent_eye[0], (unsigned long long)st.sent_eye[1],
            (unsigned long long)st.faults, (unsigned long long)st.rekeys, st.epoch,
            st.last_pose_seq, q72n_pose_stale(n), (int)wp_sig);
    fclose(jl);
    pthread_mutex_lock(&ing.lock);
    ing.stop = 1;
    pthread_cond_broadcast(&ing.cond);
    pthread_mutex_unlock(&ing.lock);
    pthread_join(srv_th, NULL);
    close(sfd);
    if (ing.frame_buf) free(ing.frame_buf);
    q72n_destroy(n);
    printf("{\"tool\":\"ward-producer\",\"ok\":%s,\"synthetic\":false,\"livePoseBound\":true,\"ward\":true,"
           "\"pairs\":%d,\"admitted\":%ld,\"busy\":%d,\"ipcTimeout\":%ld,\"fatal\":%ld,\"sentL\":%llu,\"sentR\":%llu,"
           "\"faults\":%llu,\"rekeys\":%llu,\"epoch\":%u,"
           "\"note\":\"live Ward pose-bound producer; hardware run was coordinator-gated\"}\n",
           fatal || wp_sig ? "false" : "true", pairs, admitted, (int)busy, ipcTimeout, fatal,
           (unsigned long long)st.sent_eye[0], (unsigned long long)st.sent_eye[1],
           (unsigned long long)st.faults, (unsigned long long)st.rekeys, st.epoch);
    exitCode = (fatal || wp_sig) ? 1 : 0;
  }
  return exitCode;
}
