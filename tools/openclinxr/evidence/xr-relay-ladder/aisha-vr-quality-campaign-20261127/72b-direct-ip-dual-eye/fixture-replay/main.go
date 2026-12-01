// Command fixture-replay: cache-replay Go CLI for Lane 72B.
//
// Consumes exact per-eye concatenated Q72F files produced by the real VT
// encoder fixture (--wire-out PREFIX.L.q72f / PREFIX.R.q72f): each record is
// a 176-byte Q72F header (WIRE.md v1, little-endian) followed by exactly
// hvccLen HEVCDecoderConfigurationRecord bytes then exactly auLen coded AU
// bytes. Records are validated with the same markers/limits as the native
// transport (magic Q72F, reserved-zero, eye, hvc1, hvcc/AU caps, key/delta
// hvcc rules, exact record length, no trailing bytes).
//
// Validation (fail closed, before any streaming):
//   - L file holds eye 0 only, R file eye 1 only.
//   - uniform coded geometry; --expect-w/h when set, else one legal studio
//     raster (1680x1760 or 1792x1792); rejects wrong/zero sizes.
//   - L/R poseSeq set intersection equality (no padding, no missing eye).
//   - per-eye dependency continuity: first prev==0 + key, later
//     prev==previous stored seq; single epoch across both eyes; single
//     studio IDR at the first pair when --require-single-idr (default true);
//     later keys rejected.
//   - no synthesized 90 Hz padding: gaps in poseSeq are preserved at pace
//     time, never filled.
//
// Streaming uses the real native Go WebTransport Server (lane72b package,
// same module the transport worker owns). One fresh Server per replay; if
// the viewer session is lost or any frame drops mid-chain the run aborts
// and requires an explicit replay restart (no mid-key recovery fiction).
// Stored records stream verbatim (coded bytes never mutated); prerecorded
// age samples stay as stored (0 in stand-alone fixture mode). RTT stays on
// the separate Q72T echo path and never gates poses.
//
// Start modes (exactly one required):
//   - --bench: wait for a live viewer session AND the actual latest pose
//     (fresh server, so the first pose seen is live, never stale/fabricated).
//   - --fixture-mode: wait for a live viewer session only; frames keep
//     their stored (zero) age sample.
//
// Pacing: absolute deadlines at 90 pairs/s anchored at start, indexed by
// (poseSeq-firstSeq) so skipped scheduled intervals are preserved. Nothing
// is printed to stdout inside the timed window; throughput/counts JSON goes
// to stdout once, after the bounded stop. All diagnostics go to stderr.
//
// Diagnostic resume arm (opt-in --diagnostic-resume-deadline 60, seconds):
//   - bounded exact-60s cached replay (5400 consecutive pairs, untrimmed)
//     proving ONE real 30 ms pair timeout (default PairTimeout, unchanged)
//     can rekey to a fresh codec epoch on the same live generation instead
//     of killing the session. Never a qualification pass, never a product
//     default; 30 ms budget and all gates unchanged.
//   - requires --bench with strict --require-single-idr, untrimmed complete
//     fixture; rejects --require-qualification-fixture, 45 ms pair deadline,
//     injected stale-gen drill, and any offer-spin guard.
//   - on a genuine timeout (errors.Is context.DeadlineExceeded or typed
//     Timeout(), never string matching) with server NeedsRekey armed and the
//     generation live/unchanged across the offer, exactly once and never on
//     the last slot: omit the failed pair plus already-missed grid slots
//     (next scheduled slot strictly after timeout completion; no
//     sleep/rewind of the absolute schedule), then remit the authentic cached
//     startup IDR pair remapped to the fresh epoch (same gen, prev=0) at the
//     resume slot, then consecutive cached prefix deltas remapped to actual
//     slot ids (payload/projection verbatim; missing prefix or mixed keys
//     refuse; second error aborts with full diagnostics).
//   - receipt statuses: "recovered" (one timeout rekeyed) vs "unexercised"
//     (armed, no timeout: plain bench completion, not a recovery proof).
//     Receiver proof must require BOTH decoded ears per pair (no silent
//     half-pair); one orphan row at the failed seq alone is possible because
//     one of the two failed streams may already have FINned, so failed-pair
//     delivery is never claimed.
package main

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"time"

	wt72b "lane72b"
)

const (
	pairsPerSec     = 90
	maxFixtureBytes = 400 << 20 // per-eye offline encoder spool cap
)

// eyeFrames is one eye's validated store: seq -> raw verbatim record.
type eyeFrames struct {
	recs map[uint32][]byte
	hdrs map[uint32]wt72b.FrameHeader
	seqs []uint32 // ascending
}

type validated struct {
	l, r     eyeFrames
	seqs     []uint32 // common ascending poseSeqs (L/R intersection, equality enforced)
	w, h     int
	epoch    uint32
	firstSeq uint32
	lastSeq  uint32
	totalB   int64
}

func failf(format string, a ...any) error { return fmt.Errorf("fixture-replay: "+format, a...) }

// loadEyeFile reads one concatenated Q72F eye file and validates every
// record with the exact wire markers/limits. wantEye is 0 (L) or 1 (R).
func loadEyeFile(path string, wantEye uint8) (eyeFrames, error) {
	var ef eyeFrames
	ef.recs = map[uint32][]byte{}
	ef.hdrs = map[uint32]wt72b.FrameHeader{}
	fi, err := os.Stat(path)
	if err != nil {
		return ef, failf("stat %s: %v", path, err)
	}
	if fi.Size() == 0 {
		return ef, failf("empty file %s (missing/tampered)", path)
	}
	if fi.Size() > maxFixtureBytes {
		return ef, failf("file %s too large (%d bytes > %d): refusing huge fixture", path, fi.Size(), maxFixtureBytes)
	}
	buf, err := os.ReadFile(path)
	if err != nil {
		return ef, failf("read %s: %v", path, err)
	}
	pos := 0
	for pos < len(buf) {
		if len(buf)-pos < wt72b.FrameHeaderLen {
			return ef, failf("%s truncated at byte %d: %d bytes remain < 176-byte header (missing/tampered)", path, pos, len(buf)-pos)
		}
		hdr := buf[pos : pos+wt72b.FrameHeaderLen]
		if string(hdr[0:4]) != wt72b.MagicQ72F {
			return ef, failf("%s bad Q72F magic at byte %d (missing/tampered)", path, pos)
		}
		hvccLen := binary.LittleEndian.Uint32(hdr[28:32])
		auLen := binary.LittleEndian.Uint32(hdr[32:36])
		if hvccLen > wt72b.MaxHvcc {
			return ef, failf("%s hvcc %d > 16384 at byte %d", path, hvccLen, pos)
		}
		if auLen > wt72b.MaxAU {
			return ef, failf("%s AU %d > 2097152 at byte %d", path, auLen, pos)
		}
		total := int64(wt72b.FrameHeaderLen) + int64(hvccLen) + int64(auLen)
		if int64(len(buf)-pos) < total {
			return ef, failf("%s truncated record at byte %d: need %d have %d (missing/tampered)", path, pos, total, len(buf)-pos)
		}
		rec := buf[pos : pos+int(total)]
		h, err := wt72b.ParseFrameHeader(rec)
		if err != nil {
			return ef, failf("%s invalid record at byte %d: %v", path, pos, err)
		}
		if h.Eye != wantEye {
			return ef, failf("%s eye mismatch at byte %d: got eye %d want %d", path, pos, h.Eye, wantEye)
		}
		if h.PoseSeq == 0 {
			return ef, failf("%s poseSeq 0 at byte %d (sequence starts at 1)", path, pos)
		}
		if _, dup := ef.recs[h.PoseSeq]; dup {
			return ef, failf("%s duplicate poseSeq %d (tampered)", path, h.PoseSeq)
		}
		cp := append([]byte(nil), rec...) // verbatim copy for later exact send
		ef.recs[h.PoseSeq] = cp
		ef.hdrs[h.PoseSeq] = h
		pos += int(total)
	}
	if pos != len(buf) {
		return ef, failf("%s trailing bytes after last record (tampered)", path)
	}
	for s := range ef.recs {
		ef.seqs = append(ef.seqs, s)
	}
	sort.Slice(ef.seqs, func(i, j int) bool { return ef.seqs[i] < ef.seqs[j] })
	if len(ef.seqs) == 0 {
		return ef, failf("%s holds no frames", path)
	}
	return ef, nil
}

// validatePairing enforces geometry, L/R set equality, dependency
// continuity/epoch and the single studio IDR rule.
func validatePairing(l, r eyeFrames, expectW, expectH int, requireSingleIDR bool) (validated, error) {
	var v validated
	if len(l.seqs) != len(r.seqs) {
		return v, failf("L/R count mismatch L=%d R=%d (no padding; sets must match exactly)", len(l.seqs), len(r.seqs))
	}
	inR := map[uint32]bool{}
	for _, s := range r.seqs {
		inR[s] = true
	}
	for _, s := range l.seqs {
		if !inR[s] {
			return v, failf("poseSeq %d in L but missing in R (L/R set intersection inequality)", s)
		}
	}
	inL := map[uint32]bool{}
	for _, s := range l.seqs {
		inL[s] = true
	}
	for _, s := range r.seqs {
		if !inL[s] {
			return v, failf("poseSeq %d in R but missing in L (L/R set intersection inequality)", s)
		}
	}
	seqs := append([]uint32(nil), l.seqs...)
	v.seqs = seqs
	v.l, v.r = l, r
	v.firstSeq, v.lastSeq = seqs[0], seqs[len(seqs)-1]

	// Geometry: uniform, legal, L==R per pair.
	var w, h uint16
	var epoch uint32
	for i, s := range seqs {
		lh, rh := l.hdrs[s], r.hdrs[s]
		if lh.CodedW != rh.CodedW || lh.CodedH != rh.CodedH {
			return v, failf("seq %d L/R geometry mismatch L=%dx%d R=%dx%d", s, lh.CodedW, lh.CodedH, rh.CodedW, rh.CodedH)
		}
		if lh.CodedW == 0 || lh.CodedH == 0 {
			return v, failf("seq %d zero coded size (wrong size)", s)
		}
		if i == 0 {
			w, h, epoch = lh.CodedW, lh.CodedH, lh.Epoch
		} else if lh.CodedW != w || lh.CodedH != h {
			return v, failf("seq %d geometry %dx%d != first %dx%d (wrong size; fixtures are single-raster)", s, lh.CodedW, lh.CodedH, w, h)
		}
		if lh.Epoch != epoch || rh.Epoch != epoch {
			return v, failf("seq %d epoch mismatch L=%d R=%d want %d (complete epoch continuity required)", s, lh.Epoch, rh.Epoch, epoch)
		}
		if lh.Epoch < wt72b.CodecEpochStart || rh.Epoch < wt72b.CodecEpochStart {
			return v, failf("seq %d epoch %d < 1", s, epoch)
		}
		v.totalB += int64(len(l.recs[s])) + int64(len(r.recs[s]))
	}
	if expectW > 0 && int(w) != expectW {
		return v, failf("coded width %d != expected %d (wrong size)", w, expectW)
	}
	if expectH > 0 && int(h) != expectH {
		return v, failf("coded height %d != expected %d (wrong size)", h, expectH)
	}
	legal := (w == 1680 && h == 1760) || (w == 1792 && h == 1792)
	if expectW <= 0 && expectH <= 0 && !legal {
		return v, failf("geometry %dx%d is not a legal studio raster (1680x1760 or 1792x1792); pass --expect-w/h to override explicitly", w, h)
	}
	v.w, v.h, v.epoch = int(w), int(h), epoch

	// Dependency continuity + single studio IDR per eye.
	for eye, ef := range map[int]eyeFrames{0: l, 1: r} {
		for i, s := range seqs {
			hd := ef.hdrs[s]
			if i == 0 {
				if hd.PrevEncodedSeq != 0 {
					return v, failf("eye %d first seq %d prev=%d want 0 (continuity)", eye, s, hd.PrevEncodedSeq)
				}
				if !hd.IsKey() {
					return v, failf("eye %d first seq %d is not a key (single studio IDR required at plan start)", eye, s)
				}
				if hd.HvccLen == 0 {
					return v, failf("eye %d first key seq %d carries no hvcC", eye, s)
				}
			} else {
				prev := seqs[i-1]
				if hd.PrevEncodedSeq != prev {
					return v, failf("eye %d seq %d prev=%d want %d (dependency continuity; restart, do not skip)", eye, s, hd.PrevEncodedSeq, prev)
				}
				if requireSingleIDR && hd.IsKey() {
					return v, failf("eye %d seq %d is a later key (periodic/non-explicit IDR rejected in plan fixture)", eye, s)
				}
				if !requireSingleIDR {
					// Relaxed path still enforces key/delta hvcc pairing (already
					// checked by ParseFrameHeader) and chain continuity above.
				} else if hd.HvccLen != 0 {
					return v, failf("eye %d seq %d delta carries hvcC", eye, s)
				}
			}
		}
	}
	return v, nil
}

type options struct {
	validateOnly            bool
	qualification           bool
	left, right             string
	bind                    string
	cert, key               string
	path                    string
	allowOrigin             string
	allowCIDR               string
	expectW, expectH        int
	singleIDR               bool
	bench                   bool
	fixtureMode             bool
	maxPairs                int
	waitS                   float64
	timeoutS                float64
	drainMs                 int
	diagnosticPairTimeoutMs int
	diagnosticRekeyAt       int
	diagnosticResumeS       int
	diagnosticHandoffTrace  bool
	offerSpinGuardMs        int
}

type summary struct {
	Tool                    string     `json:"tool"`
	Mode                    string     `json:"mode"`
	LeftFile                string     `json:"leftFile"`
	RightFile               string     `json:"rightFile"`
	Pairs                   int        `json:"pairs"`
	FirstSeq                uint32     `json:"firstSeq"`
	LastSeq                 uint32     `json:"lastSeq"`
	CodedW                  int        `json:"codedW"`
	CodedH                  int        `json:"codedH"`
	Epoch                   uint32     `json:"epoch"`
	OfferedPerEye           int        `json:"offeredPerEye"`
	SentL                   uint64     `json:"sentL"`
	SentR                   uint64     `json:"sentR"`
	DropsL                  uint64     `json:"dropsL"`
	DropsR                  uint64     `json:"dropsR"`
	ReceivedHint            string     `json:"receivedHint"`
	Seconds                 float64    `json:"seconds"`
	OfferHz                 float64    `json:"offerHz"`
	OfferedMbps             float64    `json:"offeredMbps"`
	LatePairs               int        `json:"latePairs"`
	BenchPoseSeq            uint32     `json:"benchPoseSeq,omitempty"`
	AtomicPair              bool       `json:"atomicPair"`
	CachedMediaSeconds      float64    `json:"cachedMediaSeconds"`
	DiagnosticPairTimeoutMs int        `json:"diagnosticPairTimeoutMs,omitempty"`
	DiagnosticNote          string     `json:"diagnosticNote,omitempty"`
	OfferSpinGuardMs        *int       `json:"offerSpinGuardMs,omitempty"`
	OfferLatenessP95Ms      *float64   `json:"offerLatenessP95Ms,omitempty"`
	OfferSpinTotalMs        *float64   `json:"offerSpinTotalMs,omitempty"`
	DiagnosticRekeyAt       int        `json:"diagnosticRekeyAt,omitempty"`
	RecoverySkippedSeq      uint32     `json:"recoverySkippedSeq,omitempty"`
	RecoveryRestartSeq      uint32     `json:"recoveryRestartSeq,omitempty"`
	RecoveryOldEpoch        uint32     `json:"recoveryOldEpoch,omitempty"`
	RecoveryNewEpoch        uint32     `json:"recoveryNewEpoch,omitempty"`
	DiagnosticResumeS       int        `json:"diagnosticResumeDeadline,omitempty"`
	ResumeStatus            string     `json:"resumeStatus,omitempty"`
	ResumeFailedSeq         uint32     `json:"resumeFailedSeq,omitempty"`
	ResumeNextSeq           uint32     `json:"resumeNextSeq,omitempty"`
	ResumeSkippedAfter      int        `json:"resumeSkippedAfter,omitempty"`
	ResumeOldEpoch          uint32     `json:"resumeOldEpoch,omitempty"`
	ResumeNewEpoch          uint32     `json:"resumeNewEpoch,omitempty"`
	ResumeGeneration        uint64     `json:"resumeGeneration,omitempty"`
	ResumeRestartBytes      int        `json:"resumeRestartBytes,omitempty"`
	AppHandoffNs            [][3]int64 `json:"appHandoffNs,omitempty"`
	// Isolated send-stage diagnostics (only with --diagnostic-handoff-trace
	// on the exact unmodified 5400 bench): SendPath is the resolved
	// Q72_DIAGNOSTIC_SEND_PATH treatment; DirectImmediateOpens /
	// DirectFallbackOpens count immediate vs credit-wait stream opens;
	// SendStages is the bounded in-transport per-pair [seq, open, write-max,
	// close] trace on the host monotonic clock. Absent by default: default
	// sender JSON is unchanged.
	SendPath             string                  `json:"sendPath,omitempty"`
	DirectImmediateOpens uint64                  `json:"directImmediateOpens,omitempty"`
	DirectFallbackOpens  uint64                  `json:"directFallbackOpens,omitempty"`
	SendStages           []wt72b.SendStageSample `json:"sendStages,omitempty"`
	// Pacer bundle (Track 1) counters. PacerBundle is "on" only when the
	// native mach_wait_until + SendPairBorrowed path actually executed;
	// PacerSends counts borrowed sends; PreWriteGapMaxMs/PreWriteGapOver20
	// track the schedule pre-write interval (previous SendPair return ->
	// next SendPair entry) max and >20ms count; HandoffTag labels the
	// appHandoffNs proof arrays ("pacer-bundle" vs "baseline").
	PacerBundle        string  `json:"pacerBundle,omitempty"`
	PacerSends         int     `json:"pacerSends,omitempty"`
	PacerBorrowedPairs uint64  `json:"pacerBorrowedPairs,omitempty"`
	PreWriteGapMaxMs   float64 `json:"preWriteGapMaxMs,omitempty"`
	PreWriteGapOver20  int     `json:"preWriteGapOver20,omitempty"`
	HandoffTag         string  `json:"handoffTag,omitempty"`
	GCDiagnostic       string  `json:"gcDiagnostic,omitempty"`
}

func splitCSV(s string) []string {
	if strings.TrimSpace(s) == "" {
		return nil
	}
	var out []string
	for _, p := range strings.Split(s, ",") {
		if q := strings.TrimSpace(p); q != "" {
			out = append(out, q)
		}
	}
	return out
}

func main() {
	var o options
	flag.StringVar(&o.left, "left", "", "L eye concatenated Q72F file (eye 0 only)")
	flag.StringVar(&o.right, "right", "", "R eye concatenated Q72F file (eye 1 only)")
	flag.StringVar(&o.bind, "bind", "127.0.0.1:0", "explicit IP:port bind (port 0 = ephemeral loopback)")
	flag.StringVar(&o.cert, "cert", "", "leaf PEM path (empty = ephemeral local cert)")
	flag.StringVar(&o.key, "key", "", "leaf key PEM path (empty = ephemeral local cert)")
	flag.StringVar(&o.path, "path", wt72b.DefaultPath, "WebTransport path")
	flag.StringVar(&o.allowOrigin, "allow-origin", "", "comma-separated exact Origin allowlist (empty denies browser origins)")
	flag.StringVar(&o.allowCIDR, "allow-cidr", "", "comma-separated client IP/CIDR allowlist (empty allows all; set explicit range for physical route)")
	flag.IntVar(&o.expectW, "expect-w", 0, "required coded width (0 = accept any single legal studio raster)")
	flag.IntVar(&o.expectH, "expect-h", 0, "required coded height (0 = accept any single legal studio raster)")
	flag.BoolVar(&o.validateOnly, "validate-only", false, "read and validate the stored stereo fixture without opening UDP")
	flag.BoolVar(&o.qualification, "require-qualification-fixture", false, "require exact slots 1 through 5400, one initial IDR, and explicit raster")
	flag.BoolVar(&o.singleIDR, "require-single-idr", true, "reject any key after the first pair")
	flag.BoolVar(&o.bench, "bench", false, "live start: wait for session AND actual latest pose")
	flag.BoolVar(&o.fixtureMode, "fixture-mode", false, "fixture start: wait for session only, keep stored (zero) age samples")
	flag.IntVar(&o.maxPairs, "max-pairs", 0, "cap streamed pairs (0 = all)")
	flag.Float64Var(&o.waitS, "wait-s", 30, "bound waiting for start condition (seconds)")
	flag.Float64Var(&o.timeoutS, "timeout-s", 0, "bound whole run (seconds; 0 = pairs/90 + wait + 15)")
	flag.IntVar(&o.drainMs, "drain-ms", 500, "post-offer drain before stop (ms)")
	flag.IntVar(&o.diagnosticPairTimeoutMs, "diagnostic-pair-timeout-ms", 0, "diagnostic-only single-purpose 45ms pair deadline with --bench; never a qualification pass or product default")
	flag.IntVar(&o.diagnosticRekeyAt, "diagnostic-rekey-at", 0, "diagnostic-only bounded physical recovery drill at one seq (exact 1800) with strict --bench; never with qualification or 45ms mode")
	flag.IntVar(&o.diagnosticResumeS, "diagnostic-resume-deadline", 0, "diagnostic-only bounded resume arm: exact 60 (seconds) with strict --bench; one real 30ms pair timeout may rekey to a fresh epoch; never with qualification, 45ms, stale-gen drill, or spin guard")
	flag.IntVar(&o.offerSpinGuardMs, "diagnostic-offer-spin-ms", -1, "diagnostic: use 0ms or 1ms offer pacing guard")
	flag.BoolVar(&o.diagnosticHandoffTrace, "diagnostic-handoff-trace", false, "exact 60s strict bench: report [seq, SendPair entry ns, return ns] on host monotonic clock; also arms the bounded in-transport per-pair stage trace (Q72_DIAGNOSTIC_SEND_PATH selects baseline|direct-open)")
	flag.Parse()

	if err := run(o); err != nil {
		fmt.Fprintf(os.Stderr, "fixture-replay: %v\n", err)
		os.Exit(1)
	}
}

func run(o options) error {
	if o.offerSpinGuardMs != -1 && (o.offerSpinGuardMs < 0 || o.offerSpinGuardMs > 1 ||
		!o.bench || o.validateOnly || o.diagnosticPairTimeoutMs != 0 || o.diagnosticRekeyAt != 0 || o.diagnosticResumeS != 0) {
		return failf("offer spin explicitly requires 0 or 1ms on a regular bench replay")
	}
	if o.diagnosticHandoffTrace && (!o.bench || o.validateOnly || o.fixtureMode || o.maxPairs != 0 ||
		!o.singleIDR || o.offerSpinGuardMs != -1 || o.diagnosticPairTimeoutMs != 0 ||
		o.diagnosticRekeyAt != 0 || o.diagnosticResumeS != 0) {
		return failf("handoff trace requires one unmodified 60s bench replay")
	}
	// The direct-open / pair-stream scheduling treatments are only valid
	// inside the exact instrumented bench: they require the handoff-trace
	// flag (which itself enforces the unmodified 5400 strict bench), so an
	// unattributed treatment run fails closed here. Baseline needs no flag.
	if sp := strings.TrimSpace(os.Getenv(wt72b.SendPathEnv)); (sp == "direct-open" || sp == "pair-stream") && !o.diagnosticHandoffTrace {
		return failf("Q72_DIAGNOSTIC_SEND_PATH=%s requires --diagnostic-handoff-trace on one unmodified 60s bench replay", sp)
	}
	if o.left == "" || o.right == "" {
		return failf("need --left and --right Q72F files")
	}
	if !o.validateOnly && o.bench == o.fixtureMode {
		return failf("pass exactly one of --bench (live pose start) or --fixture-mode (marked fixture start)")
	}
	host, _, err := net.SplitHostPort(o.bind)
	if err != nil || net.ParseIP(host) == nil {
		return failf("explicit IP bind required")
	}
	if !net.ParseIP(host).IsLoopback() && (o.cert == "" || o.key == "" || len(splitCSV(o.allowOrigin)) == 0 || len(splitCSV(o.allowCIDR)) == 0) {
		return failf("Direct-IP bind requires explicit cert, key, allowed origin, and peer CIDR")
	}
	if (o.cert == "") != (o.key == "") {
		return failf("provide both cert and key")
	}
	if o.qualification && (!o.singleIDR || o.expectW == 0 || o.expectH == 0 || o.maxPairs != 0) {
		return failf("qualification fixtures need both explicit dimensions, one startup IDR and no pair cap")
	}
	if o.diagnosticPairTimeoutMs != 0 {
		if o.diagnosticPairTimeoutMs != 45 {
			return failf("refusing --diagnostic-pair-timeout-ms %d: exact 45 only", o.diagnosticPairTimeoutMs)
		}
		if !o.bench || o.fixtureMode || o.validateOnly {
			return failf("refusing diagnostic pair timeout without --bench (diagnostic-only, never a qualification pass)")
		}
		if o.qualification {
			return failf("refusing diagnostic pair timeout with --require-qualification-fixture (diagnostic-only, never a qualification pass)")
		}
	}
	if o.diagnosticRekeyAt != 0 {
		if o.diagnosticRekeyAt != 1800 {
			return failf("refusing --diagnostic-rekey-at %d: exact 1800 only", o.diagnosticRekeyAt)
		}
		if !o.bench || o.fixtureMode || o.validateOnly {
			return failf("refusing diagnostic rekey drill without strict --bench (diagnostic-only, never a qualification pass)")
		}
		if o.qualification {
			return failf("refusing diagnostic rekey drill with --require-qualification-fixture (diagnostic-only, never a qualification pass)")
		}
		if o.diagnosticPairTimeoutMs != 0 {
			return failf("refusing diagnostic rekey drill with 45ms pair deadline (drill keeps the 30ms pair deadline)")
		}
		if !o.singleIDR {
			return failf("refusing diagnostic rekey drill without --require-single-idr (strict replay only)")
		}
	}
	if o.diagnosticResumeS != 0 {
		if o.diagnosticResumeS != DiagnosticResumeDeadlineSeconds {
			return failf("refusing --diagnostic-resume-deadline %d: exact %d only", o.diagnosticResumeS, DiagnosticResumeDeadlineSeconds)
		}
		if !o.bench || o.fixtureMode || o.validateOnly {
			return failf("refusing diagnostic resume drill without strict --bench (diagnostic-only, never a qualification pass)")
		}
		if o.qualification {
			return failf("refusing diagnostic resume drill with --require-qualification-fixture (diagnostic-only, never a qualification pass)")
		}
		if o.diagnosticPairTimeoutMs != 0 {
			return failf("refusing diagnostic resume drill with 45ms pair deadline (drill keeps the 30ms pair deadline)")
		}
		if o.diagnosticRekeyAt != 0 {
			return failf("refusing diagnostic resume drill with injected stale-gen drill (one real timeout only)")
		}
		if o.offerSpinGuardMs != -1 {
			return failf("refusing diagnostic resume drill with offer spin guard (baseline pacing only)")
		}
		if !o.singleIDR {
			return failf("refusing diagnostic resume drill without --require-single-idr (strict replay only)")
		}
		if o.maxPairs != 0 {
			return failf("refusing diagnostic resume drill with --max-pairs (untrimmed complete 60s fixture required)")
		}
	}
	mode := "fixture"
	if o.bench {
		mode = "bench"
	}
	efL, err := loadEyeFile(o.left, wt72b.EyeLeft)
	if err != nil {
		return err
	}
	efR, err := loadEyeFile(o.right, wt72b.EyeRight)
	if err != nil {
		return err
	}
	v, err := validatePairing(efL, efR, o.expectW, o.expectH, o.singleIDR)
	if err != nil {
		return err
	}
	seqs := v.seqs
	if o.maxPairs > 0 && o.maxPairs < len(seqs) {
		seqs = seqs[:o.maxPairs]
		// Re-check continuity on the capped prefix: capping only drops the
		// tail, so the head chain stays valid; epoch/geometry unchanged.
	}
	if len(seqs) == 0 {
		return failf("nothing to stream")
	}

	if (o.qualification || o.diagnosticHandoffTrace) && (len(seqs) != 5400 || seqs[0] != 1 || seqs[len(seqs)-1] != 5400) {
		return failf("qualification fixture requires all 5400 consecutive encoded pairs")
	}
	resume := o.diagnosticResumeS == DiagnosticResumeDeadlineSeconds
	if resume {
		if len(seqs) != 5400 || seqs[len(seqs)-1]-seqs[0]+1 != 5400 {
			return failf("diagnostic resume drill requires one untrimmed complete 60s fixture (5400 pairs, got %d span %d)", len(seqs), seqs[len(seqs)-1]-seqs[0]+1)
		}
		for i, s := range seqs {
			if s != seqs[0]+uint32(i) {
				return failf("diagnostic resume drill requires consecutive slots (gap at index %d seq %d)", i, s)
			}
		}
	}
	if o.validateOnly {
		mediaSeconds := float64(seqs[len(seqs)-1]-seqs[0]+1) / pairsPerSec
		return json.NewEncoder(os.Stdout).Encode(map[string]any{
			"scope": "cached-fixture-only", "pairs": len(seqs), "width": v.w, "height": v.h,
			"mediaSeconds": mediaSeconds, "wireMbpsAt90": float64(v.totalB) * 8 / mediaSeconds / 1e6,
			"singleIDRRequired": o.singleIDR, "qualificationFixture": o.qualification,
		})
	}
	timeoutS := o.timeoutS
	if timeoutS <= 0 {
		timeoutS = float64(len(seqs))/pairsPerSec + o.waitS + 15
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutS*float64(time.Second)))
	defer cancel()

	// Certs: explicit paths for the physical route; ephemeral local leaf
	// (with advertised fingerprint on stderr) for Mac-to-browser smoke.
	certFile, keyFile := o.cert, o.key
	var tmpDir string
	if certFile == "" || keyFile == "" {
		tmpDir, err = os.MkdirTemp("", "fixture-replay-cert")
		if err != nil {
			return err
		}
		defer os.RemoveAll(tmpDir)
		ci, err := wt72b.GenerateCert(wt72b.CertOptions{
			IPs:      []net.IP{net.ParseIP("127.0.0.1"), net.ParseIP("::1")},
			CertFile: filepath.Join(tmpDir, "leaf.pem"),
			KeyFile:  filepath.Join(tmpDir, "key.pem"),
			Days:     wt72b.DefaultCertDays,
		})
		if err != nil {
			return failf("ephemeral cert: %v", err)
		}
		certFile, keyFile = ci.CertFile, ci.KeyFile
		fmt.Fprintf(os.Stderr, "diagnostic: ephemeral leaf sha256DER(hex)=%s notAfter=%s\n", ci.FprintDER, ci.NotAfter.UTC().Format(time.RFC3339))
	}

	cfg := wt72b.Config{
		Bind:           o.bind,
		CertFile:       certFile,
		KeyFile:        keyFile,
		Path:           o.path,
		AllowedOrigins: splitCSV(o.allowOrigin),
		AllowCIDR:      splitCSV(o.allowCIDR),
	}
	if o.diagnosticPairTimeoutMs == 45 {
		cfg.PairTimeout = 45 * time.Millisecond
	}
	srv, err := wt72b.NewServer(cfg)
	if err != nil {
		return failf("new server: %v", err)
	}
	addr, err := srv.Start(ctx)
	if err != nil {
		return failf("server start: %v", err)
	}
	defer srv.Stop()
	fmt.Fprintf(os.Stderr, "diagnostic: serving %s%s mode=%s pairs=%d raster=%dx%d epoch=%d first=%d last=%d\n",
		addr.String(), o.path, mode, len(seqs), v.w, v.h, v.epoch, seqs[0], seqs[len(seqs)-1])
	if o.diagnosticPairTimeoutMs == 45 {
		fmt.Fprintf(os.Stderr, "diagnostic: diagnostic-only pair-timeout=45ms with --bench; not a qualification pass; not a product default\n")
	}

	// Start condition: live session always; plus actual latest pose in bench.
	waitUntil := time.Now().Add(time.Duration(o.waitS * float64(time.Second)))
	var benchSeq uint32
	for {
		st := srv.Stats()
		if st.HasSession {
			if !o.bench {
				break
			}
			out := make([]byte, wt72b.PoseLen)
			if n := srv.LatestPose(out); n == wt72b.PoseLen {
				if p, perr := wt72b.ParsePose(out); perr == nil {
					benchSeq = p.Seq
					break
				}
			}
		}
		if time.Now().After(waitUntil) {
			if o.bench {
				return failf("start condition unmet within %.1fs: need live session + actual latest pose (no stale/fabricated start)", o.waitS)
			}
			return failf("start condition unmet within %.1fs: need live viewer session", o.waitS)
		}
		select {
		case <-ctx.Done():
			return failf("context done while waiting for start: %v", ctx.Err())
		case <-time.After(5 * time.Millisecond):
		}
	}
	if tmpDir != "" {
		_ = tmpDir
	}

	// Timed window: absolute 90 Hz deadlines preserving skipped intervals.
	// No stdout inside this window; no per-frame logs at all.
	intervalNs := int64(time.Second) / pairsPerSec
	// Default-off scheduling bundle: when armed (Q72_SCHED_BUNDLE=1), elevate
	// this actual 90 Hz release loop thread (LockOSThread + verified
	// USER_INTERACTIVE) for the timed window. Fail-closed on arm rejection.
	// Disabled path is silent and pays no per-packet cost (single arm here,
	// never in the loop).
	var pacerRestore func() error
	if srv.SchedArmed() {
		restore, aerr := wt72b.ArmPacerThread("pacer")
		if aerr != nil {
			return aerr
		}
		pacerRestore = restore
		defer func() {
			if rerr := pacerRestore(); rerr != nil {
				fmt.Fprintf(os.Stderr, "fixture-replay: pacer restore: %v\n", rerr)
			}
		}()
	}
	// Default-off pacer bundle (Track 1): native mach_wait_until pacing +
	// SendPairBorrowed zero-copy on the exact baseline path. Fail closed on
	// incompatible configs; baseline zero behavior unchanged when off.
	pacerOn, gcDiagOn, err := resolvePacer(srv, o.diagnosticHandoffTrace, o.offerSpinGuardMs, o.diagnosticPairTimeoutMs, o.diagnosticRekeyAt, o.diagnosticResumeS)
	if err != nil {
		return err
	}
	if pacerOn {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		fmt.Fprintf(os.Stderr, "q72-pacer bundle=on baseline send path native=mach_wait_until spinTail=%v\n", pacerSpinTail)
	}
	t0 := time.Now() // anchored at live start, never stale
	base := seqs[0]
	before := srv.Stats()
	var appHandoffs [][3]int64
	if o.diagnosticHandoffTrace {
		appHandoffs = make([][3]int64, 0, len(seqs))
		// Bounded in-transport stage trace: one preallocated record per
		// pair, both send-path arms instrumented equally.
		if err := srv.EnableSendStageTrace(len(seqs)); err != nil {
			return failf("enable send stage trace: %v", err)
		}
		fmt.Fprintf(os.Stderr, "diagnostic: send-path mode=%s stage-trace armed for %d pairs (%s)\n", srv.SendPath(), len(seqs), wt72b.SendPathEnv)
	}
	var offeredBytes int64
	late := 0
	var paceStats PaceStats
	var spinTotalNs int64
	offered := 0
	pacerSends := 0
	var preWriteMaxNs int64
	preWriteOver20 := 0
	var prevReturnNs int64 = -1
	var gcSamples []gcSample
	maxL, maxR := 0, 0
	drill := o.diagnosticRekeyAt != 0
	var skippedSeq, restartSeq, newEpoch uint32
	var fenceInjected, recoveryMarked bool
	var srcIDRSeq uint32
	var srcSlotBytes, restartBytes int
	if drill {
		skippedSeq = uint32(o.diagnosticRekeyAt)
		found, isLast := false, true
		for i, s := range seqs {
			if s == skippedSeq {
				found = true
				isLast = i == len(seqs)-1
				break
			}
		}
		if !found {
			return failf("diagnostic rekey drill seq %d not in fixture stream (nothing injected)", skippedSeq)
		}
		if isLast {
			return failf("diagnostic rekey drill seq %d is the last slot (no restart slot after fence)", skippedSeq)
		}
		if skippedSeq <= base {
			return failf("diagnostic rekey drill seq %d must be after first seq %d", skippedSeq, base)
		}
		if v.epoch+1 <= v.epoch || v.epoch+1 < wt72b.CodecEpochStart {
			return failf("diagnostic rekey drill epoch overflow (old=%d)", v.epoch)
		}
		newEpoch = v.epoch + 1
		restartSeq = skippedSeq + 1
		srcIDRSeq = base
	}
	var resumeFailedSeq, resumeNextSeq uint32
	var resumeSkippedAfter int
	var resumeGen uint64
	var resumeRestartBytes int
	var resumeTimeouts int
	var resumeIdx = -1
	var resumeRecovered bool
	var resumeNewEpoch uint32
	if resume {
		if v.epoch+1 <= v.epoch || v.epoch+1 < wt72b.CodecEpochStart {
			return failf("diagnostic resume drill epoch overflow (old=%d)", v.epoch)
		}
		resumeNewEpoch = v.epoch + 1
		resumeGen = srv.Generation()
		if resumeGen == 0 || resumeGen == wt72b.UnknownGen {
			return failf("diagnostic resume drill requires a pinned live generation")
		}
		fmt.Fprintf(os.Stderr, "diagnostic: resume arm exact-60s strict --bench; 30ms pair deadline unchanged; same-gen fresh-epoch rekey on one real timeout; not a qualification pass; not a product default\n")
	}
	for idx := 0; idx < len(seqs); idx++ {
		s := seqs[idx]
		deadline := t0.Add(time.Duration(int64(s-base) * intervalNs))
		if pacerOn {
			spin, lateness, err := WaitUntilPacer(ctx, deadline)
			if err != nil {
				return failf("pacer replay ended at seq %d: %v", s, err)
			}
			paceStats.Add(spin, lateness)
			spinTotalNs += spin
			pacerSends++ // pacing action executed; borrowed send counted below
			if lateness > int64(time.Millisecond) {
				late++
			}
		} else if o.offerSpinGuardMs >= 0 {
			spin, lateness, err := WaitUntilOffer(ctx, deadline, time.Duration(o.offerSpinGuardMs)*time.Millisecond)
			if err != nil {
				return failf("paced replay ended at seq %d: %v", s, err)
			}
			paceStats.Add(spin, lateness)
			spinTotalNs += spin
			if lateness > int64(time.Millisecond) {
				late++
			}
		} else if now := time.Now(); now.Before(deadline) {
			select {
			case <-ctx.Done():
				return failf("context done mid-replay at seq %d: %v (restart replay explicitly)", s, ctx.Err())
			case <-time.After(deadline.Sub(now)):
			}
		} else if now.Sub(deadline) > time.Millisecond {
			late++ // grace: sub-ms overshoot is timer granularity, not a missed interval
		}
		if drill && s == skippedSeq {
			// Bounded fence: one stale-generation offer, no media authored.
			curGen := srv.Generation()
			if curGen == wt72b.UnknownGen || curGen == 0 {
				return failf("diagnostic rekey drill has no live generation at seq %d (restart replay explicitly)", s)
			}
			staleGen := curGen + 1
			if staleGen == wt72b.UnknownGen || staleGen == 0 || staleGen == curGen {
				staleGen = curGen + 2
			}
			lrec, rrec := v.l.recs[s], v.r.recs[s] // verbatim source bytes for the fence probe only
			ferr := srv.SendPairGen(staleGen, lrec, rrec)
			if !errors.Is(ferr, wt72b.ErrStaleGen) {
				return failf("diagnostic rekey drill fence seq %d: want ErrStaleGen got %v (restart replay explicitly)", s, ferr)
			}
			if !srv.NeedsRekey() {
				return failf("diagnostic rekey drill fence seq %d did not arm NeedsRekey (restart replay explicitly)", s)
			}
			fenceInjected = true
			select {
			case <-ctx.Done():
				return failf("context done mid-replay at seq %d: %v (restart replay explicitly)", s, ctx.Err())
			default:
			}
			continue // omit exactly this slot; deadline slot stays consumed
		}
		lrec, rrec := v.l.recs[s], v.r.recs[s] // verbatim; coded bytes never mutated
		if drill && fenceInjected && s > skippedSeq {
			// Same-connection recovery: authentic prefix bytes remapped onto
			// the live wire sequence with a fresh bumped epoch. Only
			// poseSeq/prev/epoch change; eye/flags/raster/coded bytes stay.
			offset := s - restartSeq
			srcSeq := base + offset
			lsrc, okL := v.l.recs[srcSeq]
			rsrc, okR := v.r.recs[srcSeq]
			if !okL || !okR {
				return failf("diagnostic rekey drill missing prefix srcSeq %d for wire seq %d", srcSeq, s)
			}
			lh, err := wt72b.ParseFrameHeader(lsrc)
			if err != nil {
				return failf("diagnostic rekey drill bad prefix L srcSeq %d: %v", srcSeq, err)
			}
			rh, err := wt72b.ParseFrameHeader(rsrc)
			if err != nil {
				return failf("diagnostic rekey drill bad prefix R srcSeq %d: %v", srcSeq, err)
			}
			if s == restartSeq {
				if !lh.IsKey() || !rh.IsKey() {
					return failf("diagnostic rekey drill prefix srcSeq %d is not a synced IDR pair", srcSeq)
				}
			} else if lh.IsKey() || rh.IsKey() {
				return failf("diagnostic rekey drill prefix srcSeq %d is not a delta (strict single-IDR prefix only)", srcSeq)
			}
			var newPrev uint32
			if s != restartSeq {
				newPrev = s - 1
			}
			ln, rn, err := remapRecoveryPair(lsrc, rsrc, s, newPrev, newEpoch)
			if err != nil {
				return failf("diagnostic rekey drill remap wire %d src %d: %v", s, srcSeq, err)
			}
			lrec, rrec = ln, rn
			if s == restartSeq {
				srcSlotBytes = len(lsrc) + len(rsrc)
				restartBytes = len(lrec) + len(rrec)
			}
		}
		if resume && resumeTimeouts == 1 && resumeIdx >= 0 && idx >= resumeIdx {
			// Same-generation recovery: authentic cached prefix bytes remapped
			// onto live wire slots with a fresh bumped epoch. Only
			// poseSeq/prev/epoch change; eye/flags/raster/coded bytes stay.
			k := idx - resumeIdx
			srcSeq := base + uint32(k)
			lsrc, okL := v.l.recs[srcSeq]
			rsrc, okR := v.r.recs[srcSeq]
			if !okL || !okR {
				return failf("diagnostic resume drill missing prefix srcSeq %d for wire seq %d", srcSeq, s)
			}
			lh, err := wt72b.ParseFrameHeader(lsrc)
			if err != nil {
				return failf("diagnostic resume drill bad prefix L srcSeq %d: %v", srcSeq, err)
			}
			rh, err := wt72b.ParseFrameHeader(rsrc)
			if err != nil {
				return failf("diagnostic resume drill bad prefix R srcSeq %d: %v", srcSeq, err)
			}
			if lh.IsKey() != rh.IsKey() {
				return failf("diagnostic resume drill prefix srcSeq %d mixed keys (refusing)", srcSeq)
			}
			if k == 0 {
				if !lh.IsKey() || !rh.IsKey() {
					return failf("diagnostic resume drill prefix srcSeq %d is not a synced IDR pair", srcSeq)
				}
			} else if lh.IsKey() || rh.IsKey() {
				return failf("diagnostic resume drill prefix srcSeq %d is not a delta (strict single-IDR prefix only)", srcSeq)
			}
			var newPrev uint32
			if k > 0 {
				newPrev = seqs[idx-1]
			}
			ln, rn, err := remapRecoveryPair(lsrc, rsrc, s, newPrev, resumeNewEpoch)
			if err != nil {
				return failf("diagnostic resume drill remap wire %d src %d: %v", s, srcSeq, err)
			}
			lrec, rrec = ln, rn
			if k == 0 {
				resumeRestartBytes = len(lrec) + len(rrec)
			}
		}
		if len(lrec) > maxL {
			maxL = len(lrec)
		}
		if len(rrec) > maxR {
			maxR = len(rrec)
		}
		var err error
		// Schedule pre-write interval: previous SendPair return -> this
		// SendPair entry (host monotonic). Tracks the >20ms stall signal
		// from the disposition (priorReturnToNextEntryMs) on both arms.
		entryNs := time.Since(t0).Nanoseconds()
		if prevReturnNs >= 0 {
			gap := entryNs - prevReturnNs
			if gap > preWriteMaxNs {
				preWriteMaxNs = gap
			}
			if gap > int64(20*time.Millisecond) {
				preWriteOver20++
				if gcDiagOn && len(gcSamples) < 32 {
					var ms runtime.MemStats
					runtime.ReadMemStats(&ms)
					var lastNs uint64
					if len(ms.PauseNs) > 0 {
						// PauseNs is a ring of recent GC pauses; report the
						// most recent slot as the nearby last-pause sample.
						lastNs = ms.PauseNs[(ms.NumGC+uint32(len(ms.PauseNs))-1)%uint32(len(ms.PauseNs))]
					}
					gcSamples = append(gcSamples, gcSample{
						seq: s, gapMs: float64(gap) / float64(time.Millisecond),
						monoNs: entryNs, numGC: ms.NumGC,
						pauseTotal: ms.PauseTotalNs, lastPauseNs: lastNs,
					})
				}
			}
		}
		if pacerOn {
			handoffNs := time.Since(t0).Nanoseconds()
			err = srv.SendPairBorrowed(srv.Generation(), lrec, rrec)
			if o.diagnosticHandoffTrace {
				appHandoffs = append(appHandoffs, [3]int64{int64(s), handoffNs, time.Since(t0).Nanoseconds()})
			}
		} else if o.diagnosticHandoffTrace {
			handoffNs := time.Since(t0).Nanoseconds()
			err = srv.SendPair(lrec, rrec)
			appHandoffs = append(appHandoffs, [3]int64{int64(s), handoffNs, time.Since(t0).Nanoseconds()})
		} else if resume {
			err = srv.SendPairGen(resumeGen, lrec, rrec)
		} else {
			err = srv.SendPair(lrec, rrec)
		}
		if err != nil {
			if !resume {
				fmt.Fprintf(os.Stderr, "diagnostic: pair failure seq=%d completed=%d replayElapsedMs=%.1f failedPairBytes=%d maxL=%d maxR=%d sentBytes=%d err=%v (restart replay explicitly)\n",
					s, offered, float64(time.Since(t0))/float64(time.Millisecond), len(lrec)+len(rrec), maxL, maxR, offeredBytes, err)
				return failf("SendPair seq %d: %v (restart replay explicitly)", s, err)
			}
			if resumeTimeouts >= 1 {
				fmt.Fprintf(os.Stderr, "diagnostic: resume second failure seq=%d firstFailed=%d resumeSeq=%d completed=%d replayElapsedMs=%.1f failedPairBytes=%d maxL=%d maxR=%d sentBytes=%d oldEpoch=%d newEpoch=%d gen=%d err=%v (aborting; restart replay explicitly)\n",
					s, resumeFailedSeq, resumeNextSeq, offered, float64(time.Since(t0))/float64(time.Millisecond), len(lrec)+len(rrec), maxL, maxR, offeredBytes, v.epoch, resumeNewEpoch, resumeGen, err)
				return failf("diagnostic resume drill second failure at seq %d (first failed %d): %v (aborting; restart replay explicitly)", s, resumeFailedSeq, err)
			}
			if !isPairTimeout(err) {
				fmt.Fprintf(os.Stderr, "diagnostic: resume non-timeout failure seq=%d completed=%d replayElapsedMs=%.1f failedPairBytes=%d maxL=%d maxR=%d sentBytes=%d oldEpoch=%d gen=%d err=%v (not a timeout; restart replay explicitly)\n",
					s, offered, float64(time.Since(t0))/float64(time.Millisecond), len(lrec)+len(rrec), maxL, maxR, offeredBytes, v.epoch, resumeGen, err)
				return failf("diagnostic resume drill failure at seq %d is not a pair timeout: %v (restart replay explicitly)", s, err)
			}
			genAfter := srv.Generation()
			if genAfter != resumeGen || !srv.NeedsRekey() {
				fmt.Fprintf(os.Stderr, "diagnostic: resume timeout seq=%d refused completed=%d resumeGen=%d genAfter=%d needsRekey=%v err=%v (gen must stay live/same with rekey armed; restart replay explicitly)\n",
					s, offered, resumeGen, genAfter, srv.NeedsRekey(), err)
				return failf("diagnostic resume drill timeout at seq %d refused: gen live/same with NeedsRekey required (gen %d->%d): %v (restart replay explicitly)", s, resumeGen, genAfter, err)
			}
			if idx == len(seqs)-1 {
				fmt.Fprintf(os.Stderr, "diagnostic: resume timeout seq=%d is the last slot (no restart slot; restart replay explicitly)\n", s)
				return failf("diagnostic resume drill timeout at last slot seq %d (no restart slot; restart replay explicitly)", s)
			}
			now := time.Now()
			nxt := -1
			for j := idx + 1; j < len(seqs); j++ {
				if dl := t0.Add(time.Duration(int64(seqs[j]-base) * intervalNs)); dl.After(now) {
					nxt = j
					break
				}
			}
			if nxt < 0 {
				return failf("diagnostic resume drill timeout at seq %d: no scheduled slot strictly after timeout completion (restart replay explicitly)", s)
			}
			resumeTimeouts = 1
			resumeFailedSeq = s
			resumeNextSeq = seqs[nxt]
			resumeSkippedAfter = nxt - idx - 1
			resumeIdx = nxt
			fmt.Fprintf(os.Stderr, "diagnostic: resume timeout failedSeq=%d nextSeq=%d skippedAfter=%d completed=%d replayElapsedMs=%.1f failedPairBytes=%d oldEpoch=%d newEpoch=%d gen=%d err=%v (failed pair unclaimed; receiver must show both ears, orphan row at failed seq possible)\n",
				s, resumeNextSeq, resumeSkippedAfter, offered, float64(time.Since(t0))/float64(time.Millisecond), len(lrec)+len(rrec), v.epoch, resumeNewEpoch, resumeGen, err)
			idx = nxt - 1 // for-loop increment lands on the resume slot; absolute schedule untouched
			continue
		}
		offered++
		offeredBytes += int64(len(lrec)) + int64(len(rrec))
		prevReturnNs = time.Since(t0).Nanoseconds()
		if drill && fenceInjected && !recoveryMarked && s == restartSeq {
			fmt.Fprintf(os.Stderr, "diagnostic: recovery drill fence skippedSeq=%d restartSeq=%d srcIDRSeq=%d oldEpoch=%d newEpoch=%d srcSlotBytes=%d restartBytes=%d\n",
				skippedSeq, restartSeq, srcIDRSeq, v.epoch, newEpoch, srcSlotBytes, restartBytes)
			recoveryMarked = true
		}
		if resume && resumeTimeouts == 1 && !resumeRecovered && idx == resumeIdx {
			fmt.Fprintf(os.Stderr, "diagnostic: resume restart nextSeq=%d failedSeq=%d skippedAfter=%d oldEpoch=%d newEpoch=%d gen=%d restartBytes=%d\n",
				s, resumeFailedSeq, resumeSkippedAfter, v.epoch, resumeNewEpoch, resumeGen, resumeRestartBytes)
			resumeRecovered = true
		}
		select {
		case <-ctx.Done():
			return failf("context done mid-replay at seq %d: %v (restart replay explicitly)", s, ctx.Err())
		default:
		}
	}
	elapsed := time.Since(t0)
	// Bounded drain so async send loops flush, then stop and snapshot.
	select {
	case <-ctx.Done():
	case <-time.After(time.Duration(o.drainMs) * time.Millisecond):
	}
	st := srv.Stats()
	secs := elapsed.Seconds()
	if secs <= 0 {
		secs = 1e-9
	}
	if drill {
		if !fenceInjected {
			return failf("diagnostic rekey drill did not inject fence (seq %d never offered)", skippedSeq)
		}
		if got := st.PairDrops - before.PairDrops; got != 1 {
			return failf("diagnostic rekey drill drops=%d want exactly 1 fence drop", got)
		}
		if st.PairSent-before.PairSent != uint64(offered) {
			return failf("transport finished %d pairs from %d offers; drops=%d (drill allows exactly the one fence drop)", st.PairSent-before.PairSent, offered, st.PairDrops-before.PairDrops)
		}
	} else if resume {
		if resumeTimeouts == 0 {
			if st.PairSent-before.PairSent != uint64(offered) || st.PairDrops != before.PairDrops {
				return failf("transport finished %d pairs from %d offers; drops=%d", st.PairSent-before.PairSent, offered, st.PairDrops-before.PairDrops)
			}
		} else {
			if got := st.PairDrops - before.PairDrops; got != 1 {
				return failf("diagnostic resume drill drops=%d want exactly 1 timeout drop", got)
			}
			if st.PairSent-before.PairSent != uint64(offered) {
				return failf("transport finished %d pairs from %d offers; drops=%d (resume allows exactly the one timeout drop)", st.PairSent-before.PairSent, offered, st.PairDrops-before.PairDrops)
			}
		}
	} else if st.PairSent-before.PairSent != uint64(offered) || st.PairDrops != before.PairDrops {
		return failf("transport finished %d pairs from %d offers; drops=%d", st.PairSent-before.PairSent, offered, st.PairDrops-before.PairDrops)
	}
	out := summary{
		Tool: "fixture-replay", Mode: mode, LeftFile: filepath.Base(o.left), RightFile: filepath.Base(o.right),
		Pairs: len(seqs), FirstSeq: seqs[0], LastSeq: seqs[len(seqs)-1], CodedW: v.w, CodedH: v.h, Epoch: v.epoch,
		OfferedPerEye: offered, SentL: st.PairSent - before.PairSent, SentR: st.PairSent - before.PairSent,
		DropsL: st.DropsL - before.DropsL, DropsR: st.DropsR - before.DropsR,
		ReceivedHint: "sender streams finished; browser receipt and decode are independently measured",
		Seconds:      secs, OfferHz: float64(offered) / secs, OfferedMbps: float64(offeredBytes) * 8 / secs / 1e6,
		LatePairs: late, BenchPoseSeq: benchSeq, AtomicPair: true,
		CachedMediaSeconds: float64(seqs[len(seqs)-1]-seqs[0]+1) / pairsPerSec,
	}
	if o.diagnosticPairTimeoutMs == 45 {
		out.DiagnosticPairTimeoutMs = 45
		out.DiagnosticNote = "diagnostic-only: 45ms pair deadline with --bench; not a qualification pass; not a product default"
	}
	if drill {
		out.DiagnosticRekeyAt = int(skippedSeq)
		out.RecoverySkippedSeq = skippedSeq
		out.RecoveryRestartSeq = restartSeq
		out.RecoveryOldEpoch = v.epoch
		out.RecoveryNewEpoch = newEpoch
		out.DiagnosticNote = "diagnostic-only: bounded recovery drill (one stale-gen fence at 1800, prefix IDR + deltas remapped to fresh epoch, 30ms deadline unchanged); not a qualification pass; not a product default"
	}
	if resume {
		out.DiagnosticResumeS = o.diagnosticResumeS
		out.ResumeOldEpoch = v.epoch
		if resumeTimeouts == 0 {
			out.ResumeStatus = ResumeStatusUnexercised
			out.DiagnosticNote = "diagnostic-only: resume arm unexercised (no pair timeout observed; plain bench completion, not a recovery proof); not a qualification pass; not a product default"
		} else {
			out.ResumeStatus = ResumeStatusRecovered
			out.ResumeFailedSeq = resumeFailedSeq
			out.ResumeNextSeq = resumeNextSeq
			out.ResumeSkippedAfter = resumeSkippedAfter
			out.ResumeNewEpoch = resumeNewEpoch
			out.ResumeGeneration = resumeGen
			out.ResumeRestartBytes = resumeRestartBytes
			out.DiagnosticNote = "diagnostic-only: bounded resume (exact 60s cached replay, one real 30ms pair timeout rekeyed to fresh epoch on same generation, absolute schedule preserved, failed pair unclaimed); receiver proof must require both decoded ears per pair (orphan row at failed seq possible); not a qualification pass; not a product default"
		}
	}
	if o.offerSpinGuardMs >= 0 {
		lateP95 := float64(paceStats.P95LateNs()) / float64(time.Millisecond)
		spinTotal := float64(spinTotalNs) / float64(time.Millisecond)
		out.OfferSpinGuardMs, out.OfferLatenessP95Ms, out.OfferSpinTotalMs = &o.offerSpinGuardMs, &lateP95, &spinTotal
	}
	if o.diagnosticHandoffTrace {
		out.AppHandoffNs = appHandoffs
		out.SendPath = st.SendPath
		out.DirectImmediateOpens = st.DirectImmediate
		out.DirectFallbackOpens = st.DirectFallback
		out.SendStages = srv.SendStageTrace()
		out.DiagnosticNote = "app handoff trace valid only for complete exact 60s bench; independent host intervals, no clock join; sendStages=[seq, openNs, writeMaxNs, closeMaxNs] host monotonic ns (-1 = phase unreached), direct=both streams opened without credit wait"
	}
	// Pacer bundle proof counters: always emit the bundle label so ABBA
	// arms are distinguishable in the same binary; counts prove the native
	// wait + borrowed send path actually executed.
	if pacerOn {
		out.PacerBundle = "on"
		out.PacerSends = pacerSends
		out.PacerBorrowedPairs = st.BorrowedPairs - before.BorrowedPairs
		out.PreWriteGapMaxMs = float64(preWriteMaxNs) / float64(time.Millisecond)
		out.PreWriteGapOver20 = preWriteOver20
		out.HandoffTag = "pacer-bundle"
		if out.DiagnosticNote != "" {
			out.DiagnosticNote += " | q72-pacer bundle=on (mach_wait_until + SendPairBorrowed, baseline path, Q72_SCHED_BUNDLE off)"
		} else {
			out.DiagnosticNote = "q72-pacer bundle=on (mach_wait_until + SendPairBorrowed, baseline path, Q72_SCHED_BUNDLE off); not a qualification pass; not a product default"
		}
	} else {
		out.PacerBundle = "off"
		out.PreWriteGapMaxMs = float64(preWriteMaxNs) / float64(time.Millisecond)
		out.PreWriteGapOver20 = preWriteOver20
		out.HandoffTag = "baseline"
	}
	if gcDiagOn {
		out.GCDiagnostic = "on"
		// Bounded stderr log: each >20ms pre-write gap with nearby
		// monotonic timestamp + MemStats (NumGC, PauseTotalNs, last pause).
		for i, gs := range gcSamples {
			fmt.Fprintf(os.Stderr, "q72-gc sample %d/%d seq=%d gapMs=%.2f monoNs=%d numGC=%d pauseTotalNs=%d lastPauseNs=%d\n",
				i+1, len(gcSamples), gs.seq, gs.gapMs, gs.monoNs, gs.numGC, gs.pauseTotal, gs.lastPauseNs)
		}
		fmt.Fprintf(os.Stderr, "q72-gc diagnostic samples=%d preWriteMaxMs=%.2f preWriteOver20=%d (observer-only, handoff-trace run)\n",
			len(gcSamples), float64(preWriteMaxNs)/float64(time.Millisecond), preWriteOver20)
	}
	return json.NewEncoder(os.Stdout).Encode(out)
}
