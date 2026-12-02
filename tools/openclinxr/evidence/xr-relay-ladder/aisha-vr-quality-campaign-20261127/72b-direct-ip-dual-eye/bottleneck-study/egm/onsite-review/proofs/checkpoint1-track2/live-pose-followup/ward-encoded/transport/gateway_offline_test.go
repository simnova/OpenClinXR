// Offline loopback tests for ward-encoded-gateway (no Quest, no GPU).
//
// A real wt72b server on 127.0.0.1:0 plus a pinned loopback viewer session
// exercises the full contract: pose fetch with exact raw values + injected
// recovery flag + lossless generation, stale-generation fencing across
// viewer sessions, pair identity validation, and SendPairGen admission with
// physical stream delivery to the loopback viewer.
package main

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	wt72b "lane72b"
)

const testOrigin = "http://127.0.0.1:60612"

func testLaneServer(t *testing.T) (*wt72b.Server, *wt72b.CertInfo) {
	t.Helper()
	dir := t.TempDir()
	ci, err := wt72b.GenerateCert(wt72b.CertOptions{
		CertFile: filepath.Join(dir, "leaf.pem"),
		KeyFile:  filepath.Join(dir, "key.pem"),
		Days:     2,
	})
	if err != nil {
		t.Fatal(err)
	}
	s, err := wt72b.NewServer(wt72b.Config{
		Bind:           "127.0.0.1:0",
		CertFile:       ci.CertFile,
		KeyFile:        ci.KeyFile,
		AllowedOrigins: []string{testOrigin},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Stop)
	return s, ci
}

func testViewer(t *testing.T, s *wt72b.Server, ci *wt72b.CertInfo) *wt72b.Client {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	url := fmt.Sprintf("https://%s%s", s.Addr().String(), wt72b.DefaultPath)
	c, err := wt72b.Dial(ctx, url, ci.FprintDER, "127.0.0.1", testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	return c
}

func testPose(seq uint32) *wt72b.Pose {
	mk := func(base float32) [16]float32 {
		var m [16]float32
		for i := range m {
			m[i] = base + float32(i)*0.125
		}
		return m
	}
	return &wt72b.Pose{
		Seq:      seq,
		SampleMs: 1234.5,
		Flags:    0,
		LeftCW:   mk(1), LeftProj: mk(101), RightCW: mk(201), RightPrj: mk(301),
	}
}

func testFrame(t *testing.T, eye uint8, seq, epoch uint32, prev uint32, key bool) []byte {
	t.Helper()
	var flags uint8
	if key {
		flags = wt72b.FrameFlagsBitKey
	}
	p := testPose(seq)
	h := &wt72b.FrameHeader{
		PoseSeq: seq, PrevEncodedSeq: prev, Eye: eye, Flags: flags,
		SampleMs: p.SampleMs, CodedW: 64, CodedH: 64, Epoch: epoch,
		CameraToWorld: p.LeftCW, Projection: p.LeftProj,
	}
	if eye == wt72b.EyeRight {
		h.CameraToWorld = p.RightCW
		h.Projection = p.RightPrj
	}
	hvcc := []byte{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15}
	if !key {
		hvcc = nil
	}
	rec, err := wt72b.MarshalFrame(h, hvcc, []byte{9, 8, 7, 6, 5, 4, 3, 2})
	if err != nil {
		t.Fatal(err)
	}
	return rec
}

func pairBody(l, r []byte) []byte {
	b := make([]byte, 4+len(l)+len(r))
	binary.LittleEndian.PutUint32(b[:4], uint32(len(l)))
	copy(b[4:], l)
	copy(b[4+len(l):], r)
	return b
}

func newTestGateway(s *wt72b.Server) *gateway {
	return &gateway{
		srv: s, allowedOrigin: testOrigin, prefix: "tcap",
		seqGen: make(map[uint32]uint64),
	}
}

func doReq(t *testing.T, h http.Handler, method, path string, hdr map[string]string, body []byte) (int, []byte) {
	t.Helper()
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req := httptest.NewRequest(method, path, rd)
	req.RemoteAddr = "127.0.0.1:1"
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	resp := rec.Result()
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b
}

func getPose(t *testing.T, h http.Handler, base string) (int, map[string]any) {
	t.Helper()
	code, b := doReq(t, h, "GET", base+"/pose",
		map[string]string{"Origin": testOrigin}, nil)
	if code != 200 {
		return code, nil
	}
	var v map[string]any
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal(err)
	}
	return code, v
}

func TestOfflineEndToEnd(t *testing.T) {
	s, ci := testLaneServer(t)
	c := testViewer(t, s, ci)
	g := newTestGateway(s)
	h := http.HandlerFunc(g.root)
	base := "/tcap"

	// No pose yet: 204.
	if code, _ := doReq(t, h, "GET", base+"/pose",
		map[string]string{"Origin": testOrigin}, nil); code != 204 {
		t.Fatalf("empty pose = %d, want 204", code)
	}

	if err := c.SendPose(testPose(7)); err != nil {
		t.Fatal(err)
	}
	var pv map[string]any
	deadline := time.Now().Add(5 * time.Second)
	for {
		code, v := getPose(t, h, base)
		if code == 200 {
			pv = v
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("pose never arrived via gateway")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if uint(pv["seq"].(float64)) != 7 {
		t.Fatalf("seq = %v", pv["seq"])
	}
	genStr, _ := pv["generation"].(string)
	if genStr != "1" {
		t.Fatalf("generation = %q, want \"1\" (lossless string)", genStr)
	}
	if _, ok := pv["generation"].(string); !ok {
		t.Fatal("generation must be a JSON string (lossless)")
	}
	if pv["recover"] != true {
		t.Fatal("fresh session must inject recovery")
	}
	if uint32(pv["flags"].(float64))&wt72b.PoseFlagsBitIDR == 0 {
		t.Fatal("IDR bit not injected into flags")
	}
	// Exact raw values: first matrix element round-trips float32->JSON->float64.
	if got := pv["lcw"].([]any)[0].(float64); got != float64(float32(1)) {
		t.Fatalf("lcw[0] = %v, want exact raw", got)
	}
	if got := pv["sample_ms"].(float64); got != 1234.5 {
		t.Fatalf("sample_ms = %v", got)
	}
	for _, k := range []string{"lcw", "lp", "rcw", "rp"} {
		if len(pv[k].([]any)) != 16 {
			t.Fatalf("%s len = %d, want 16", k, len(pv[k].([]any)))
		}
	}

	// Admit the bound pair.
	l := testFrame(t, 0, 7, 1, 0, true)
	r := testFrame(t, 1, 7, 1, 0, true)
	code, b := doReq(t, h, "POST", base+"/ready", map[string]string{
		"Origin": testOrigin, "Content-Type": "application/octet-stream",
		"X-Capture-Generation": genStr, "X-Capture-Yaw-Deg": "1.0",
	}, pairBody(l, r))
	if code != 200 {
		t.Fatalf("admit = %d %s, want 200", code, b)
	}
	var av map[string]any
	if err := json.Unmarshal(b, &av); err != nil {
		t.Fatal(err)
	}
	if av["ok"] != true || uint(av["seq"].(float64)) != 7 || av["admitted"].(float64) != 1 {
		t.Fatalf("admit receipt = %s", b)
	}
	// Physical delivery to the loopback viewer: one stream per eye.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	seen := map[uint8]bool{}
	for i := 0; i < 2; i++ {
		f, err := c.ReceiveEye(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if f.Header.PoseSeq != 7 {
			t.Fatalf("eye poseSeq = %d", f.Header.PoseSeq)
		}
		seen[f.Header.Eye] = true
	}
	if !seen[0] || !seen[1] {
		t.Fatalf("eyes delivered = %v", seen)
	}

	// Session turnover: closing the first viewer lets a new viewer session in;
	// the generation bumps and old gen replays fence.
	c.Close()
	time.Sleep(300 * time.Millisecond)
	c2 := testViewer(t, s, ci)
	_ = c2
	code, b = doReq(t, h, "POST", base+"/ready", map[string]string{
		"Origin": testOrigin, "Content-Type": "application/octet-stream",
		"X-Capture-Generation": genStr,
	}, pairBody(l, r))
	if code != 409 || !strings.Contains(string(b), "stale-generation") {
		t.Fatalf("replay = %d %s, want 409 stale-generation", code, b)
	}
	var sv map[string]any
	_ = json.Unmarshal(b, &sv)
	if sv["recover"] != true {
		t.Fatal("stale replay must demand recovery")
	}
}

func TestOfflineRejects(t *testing.T) {
	s, ci := testLaneServer(t)
	_ = testViewer(t, s, ci)
	g := newTestGateway(s)
	h := http.HandlerFunc(g.root)
	base := "/tcap"

	oct := map[string]string{"Origin": testOrigin, "Content-Type": "application/octet-stream"}
	// Capability prefix gate.
	if code, _ := doReq(t, h, "GET", "/wrong/pose",
		map[string]string{"Origin": testOrigin}, nil); code != 404 {
		t.Fatalf("bad prefix = %d, want 404", code)
	}
	// Narrow origin gate.
	if code, _ := doReq(t, h, "GET", base+"/pose",
		map[string]string{"Origin": "http://127.0.0.1:9999"}, nil); code != 403 {
		t.Fatalf("bad origin = %d, want 403", code)
	}
	// Malformed body.
	if code, _ := doReq(t, h, "POST", base+"/ready", oct, []byte("junk")); code != 400 {
		t.Fatalf("junk = %d, want 400", code)
	}
	// Pair identity: L seq 7 vs R seq 8.
	l := testFrame(t, 0, 7, 1, 0, true)
	r8 := testFrame(t, 1, 8, 1, 0, true)
	if code, b := doReq(t, h, "POST", base+"/ready", oct, pairBody(l, r8)); code != 409 ||
		!strings.Contains(string(b), "pair-mismatch") {
		t.Fatalf("mismatch = %d %s, want 409 pair-mismatch", code, b)
	}
	// Unknown seq (never offered via GET /pose).
	l9 := testFrame(t, 0, 999, 1, 0, true)
	r9 := testFrame(t, 1, 999, 1, 0, true)
	gen := strconv.FormatUint(s.Generation(), 10)
	hdr := map[string]string{"Origin": testOrigin, "Content-Type": "application/octet-stream",
		"X-Capture-Generation": gen}
	if code, b := doReq(t, h, "POST", base+"/ready", hdr, pairBody(l9, r9)); code != 409 ||
		!strings.Contains(string(b), "unknown-seq") {
		t.Fatalf("unknown = %d %s, want 409 unknown-seq", code, b)
	}
	// Handshakes.
	jh := map[string]string{"Origin": testOrigin, "Content-Type": "application/json"}
	if code, _ := doReq(t, h, "POST", base+"/ready", jh, []byte(`{"t":"ready"}`)); code != 200 {
		t.Fatalf("json ready = %d, want 200", code)
	}
	if code, _ := doReq(t, h, "POST", base+"/hello", jh, []byte(`{}`)); code != 200 {
		t.Fatalf("hello = %d, want 200", code)
	}
	if code, b := doReq(t, h, "GET", base+"/status",
		map[string]string{"Origin": testOrigin}, nil); code != 200 || !strings.Contains(string(b), `"service"`) {
		t.Fatalf("status = %d %s", code, b)
	}
}
