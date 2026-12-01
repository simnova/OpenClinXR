// offer_pacer.go: opt-in native-Go absolute-deadline pacer for 90 Hz offers.
//
// Experimental helper only; main.go wiring is owned by another worker.
// Guard 0 reproduces the current baseline (cancellable sleep straight to the
// absolute deadline). Candidate guard 1.0ms sleeps only until target-guard
// then busy-spins the final bounded window on time.Now (monotonic) to dodge
// OS timer rounding. No global scheduling changes, no video-byte changes,
// no PairTimeout change (strict sender stays as configured).
//
// Intended call (controller wires one experimental flag after recovery edits):
//
//	deadline := t0.Add(time.Duration(int64(s-base) * intervalNs))
//	spinNs, lateNs, err := WaitUntilOffer(ctx, deadline, guard)
//	if err != nil { /* ctx done: abort, same as current mid-replay path */ }
//	if lateNs > int64(time.Millisecond) { late++ } // same grace as today
//	// optional: stats.Add(spinNs, lateNs)
package main

import (
	"context"
	"sort"
	"time"
)

const (
	// OfferBaselineGuard reproduces current behavior: sleep to deadline, no spin.
	OfferBaselineGuard = time.Duration(0)
	// OfferCandidateSpinGuard is the single bounded-spin candidate under test.
	OfferCandidateSpinGuard = time.Millisecond
	// MaxOfferSpinGuard bounds CPU cost; larger guards are clamped.
	MaxOfferSpinGuard = time.Millisecond
)

// WaitUntilOffer waits until absolute target, then returns.
//
//   - sleep: one cancellable timer until target-guard (no per-tick work).
//   - spin: tight time.Now loop for at most guard, honoring ctx.
//
// Returns spinNs (monotonic ns spent in the spin phase; exactly 0 when
// guard==0), lateNs (time.Now().Sub(target) at return; positive = late), and
// ctx.Err() when the context fired (lateNs still reported for diagnostics).
func WaitUntilOffer(ctx context.Context, target time.Time, guard time.Duration) (spinNs, lateNs int64, err error) {
	if guard < 0 {
		guard = 0
	}
	if guard > MaxOfferSpinGuard {
		guard = MaxOfferSpinGuard
	}
	if err := ctx.Err(); err != nil {
		return 0, time.Now().Sub(target).Nanoseconds(), err
	}
	now := time.Now()
	if !now.Before(target) {
		return 0, now.Sub(target).Nanoseconds(), ctx.Err()
	}
	if guard == 0 {
		// Baseline: single sleep straight to the absolute deadline.
		t := time.NewTimer(target.Sub(now))
		defer t.Stop()
		select {
		case <-ctx.Done():
			return 0, time.Now().Sub(target).Nanoseconds(), ctx.Err()
		case <-t.C:
			return 0, time.Now().Sub(target).Nanoseconds(), nil
		}
	}
	// Candidate: sleep only to target-guard, spin the bounded tail.
	if sleepUntil := target.Add(-guard); sleepUntil.After(now) {
		t := time.NewTimer(sleepUntil.Sub(now))
		select {
		case <-ctx.Done():
			t.Stop()
			return 0, time.Now().Sub(target).Nanoseconds(), ctx.Err()
		case <-t.C:
		}
		t.Stop()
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

// PaceStats is an optional tiny summarizer for spin/late samples.
// Call Add per offered pair, then read P95SpinNs/P95LateNs for the run line.
type PaceStats struct {
	Spins []int64
	Lates []int64
}

// Add records one WaitUntilOffer result.
func (s *PaceStats) Add(spinNs, lateNs int64) {
	s.Spins = append(s.Spins, spinNs)
	s.Lates = append(s.Lates, lateNs)
}

// Len reports the number of samples.
func (s *PaceStats) Len() int { return len(s.Spins) }

func p95ns(v []int64) int64 {
	if len(v) == 0 {
		return 0
	}
	cp := append([]int64(nil), v...)
	sort.Slice(cp, func(i, j int) bool { return cp[i] < cp[j] })
	k := (len(cp)*95 + 99) / 100 // ceil(0.95*n), 1-indexed
	if k < 1 {
		k = 1
	}
	if k > len(cp) {
		k = len(cp)
	}
	return cp[k-1]
}

// P95SpinNs is the p95 busy-spin cost in ns (CPU-cost measure).
func (s *PaceStats) P95SpinNs() int64 { return p95ns(s.Spins) }

// P95LateNs is the p95 wake lateness in ns vs the absolute deadline.
func (s *PaceStats) P95LateNs() int64 { return p95ns(s.Lates) }
