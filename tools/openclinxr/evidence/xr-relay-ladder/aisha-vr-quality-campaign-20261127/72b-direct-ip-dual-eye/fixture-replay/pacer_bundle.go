// Pacer bundle wiring for fixture-replay (Track 1, default-off).
//
// Q72_PACER_BUNDLE=1 arms, on the exact bench baseline send path only: the
// 90 Hz release loop runs LockOSThread-pinned and waits with native Darwin
// mach_wait_until (absolute mach ticks mapped from the Go relative
// deadline) plus a short bounded spin tail, preserving ctx/cutoff. Sends use
// SendPairBorrowed (immutable fixture records, no per-pair heap copies).
// Baseline (unset/0) keeps the exact time.After path and SendPair copies.
//
// Fail closed: non-Darwin, Q72_SCHED_BUNDLE on, non-baseline send path,
// diagnostic drills/spin guard, or Q72_GC_DIAGNOSTIC on all refuse.
// Q72_GC_DIAGNOSTIC=1 is a separate observer-only diagnostic: it requires
// --diagnostic-handoff-trace (bounded exact-60s bench proof arrays), forbids
// the pacer treatment, and logs bounded >20ms pre-write samples to stderr.
package main

import (
	"context"
	"fmt"
	"os"
	"runtime"
	"time"

	wt72b "lane72b"
)

// pacerSpinTail is the bounded busy-spin after the native wait.
const pacerSpinTail = 300 * time.Microsecond

// gcSample is one bounded >20ms pre-write gap with nearby GC state.
type gcSample struct {
	seq         uint32
	gapMs       float64
	monoNs      int64 // ns since t0 at SendPair entry
	numGC       uint32
	pauseTotal  uint64
	lastPauseNs uint64
}

// resolvePacer validates the pacer bundle request against the bench flags and
// the transport state. Returns (on, gcOn).
func resolvePacer(srv *wt72b.Server, handoffTrace bool, offerSpinGuardMs int, pairTimeoutMs, rekeyAt, resumeS int) (bool, bool, error) {
	pacerOn, err := wt72b.PacerBundleEnabled()
	if err != nil {
		return false, false, err
	}
	gcOn, err := wt72b.GCDiagnosticEnabled()
	if err != nil {
		return false, false, err
	}
	if pacerOn {
		if runtime.GOOS != "darwin" {
			return false, false, failf("Q72_PACER_BUNDLE=1 unsupported on %s (darwin-only)", runtime.GOOS)
		}
		if srv.SchedArmed() {
			return false, false, failf("Q72_PACER_BUNDLE=1 requires Q72_SCHED_BUNDLE off")
		}
		if srv.SendPath() != "baseline" {
			return false, false, failf("Q72_PACER_BUNDLE=1 requires baseline send path, got %q", srv.SendPath())
		}
		if srv.PacerArmed() == false {
			return false, false, failf("Q72_PACER_BUNDLE=1 not armed in transport (fail-closed)")
		}
		if gcOn {
			return false, false, failf("Q72_PACER_BUNDLE=1 forbids Q72_GC_DIAGNOSTIC=1 (observer-only, never with treatment)")
		}
		if handoffTrace == false {
			// Allowed: counters still prove execution, but warn that the
			// handoff arrays are the underlying proof.
			fmt.Fprintf(os.Stderr, "q72-pacer bundle=on without --diagnostic-handoff-trace (counters only, no stage proof)\n")
		}
		if offerSpinGuardMs != -1 || pairTimeoutMs != 0 || rekeyAt != 0 || resumeS != 0 {
			return false, false, failf("Q72_PACER_BUNDLE=1 forbids spin guard / pair-timeout / rekey / resume drills (baseline bench only)")
		}
	}
	if gcOn {
		if pacerOn {
			return false, false, failf("Q72_GC_DIAGNOSTIC=1 forbids Q72_PACER_BUNDLE=1 (observer-only, never with treatment)")
		}
		if !handoffTrace {
			return false, false, failf("Q72_GC_DIAGNOSTIC=1 requires --diagnostic-handoff-trace (observer-only one short diagnostic)")
		}
		if srv.SchedArmed() {
			return false, false, failf("Q72_GC_DIAGNOSTIC=1 requires Q72_SCHED_BUNDLE off (observer-only)")
		}
		if offerSpinGuardMs != -1 || pairTimeoutMs != 0 || rekeyAt != 0 || resumeS != 0 {
			return false, false, failf("Q72_GC_DIAGNOSTIC=1 forbids spin guard / pair-timeout / rekey / resume drills")
		}
	}
	return pacerOn, gcOn, nil
}

// WaitUntilPacer waits until absolute target on the pinned pacer thread:
// native mach_wait_until until target-spinTail, then a short bounded spin on
// time.Now, honoring ctx. Returns spinNs (bounded tail only) and lateNs.
func WaitUntilPacer(ctx context.Context, target time.Time) (spinNs, lateNs int64, err error) {
	if err := ctx.Err(); err != nil {
		return 0, time.Now().Sub(target).Nanoseconds(), err
	}
	now := time.Now()
	if !now.Before(target) {
		return 0, now.Sub(target).Nanoseconds(), ctx.Err()
	}
	// Sleep via native wait until the spin tail, then spin.
	sleepUntil := target.Add(-pacerSpinTail)
	if sleepUntil.After(now) {
		if nerr := nativeWaitUntil(ctx, sleepUntil); nerr != nil {
			return 0, time.Now().Sub(target).Nanoseconds(), nerr
		}
		if err := ctx.Err(); err != nil {
			return 0, time.Now().Sub(target).Nanoseconds(), err
		}
	}
	spinStart := time.Now()
	for {
		if err := ctx.Err(); err != nil {
			return time.Since(spinStart).Nanoseconds(), time.Now().Sub(target).Nanoseconds(), err
		}
		if !time.Now().Before(target) {
			break
		}
	}
	return time.Since(spinStart).Nanoseconds(), time.Now().Sub(target).Nanoseconds(), nil
}
