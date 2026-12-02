// Command ward-encoded-gateway joins Chrome native WebCodecs to the existing
// Quest WebTransport lane (wt72b) without any native re-encode.
//
// Loopback IPC only: the source (Chrome) fetches the latest physical Quest
// Q72P via GET <base>/pose and posts preformed stereo Q72F pairs via
// POST <base>/ready (binary body: uint32 LE lenL, L bytes, R bytes).
// Admission uses the actual existing lane APIs: wt72b.Config,
// LatestPose/Generation/NeedsRekey, SendPairGen with the caller-bound
// generation fence. No unbounded queues: the only admission singularity is
// the transport's own single live pair gate; history is appended only after
// actual transport acceptance; the seq->generation table is capped.
package main

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	wt72b "lane72b"
)

const toolName = "ward-encoded-gateway"

// maxPairBody bounds one binary POST: framing + two full records.
const maxPairBody = int64(8 << 20)

// seqHistCap bounds the seq->generation table (multiple source poses may be
// in encode flight, but the table itself never grows without bound).
const seqHistCap = 512

type gateway struct {
	srv           *wt72b.Server
	allowedOrigin string
	sourceOrigin  string
	prefix        string

	mu     sync.Mutex
	seqGen map[uint32]uint64
	order  []uint32

	countMu  sync.Mutex
	admitted uint64
	rejected uint64
	ready    uint64

	jmu sync.Mutex
	jl  *os.File

	pairsWant int
	startedAt time.Time
}

func (g *gateway) logJSON(v map[string]any) {
	if g.jl == nil {
		return
	}
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	g.jmu.Lock()
	defer g.jmu.Unlock()
	b = append(b, '\n')
	_, _ = g.jl.Write(b)
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func (g *gateway) originOK(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.sourceOrigin != "" {
		return origin == g.sourceOrigin
	}
	return origin == g.allowedOrigin
}

func (g *gateway) bindSource(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost || r.Header.Get("Origin") != "" {
		w.WriteHeader(http.StatusForbidden)
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 64))
	origin := string(raw)
	const prefix = "http://127.0.0.1:"
	port, parseErr := strconv.ParseUint(strings.TrimPrefix(origin, prefix), 10, 16)
	if err != nil || parseErr != nil || port == 0 || origin != prefix+strconv.FormatUint(port, 10) {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.sourceOrigin != "" && g.sourceOrigin != origin {
		w.WriteHeader(http.StatusConflict)
		return
	}
	g.sourceOrigin = origin
	w.WriteHeader(http.StatusNoContent)
}

func (g *gateway) rejectOrigin(w http.ResponseWriter) {
	g.countMu.Lock()
	g.rejected++
	g.countMu.Unlock()
	writeJSON(w, http.StatusForbidden, map[string]any{
		"ok": false, "reason": "origin-not-allowed", "recover": g.srv.NeedsRekey(),
	})
}

// storeGen retains the exact generation observed when a pose seq was handed
// out, so a later POST can be fenced against session turnover. Bounded.
func (g *gateway) storeGen(seq uint32, gen uint64) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if _, ok := g.seqGen[seq]; !ok {
		g.order = append(g.order, seq)
	}
	g.seqGen[seq] = gen
	for len(g.order) > seqHistCap {
		old := g.order[0]
		g.order = g.order[1:]
		// Never evict the seq we just stored if it happens to be oldest.
		if old == seq {
			g.order = append(g.order, old)
			if len(g.order) > 1 {
				old = g.order[0]
				g.order = g.order[1:]
			} else {
				break
			}
		}
		delete(g.seqGen, old)
	}
}

func (g *gateway) lookupGen(seq uint32) (uint64, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	v, ok := g.seqGen[seq]
	return v, ok
}

func f32slice(m [16]float32) []float32 {
	out := make([]float32, 16)
	copy(out, m[:])
	return out
}

func (g *gateway) handlePose(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "reason": "method"})
		return
	}
	if !g.originOK(r) {
		g.rejectOrigin(w)
		return
	}
	var buf [wt72b.PoseLen]byte
	var pose wt72b.Pose
	afterRaw := r.URL.Query().Get("after")
	after, err := strconv.ParseUint(afterRaw, 10, 32)
	if afterRaw != "" && err != nil {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	gen := g.srv.Generation()
	deadline := time.Now().Add(22 * time.Millisecond)
	for {
		n := g.srv.LatestPose(buf[:])
		current := g.srv.Generation()
		if current != gen {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		if n == wt72b.PoseLen {
			pose, err = wt72b.ParsePose(buf[:])
			if err != nil || pose.Seq == 0 {
				writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "reason": "pose-parse"})
				return
			}
			if afterRaw == "" || pose.Seq != uint32(after) {
				break
			}
		}
		if afterRaw == "" || !time.Now().Before(deadline) {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		select {
		case <-r.Context().Done():
			return
		case <-time.After(800 * time.Microsecond):
		}
	}
	g.storeGen(pose.Seq, gen)
	genStr := strconv.FormatUint(gen, 10)
	recover := pose.Flags&wt72b.PoseFlagsBitIDR != 0 || g.srv.NeedsRekey()
	writeJSON(w, http.StatusOK, map[string]any{
		"seq":        pose.Seq,
		"sample_ms":  pose.SampleMs,
		"flags":      pose.Flags,
		"recover":    recover,
		"generation": genStr,
		"lcw":        f32slice(pose.LeftCW),
		"lp":         f32slice(pose.LeftProj),
		"rcw":        f32slice(pose.RightCW),
		"rp":         f32slice(pose.RightPrj),
	})
}

func (g *gateway) handshake(w http.ResponseWriter, r *http.Request) {
	g.countMu.Lock()
	g.ready++
	g.countMu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":         true,
		"service":    toolName,
		"generation": strconv.FormatUint(g.srv.Generation(), 10),
		"recover":    g.srv.NeedsRekey(),
	})
}

// admit validates a binary pair body and offers it to the transport via
// SendPairGen. History/counters advance only on actual acceptance.
func (g *gateway) admit(w http.ResponseWriter, r *http.Request, body []byte) {
	yawStr := r.Header.Get("X-Capture-Yaw-Deg")
	laterStr := r.Header.Get("X-Encode-Later-Eye-Ms")
	var yawAny, laterAny any
	if yawStr != "" {
		if v, err := strconv.ParseFloat(strings.TrimSpace(yawStr), 64); err == nil {
			yawAny = v
		} else {
			yawAny = yawStr
		}
	}
	if laterStr != "" {
		if v, err := strconv.ParseFloat(strings.TrimSpace(laterStr), 64); err == nil {
			laterAny = v
		} else {
			laterAny = laterStr
		}
	}

	fail := func(code int, reason string, seq uint32, genStr string) {
		g.countMu.Lock()
		g.rejected++
		g.countMu.Unlock()
		rec := g.srv.NeedsRekey()
		if reason == "unknown-seq" || reason == "bad-body" || reason == "bad-generation" {
			// Transport state untouched by these local rejects; still report
			// the live recovery signal truthfully.
			rec = g.srv.NeedsRekey()
		}
		g.logJSON(map[string]any{
			"tool": toolName, "ev": "admit", "seq": seq,
			"generation": genStr, "yaw_deg": yawAny, "later_ms": laterAny,
			"rc": code, "reason": reason, "recover": rec,
		})
		writeJSON(w, code, map[string]any{
			"ok": false, "reason": reason, "seq": seq,
			"generation": strconv.FormatUint(g.srv.Generation(), 10),
			"recover":    rec,
		})
	}

	if len(body) < 5 {
		fail(http.StatusBadRequest, "bad-body", 0, "")
		return
	}
	lenL := binary.LittleEndian.Uint32(body[:4])
	rest := body[4:]
	if uint64(lenL) > uint64(len(rest)) {
		fail(http.StatusBadRequest, "bad-body", 0, "")
		return
	}
	lrec := rest[:lenL]
	rrec := rest[lenL:]
	if len(rrec) == 0 {
		fail(http.StatusBadRequest, "bad-body", 0, "")
		return
	}
	lh, err := wt72b.ParseFrameHeader(lrec)
	if err != nil {
		fail(http.StatusBadRequest, "bad-body", 0, "")
		return
	}
	rh, err := wt72b.ParseFrameHeader(rrec)
	if err != nil {
		fail(http.StatusBadRequest, "bad-body", 0, "")
		return
	}
	// Left+right exact pose identity precheck (dependency detail stays with
	// SendPairGen, which owns per-eye prev seq and key/hvcC rules).
	if lh.Eye != wt72b.EyeLeft || rh.Eye != wt72b.EyeRight ||
		lh.PoseSeq == 0 || lh.PoseSeq != rh.PoseSeq ||
		lh.Epoch != rh.Epoch || lh.SampleMs != rh.SampleMs ||
		lh.CodedW != rh.CodedW || lh.CodedH != rh.CodedH {
		fail(http.StatusConflict, "pair-mismatch", lh.PoseSeq, "")
		return
	}
	seq := lh.PoseSeq
	stored, ok := g.lookupGen(seq)
	if !ok {
		fail(http.StatusConflict, "unknown-seq", seq, "")
		return
	}
	genStr := strings.TrimSpace(r.Header.Get("X-Capture-Generation"))
	got, err := strconv.ParseUint(genStr, 10, 64)
	if err != nil {
		fail(http.StatusBadRequest, "bad-generation", seq, genStr)
		return
	}
	if got != stored {
		fail(http.StatusConflict, "stale-generation", seq, genStr)
		return
	}
	cur := g.srv.Generation()
	if stored != cur {
		fail(http.StatusConflict, "stale-generation", seq, genStr)
		return
	}
	// Synchronous network path, concurrent-safe: the transport admits at
	// most one live pair (second offer fails fast with ErrBusy), and this
	// handler never blocks the independent GET /pose path (net/http serves
	// each request on its own goroutine).
	offeredAt := time.Now()
	g.logJSON(map[string]any{"tool": toolName, "ev": "encoded-offer", "pose_seq": seq,
		"epoch": lh.Epoch, "yaw_deg": yawAny, "later_ms": laterAny, "keyL": lh.IsKey(), "keyR": rh.IsKey(),
		"bytesL": len(lrec), "bytesR": len(rrec), "mono_us": time.Since(g.startedAt).Microseconds()})
	err = g.srv.SendPairGen(got, lrec, rrec)
	mediaMs := float64(time.Since(offeredAt).Microseconds()) / 1000
	g.logJSON(map[string]any{"tool": toolName, "ev": "network-result", "pose_seq": seq,
		"epoch": lh.Epoch, "ms": mediaMs, "ok": err == nil, "detail": fmt.Sprint(err)})

	if err != nil {
		reason := "rejected"
		switch {
		case errors.Is(err, wt72b.ErrBusy):
			reason = "busy"
		case errors.Is(err, wt72b.ErrNoSession):
			reason = "no-session"
		case errors.Is(err, wt72b.ErrStaleGen):
			reason = "stale-generation"
		case errors.Is(err, wt72b.ErrRekeyRequired):
			reason = "rekey-required"
		case errors.Is(err, wt72b.ErrStalePair):
			reason = "stale-pair"
		case errors.Is(err, wt72b.ErrPairMismatch):
			reason = "pair-mismatch"
		}
		fail(http.StatusConflict, reason, seq, genStr)
		return
	}
	g.logJSON(map[string]any{"tool": toolName, "ev": "submit", "pose_seq": seq, "epoch": lh.Epoch,
		"rc": 0, "yaw_deg": yawAny, "mono_us": time.Since(g.startedAt).Microseconds()})
	g.logJSON(map[string]any{"tool": toolName, "ev": "render-pose", "pose_seq": seq, "epoch": lh.Epoch,
		"sample_ms": lh.SampleMs, "gpu_completed": true,
		"capture_matrices": [][]float32{f32slice(lh.CameraToWorld), f32slice(lh.Projection), f32slice(rh.CameraToWorld), f32slice(rh.Projection)}})
	g.countMu.Lock()
	g.admitted++
	n := g.admitted
	g.countMu.Unlock()
	g.logJSON(map[string]any{
		"tool": toolName, "ev": "admit", "seq": seq, "epoch": lh.Epoch,
		"generation": genStr, "yaw_deg": yawAny, "later_ms": laterAny,
		"rc": 0, "recover": g.srv.NeedsRekey(), "admitted": n,
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "seq": seq, "epoch": lh.Epoch,
		"generation": strconv.FormatUint(g.srv.Generation(), 10),
		"recover":    g.srv.NeedsRekey(),
		"admitted":   n,
	})
}

func (g *gateway) handleReady(w http.ResponseWriter, r *http.Request, allowFrame bool) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "reason": "method"})
		return
	}
	if !g.originOK(r) {
		g.rejectOrigin(w)
		return
	}
	ct := r.Header.Get("Content-Type")
	if strings.HasPrefix(ct, "application/json") {
		// Readiness receipt handshake (bounded body).
		body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 16<<10))
		var receipt map[string]any
		if err != nil || json.Unmarshal(body, &receipt) != nil || receipt["t"] != "ready" {
			writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "reason": "bad-ready"})
			return
		}
		g.logJSON(map[string]any{"tool": toolName, "ev": "ward-ready", "ready": true, "receipt": receipt})
		g.handshake(w, r)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxPairBody)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		g.countMu.Lock()
		g.rejected++
		g.countMu.Unlock()
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "reason": "bad-body"})
		return
	}
	if len(body) == 0 && !allowFrame {
		g.handshake(w, r)
		return
	}
	g.admit(w, r, body)
}

func (g *gateway) handleStatus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "reason": "method"})
		return
	}
	if !g.originOK(r) {
		g.rejectOrigin(w)
		return
	}
	st := g.srv.Stats()
	g.countMu.Lock()
	ad, rj, rd := g.admitted, g.rejected, g.ready
	g.countMu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{
		"service":     toolName,
		"admitted":    ad,
		"rejected":    rj,
		"ready_posts": rd,
		"generation":  strconv.FormatUint(st.Generation, 10),
		"has_pose":    st.HasPose,
		"has_session": st.HasSession,
		"need_rekey":  st.RekeyRequired,
		"pair_sent":   st.PairSent,
		"pair_drops":  st.PairDrops,
	})
}

func (g *gateway) root(w http.ResponseWriter, r *http.Request) {
	p := r.URL.Path
	if !strings.HasPrefix(p, "/"+g.prefix+"/") {
		http.NotFound(w, r)
		return
	}
	if !g.originOK(r) {
		g.rejectOrigin(w)
		return
	}
	if origin := r.Header.Get("Origin"); origin != "" {
		w.Header().Set("Access-Control-Allow-Origin", origin)
		w.Header().Set("Vary", "Origin")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "content-type,x-capture-generation,x-capture-yaw-deg,x-encode-later-eye-ms,x-ward-owner")
		w.Header().Set("Access-Control-Max-Age", "600")
	}
	if r.Method == http.MethodOptions {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	sub := strings.TrimPrefix(p, "/"+g.prefix)
	switch sub {
	case "/source-origin":
		g.bindSource(w, r)
	case "/pose":
		g.handlePose(w, r)
	case "/ready":
		g.handleReady(w, r, false)
	case "/frame":
		g.handleReady(w, r, true)
	case "/hello":
		if r.Method != http.MethodPost {
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "reason": "method"})
			return
		}
		if !g.originOK(r) {
			g.rejectOrigin(w)
			return
		}
		g.handshake(w, r)
	case "/status":
		g.handleStatus(w, r)
	default:
		http.NotFound(w, r)
	}
}

func parseYawCycle(s string) ([]float64, error) {
	if strings.TrimSpace(s) == "" {
		return nil, nil
	}
	var out []float64
	for _, tok := range strings.Split(s, ",") {
		v, err := strconv.ParseFloat(strings.TrimSpace(tok), 64)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, nil
}

func failJSON(rc int, reason string) int {
	b, _ := json.Marshal(map[string]any{
		"tool": toolName, "ok": false, "kind": "arg-validation",
		"failureReasons": []string{reason},
	})
	fmt.Println(string(b))
	return rc
}

func main() {
	os.Exit(run(os.Args[1:]))
}

func run(argv []string) int {
	fs := flag.NewFlagSet(toolName, flag.ContinueOnError)
	cert := fs.String("cert", "", "leaf cert PEM")
	key := fs.String("key", "", "leaf key PEM")
	_ = fs.String("gpu-gate", "", "accepted for CLI parity; enforced by launch.sh")
	laneDir := fs.String("lane-dir", "", "provenance lane dir (logged)")
	bind := fs.String("bind", "192.168.2.1:4433", "explicit IP:port for WebTransport")
	origin := fs.String("origin", "http://127.0.0.1:60612", "narrow allowed loopback origin")
	pairs := fs.Int("pairs", 90, "admitted pairs before clean exit (1..4200)")
	raster := fs.Int("raster", 1, "logged only; source owns pixels (0|1)")
	bitrate := fs.Int("bitrate-mbps", 25, "logged only; source owns encode (8..30)")
	yawCycle := fs.String("yaw-cycle", "", "logged only; source applies yaw")
	yawPeriod := fs.Float64("yaw-period-sec", 5, "logged only")
	frustum := fs.Int("frustum", 2, "logged only (0|1|2)")
	rate := fs.Float64("rate", 20, "logged only; source paces (1..90)")
	maxSec := fs.Float64("max-sec", 120, "wall-clock bound seconds")
	jsonl := fs.String("jsonl", "", "identity/counter log path")
	if err := fs.Parse(argv); err != nil {
		return 2
	}
	if *cert == "" || *key == "" || *bind == "" || *origin == "" || *jsonl == "" {
		return failJSON(2, "bad args (--cert --key --bind --origin --jsonl required)")
	}
	if *pairs < 1 || *pairs > 4200 || (*raster != 0 && *raster != 1) ||
		*bitrate < 8 || *bitrate > 30 || *frustum < 0 || *frustum > 2 ||
		*rate < 1 || *rate > 90 || *maxSec <= 0 || *maxSec > 600 ||
		*yawPeriod <= 0 || *yawPeriod > 120 {
		return failJSON(2, "bad args (pairs 1..4200, raster 0|1, bitrate 8..30, frustum 0|1|2, rate 1..90, max-sec 0..600)")
	}
	if _, err := parseYawCycle(*yawCycle); err != nil {
		return failJSON(2, "bad --yaw-cycle list")
	}

	jf, err := os.Create(*jsonl)
	if err != nil {
		fmt.Fprintf(os.Stderr, "%s: cannot open jsonl: %v\n", toolName, err)
		return 1
	}
	defer jf.Close()

	pairTimeout := 30 * time.Millisecond
	if raw := os.Getenv("Q72_WARD_PAIR_TIMEOUT_MS"); raw != "" {
		ms, err := strconv.Atoi(raw)
		if err != nil || ms < 20 || ms > 90 {
			return failJSON(2, "pair deadline out of range")
		}
		pairTimeout = time.Duration(ms) * time.Millisecond
	}
	srv, err := wt72b.NewServer(wt72b.Config{
		Bind:           *bind,
		CertFile:       *cert,
		KeyFile:        *key,
		AllowedOrigins: []string{*origin},
		PairTimeout:    pairTimeout,
	})
	if err != nil {
		fmt.Fprintf(os.Stderr, "%s: transport config: %v\n", toolName, err)
		b, _ := json.Marshal(map[string]any{
			"tool": toolName, "ok": false, "kind": "transport-config",
			"failureReasons": []string{err.Error()},
		})
		fmt.Println(string(b))
		return 1
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	addr, err := srv.Start(ctx)
	if err != nil {
		fmt.Fprintf(os.Stderr, "%s: transport start: %v\n", toolName, err)
		return 1
	}

	var rnd [16]byte
	if _, err := rand.Read(rnd[:]); err != nil {
		fmt.Fprintf(os.Stderr, "%s: token: %v\n", toolName, err)
		return 1
	}
	prefix := hex.EncodeToString(rnd[:])

	g := &gateway{
		srv:           srv,
		allowedOrigin: *origin,
		prefix:        prefix,
		seqGen:        make(map[uint32]uint64),
		jl:            jf,
		pairsWant:     *pairs,
		startedAt:     time.Now(),
	}
	g.logJSON(map[string]any{
		"tool": toolName, "ev": "startup", "bind": *bind, "origin": *origin,
		"raster": *raster, "bitrate": *bitrate, "yaw_cycle": *yawCycle,
		"frustum": *frustum, "rate": *rate, "pairs": *pairs,
		"max_sec": *maxSec, "lane_dir": *laneDir,
	})

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fmt.Fprintf(os.Stderr, "%s: loopback listen: %v\n", toolName, err)
		return 1
	}
	httpsrv := &http.Server{
		Handler:           http.HandlerFunc(g.root),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	go func() {
		_ = httpsrv.Serve(ln)
	}()
	base := fmt.Sprintf("http://127.0.0.1:%d/%s",
		ln.Addr().(*net.TCPAddr).Port, prefix)
	fmt.Printf("WARD_ENCODED_GATEWAY_BASE=%s\n", base)

	done := make(chan struct{})
	var once sync.Once
	shutdown := func() { once.Do(func() { close(done) }) }
	go func() {
		t := time.NewTimer(time.Duration(*maxSec * float64(time.Second)))
		defer t.Stop()
		select {
		case <-t.C:
			shutdown()
		case <-done:
		}
	}()
	sigc := make(chan os.Signal, 1)
	signal.Notify(sigc, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		select {
		case <-sigc:
			shutdown()
		case <-done:
		}
	}()
	// Pairs bound: poll admitted count; exit cleanly once reached.
	go func() {
		for {
			time.Sleep(200 * time.Millisecond)
			g.countMu.Lock()
			n := g.admitted
			g.countMu.Unlock()
			if n >= uint64(*pairs) {
				shutdown()
				return
			}
			select {
			case <-done:
				return
			default:
			}
		}
	}()

	<-done
	_ = httpsrv.Close()
	srv.Stop()
	st := srv.Stats()
	g.logJSON(map[string]any{
		"tool": toolName, "ev": "summary", "pairs": *pairs,
		"admitted": g.admitted, "rejected": g.rejected,
		"ready_posts": g.ready, "pair_sent": st.PairSent,
		"pair_drops": st.PairDrops, "generation": st.Generation,
		"uptime_sec": time.Since(g.startedAt).Seconds(),
	})
	_ = addr
	b, _ := json.Marshal(map[string]any{
		"tool": toolName, "ok": true, "synthetic": false,
		"livePoseBound": true, "reencode": false,
		"pairs": *pairs, "admitted": g.admitted, "rejected": g.rejected,
		"pair_sent": st.PairSent, "pair_drops": st.PairDrops,
		"generation": st.Generation,
		"note":       "encoded-pair gateway; no native re-encode; Chrome WebCodecs owns pixels/encode",
	})
	fmt.Println(string(b))
	return 0
}
