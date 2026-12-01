// Pacer bundle: default-off diagnostic sender treatment (Track 1).
//
//	Env Q72_PACER_BUNDLE=""|"0" (default, silent) vs "1" (armed). Anything
//	else fails closed at NewServer.
//
//	When armed, fixture-replay must pace the actual 90 Hz release loop on a
//	LockOSThread thread with native Darwin mach_wait_until (absolute mach
//	ticks mapped from the Go relative deadline) plus a short bounded spin
//	tail, and must send via the explicit SendPairBorrowed API which borrows
//	immutable fixture records without the ordinary defensive copy.
//
//	Ordinary SendPair/SendPairGen always defensively copy; only the explicit
//	Borrowed entry point elides copies, and it fails closed unless the bundle
//	is armed on the exact baseline path. No mutable pool or rekey helpers are
//	exposed.
//
//	Write-ownership note (static primary source, pinned quic-go v0.66.0):
//	quic-go SendStream.Write copies the caller payload into pooled STREAM
//	frames synchronously before returning: send_stream.go getDataForWriting
//	`copy(f.Data, s.dataForWriting)`, newPooledStreamFrame `copy(f.Data,
//	data)`, and the small-write buffering path `copy(f.Data,
//	s.dataForWriting)`. webtransport-go SendStream.Write funnels into that
//	QUIC Write. Hence borrowing an immutable caller buffer for the duration
//	of the synchronous Write call is safe; no retention after return.
//
//	Constraints (fail closed): darwin+cgo only; Q72_SCHED_BUNDLE must stay
//	off; Q72_DIAGNOSTIC_SEND_PATH must stay baseline; Q72_GC_DIAGNOSTIC must
//	stay off (observer-only diagnostic, never with treatment).
package wt72b

import (
	"fmt"
	"os"
	"strings"
)

// PacerBundleEnv is the single opt-in flag for the pacer treatment.
const PacerBundleEnv = "Q72_PACER_BUNDLE"

// GCDiagnosticEnv is the observer-only GC correlator. It is resolved in
// fixture-replay but also fenced here so transport construction fails closed
// when combined with the pacer treatment.
const GCDiagnosticEnv = "Q72_GC_DIAGNOSTIC"

// PacerBundleEnabled resolves PacerBundleEnv once per construction/arm.
// "" and "0" mean disabled (silent). "1" means armed. Anything else fails.
func PacerBundleEnabled() (bool, error) {
	v := strings.TrimSpace(os.Getenv(PacerBundleEnv))
	switch v {
	case "", "0":
		return false, nil
	case "1":
		return true, nil
	default:
		return false, fmt.Errorf("wt72b: unexpected %s=%q (want \"\"|\"0\"|\"1\")", PacerBundleEnv, v)
	}
}

// GCDiagnosticEnabled resolves GCDiagnosticEnv. "" and "0" off, "1" on.
func GCDiagnosticEnabled() (bool, error) {
	v := strings.TrimSpace(os.Getenv(GCDiagnosticEnv))
	switch v {
	case "", "0":
		return false, nil
	case "1":
		return true, nil
	default:
		return false, fmt.Errorf("wt72b: unexpected %s=%q (want \"\"|\"0\"|\"1\")", GCDiagnosticEnv, v)
	}
}

// PacerArmed reports whether this Server holds the pacer bundle.
func (s *Server) PacerArmed() bool { return s.pacerArmed }

// BorrowedPairs returns the count of pairs sent via the borrowed API.
func (s *Server) BorrowedPairs() uint64 { return s.borrowedPairs.Load() }

// SendPairBorrowed admits one atomic stereo pair borrowing immutable caller
// buffers for the duration of the synchronous Write calls only. The caller
// must not mutate lrec/rrec until return; fixture replay passes verbatim
// validated records which are never mutated. Ordinary SendPair/SendPairGen
// keep their defensive copies; this explicit entry point is the only
// zero-copy path and it fails closed unless the pacer bundle is armed on the
// exact baseline path.
func (s *Server) SendPairBorrowed(gen uint64, lrec, rrec []byte) error {
	if !s.pacerArmed {
		return fmt.Errorf("wt72b: SendPairBorrowed requires %s=1 (fail-closed)", PacerBundleEnv)
	}
	if s.sendPath != SendPathBaseline {
		return fmt.Errorf("wt72b: SendPairBorrowed requires baseline send path")
	}
	return s.sendPairGenInner(gen, lrec, rrec, true)
}
