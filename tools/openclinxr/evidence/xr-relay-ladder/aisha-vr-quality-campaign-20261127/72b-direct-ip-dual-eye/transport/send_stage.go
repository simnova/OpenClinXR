// Isolated stage diagnostics + opt-in direct-open / pair-stream scheduling treatments.
//
// Three send-path modes, default-off and lab-only. Neither changes
// deadlines, retransmission semantics, buffer depth, or quality; the
// production pair gates (seq/epoch/raster/keyness, rekey, stale, busy,
// generation fences) and the held-stream semantics (never open duplicate,
// same context, cancel partial on error) are identical in all arms.
//
//  1. Stage trace (in-process, bounded, preallocated): EnableSendStageTrace
//     arms one bounded trace that records, per SendPair attempt, [seq, open
//     elapsed, max later-eye write elapsed, close elapsed] on the host
//     monotonic clock (nanoseconds; -1 for a phase never reached). One
//     sample per attempt, in offer order (single live pair max). No logs and
//     no allocation on the pair path once armed; when full, further pairs
//     are simply not recorded. All send-path arms record identically. For
//     pair-stream, open/write/close cover the single concatenated stream
//     (open = one Sync admit, write = L+R sequential bytes, close = one FIN)
//     under the same PairTimeout deadline, so p95s stay comparable except
//     stream count (1 vs 2).
//
//  2. Send path (process-wide opt-in): Q72_DIAGNOSTIC_SEND_PATH=baseline
//     (default and empty; concurrent OpenUniStreamSync, unchanged) or
//     direct-open (synchronous OpenUniStream attempts with per-eye fallback
//     to the same Sync open under the same context when the peer
//     stream-credit limit is hit). Writes stay parallel. A third diagnostic,
//     pair-stream (one uni stream per stereo pair, L record then R record
//     concatenated, one Close), keeps content/cutoff/in-flight identical and
//     changes packetization only.
//
// Counters DirectImmediate/DirectFallback distinguish immediate opens from
// credit-wait fallbacks. The distinction is supported by the pinned
// webtransport-go: OpenUniStream reports *StreamLimitReachedError when the
// peer limit (or a queued Sync waiter) blocks an immediate open. Any other
// open error cancels a partial stream and fails the pair exactly as before.
package wt72b

import (
	"context"
	"errors"
	"fmt"
	"os"
	"strings"
	"time"

	webtransport "github.com/quic-go/webtransport-go"
)

// SendPathEnv selects the pair stream-open scheduling treatment.
// "" (unset) and "baseline" are the unchanged concurrent-Sync path;
// "direct-open" opts into synchronous immediate opens with Sync fallback;
// "pair-stream" opts into one uni stream per stereo pair (L+R concatenated).
// Anything else fails closed at NewServer.
const SendPathEnv = "Q72_DIAGNOSTIC_SEND_PATH"

// SendPathMode is the resolved stream-open scheduling treatment.
type SendPathMode int

const (
	// SendPathBaseline is the unchanged concurrent OpenUniStreamSync path.
	SendPathBaseline SendPathMode = iota
	// SendPathDirectOpen tries synchronous OpenUniStream first, per-eye
	// Sync fallback on stream-credit wait.
	SendPathDirectOpen
	// SendPathPairStream sends both complete Q72F records concatenated on
	// one uni stream (L then R, no other payload bytes, one Close).
	SendPathPairStream
)

// String reports the mode name used in Stats and sender JSON.
func (m SendPathMode) String() string {
	switch m {
	case SendPathDirectOpen:
		return "direct-open"
	case SendPathPairStream:
		return "pair-stream"
	default:
		return "baseline"
	}
}

// resolveSendPath reads SendPathEnv once per Server construction (never on
// the pair path, so the hot loop pays no getenv/alloc).
func resolveSendPath() (SendPathMode, error) {
	v := strings.TrimSpace(os.Getenv(SendPathEnv))
	switch v {
	case "", "baseline":
		return SendPathBaseline, nil
	case "direct-open":
		return SendPathDirectOpen, nil
	case "pair-stream":
		return SendPathPairStream, nil
	default:
		return SendPathBaseline, fmt.Errorf("wt72b: unexpected %s=%q (want \"\"|\"baseline\"|\"direct-open\"|\"pair-stream\")", SendPathEnv, v)
	}
}

// SendStageSample is one bounded per-pair stage record: host-monotonic
// nanoseconds for open (both streams admitted; pair-stream: the single
// stream admitted), WriteMaxNs (slower eye's Write; pair-stream: the L+R
// sequential write span), CloseMaxNs (slower eye's Close, i.e. the phase
// envelope through FIN; pair-stream: the single Close). A phase never
// reached reads -1 (open failure: writes/close -1).
// Direct is true only when both streams opened without a credit wait
// (always false on the pair-stream path).
type SendStageSample struct {
	Seq        uint32 `json:"seq"`
	OpenNs     int64  `json:"openNs"`
	WriteMaxNs int64  `json:"writeMaxNs"`
	CloseMaxNs int64  `json:"closeMaxNs"`
	Direct     bool   `json:"direct"`
}

// EnableSendStageTrace arms the bounded per-pair stage trace with exactly
// cap preallocated records. Single-arm: a second call fails closed. The
// trace stays bounded: once full, further pairs are not recorded.
func (s *Server) EnableSendStageTrace(cap int) error {
	if cap <= 0 || cap > 65536 {
		return fmt.Errorf("wt72b: bad stage trace cap %d (want 1..65536)", cap)
	}
	s.traceMu.Lock()
	defer s.traceMu.Unlock()
	if s.trace != nil {
		return fmt.Errorf("wt72b: stage trace already armed")
	}
	s.trace = make([]SendStageSample, cap)
	s.traceNext = 0
	return nil
}

// SendStageTrace returns a copy of the recorded stage samples in offer
// order. Nil when never armed.
func (s *Server) SendStageTrace() []SendStageSample {
	s.traceMu.Lock()
	defer s.traceMu.Unlock()
	if s.traceNext <= 0 {
		return nil
	}
	return append([]SendStageSample(nil), s.trace[:s.traceNext]...)
}

// SendPath reports the resolved stream-open scheduling treatment.
func (s *Server) SendPath() string { return s.sendPath.String() }

// recordStage appends one sample when armed and not full; otherwise it is a
// no-op (mutex only, no log, no alloc).
func (s *Server) recordStage(sm SendStageSample) {
	s.traceMu.Lock()
	defer s.traceMu.Unlock()
	if s.trace == nil || s.traceNext >= len(s.trace) {
		return
	}
	s.trace[s.traceNext] = sm
	s.traceNext++
}

// isStreamCreditWait reports whether err is the pinned library's immediate-
// open credit signal (peer stream limit or a queued Sync waiter), the only
// case that falls back to a Sync wait. All other open errors are hard.
func isStreamCreditWait(err error) bool {
	var slr *webtransport.StreamLimitReachedError
	return errors.As(err, &slr)
}

// pairOpenResult is the outcome of admitting both pair streams.
type pairOpenResult struct {
	lstr, rstr *webtransport.SendStream
	lerr, rerr error
	openNs     int64 // host-monotonic ns from pair entry to both admitted
	direct     bool  // both admitted via immediate open (no Sync wait)
}

// openPairStreams admits both pair streams under ctx. Baseline runs the
// unchanged concurrent Sync opens. Direct-open tries synchronous immediate
// opens first and falls back per eye to the same Sync open under the same
// ctx on credit wait only; any other error leaves a nil stream for the
// shared partial-cancel block. Exactly one live stream per eye either way.
func (s *Server) openPairStreams(sess *webtransport.Session, ctx context.Context, t0 time.Time) pairOpenResult {
	if s.sendPath != SendPathDirectOpen {
		type openRes struct {
			str *webtransport.SendStream
			err error
		}
		lch := make(chan openRes, 1)
		rch := make(chan openRes, 1)
		go func() {
			str, err := sess.OpenUniStreamSync(ctx)
			lch <- openRes{str, err}
		}()
		go func() {
			str, err := sess.OpenUniStreamSync(ctx)
			rch <- openRes{str, err}
		}()
		lr := <-lch
		rr := <-rch
		return pairOpenResult{lstr: lr.str, lerr: lr.err, rstr: rr.str, rerr: rr.err, openNs: time.Since(t0).Nanoseconds()}
	}
	lstr, lerr := sess.OpenUniStream()
	lDirect := lerr == nil
	rstr, rerr := sess.OpenUniStream()
	rDirect := rerr == nil
	if lerr != nil && isStreamCreditWait(lerr) {
		s.directFallback.Add(1)
		lstr, lerr = sess.OpenUniStreamSync(ctx)
		lDirect = false
	} else if lerr == nil {
		s.directImmediate.Add(1)
	}
	if rerr != nil && isStreamCreditWait(rerr) {
		s.directFallback.Add(1)
		rstr, rerr = sess.OpenUniStreamSync(ctx)
		rDirect = false
	} else if rerr == nil {
		s.directImmediate.Add(1)
	}
	direct := lDirect && rDirect && lerr == nil && rerr == nil
	return pairOpenResult{lstr: lstr, lerr: lerr, rstr: rstr, rerr: rerr, openNs: time.Since(t0).Nanoseconds(), direct: direct}
}

// pairSingleResult is the outcome of admitting the single pair stream.
type pairSingleResult struct {
	str    *webtransport.SendStream
	err    error
	openNs int64 // host-monotonic ns from pair entry to admitted
}

// openPairSingleStream admits the one pair-stream uni stream under ctx. It
// uses the same OpenUniStreamSync call as the baseline path (one credit-wait
// instead of two concurrent), under the same ctx/deadline. Exactly one live
// stream either way; the caller owns partial-cancel on error.
func (s *Server) openPairSingleStream(sess *webtransport.Session, ctx context.Context, t0 time.Time) pairSingleResult {
	str, err := sess.OpenUniStreamSync(ctx)
	return pairSingleResult{str: str, err: err, openNs: time.Since(t0).Nanoseconds()}
}
