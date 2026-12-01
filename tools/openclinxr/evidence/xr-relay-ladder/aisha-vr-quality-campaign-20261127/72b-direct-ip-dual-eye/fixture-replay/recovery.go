package main

import (
	"context"
	"errors"

	wt72b "lane72b"
)

// Diagnostic resume symbols (opt-in --diagnostic-resume-deadline, seconds).
//
//   - DiagnosticResumeDeadlineSeconds = 60 is the ONLY accepted
//     --diagnostic-resume-deadline value: one bounded exact-60s cached replay
//     proving a single real 30 ms pair timeout (default PairTimeout,
//     unchanged) can rekey to a fresh codec epoch instead of killing the
//     session. Nothing about this arm qualifies transport/source/product.
//   - ResumeStatusRecovered marks one timeout observed and rekeyed.
//     ResumeStatusUnexercised marks an armed run with no timeout: it completed
//     as a plain bench replay and is NOT a recovery proof.
//   - isPairTimeout recognizes wrapped Go timeouts ONLY via
//     errors.Is(err, context.DeadlineExceeded) or the typed Timeout()
//     interface. String matching is never used.
const (
	DiagnosticResumeDeadlineSeconds = 60
	ResumeStatusRecovered           = "recovered"
	ResumeStatusUnexercised         = "unexercised"
)

// isPairTimeout reports whether err is a genuine Go timeout: wrapped
// context.DeadlineExceeded or any error in the chain whose Timeout() is true.
// Never inspects message strings.
func isPairTimeout(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return true
	}
	var te interface{ Timeout() bool }
	if errors.As(err, &te) && te.Timeout() {
		return true
	}
	return false
}

// remapRecoveryPair rebuilds one atomic L+R pair from authentic prefix bytes,
// rewriting ONLY PoseSeq, PrevEncodedSeq and Epoch. All other header fields
// (eye, flags/keyness, raster, sample, cameras) and all coded bytes
// (hvcc/AU) stay verbatim from source. Both eyes share the new seq/prev/epoch.
func remapRecoveryPair(lrec, rrec []byte, newSeq, newPrev, newEpoch uint32) (ln, rn []byte, err error) {
	lh, err := wt72b.ParseFrameHeader(lrec)
	if err != nil {
		return nil, nil, err
	}
	rh, err := wt72b.ParseFrameHeader(rrec)
	if err != nil {
		return nil, nil, err
	}
	lHvcc := append([]byte(nil), lrec[wt72b.FrameHeaderLen:wt72b.FrameHeaderLen+int(lh.HvccLen)]...)
	lAU := append([]byte(nil), lrec[wt72b.FrameHeaderLen+int(lh.HvccLen):]...)
	rHvcc := append([]byte(nil), rrec[wt72b.FrameHeaderLen:wt72b.FrameHeaderLen+int(rh.HvccLen)]...)
	rAU := append([]byte(nil), rrec[wt72b.FrameHeaderLen+int(rh.HvccLen):]...)

	lh.PoseSeq, lh.PrevEncodedSeq, lh.Epoch = newSeq, newPrev, newEpoch
	rh.PoseSeq, rh.PrevEncodedSeq, rh.Epoch = newSeq, newPrev, newEpoch

	ln, err = wt72b.MarshalFrame(&lh, lHvcc, lAU)
	if err != nil {
		return nil, nil, err
	}
	rn, err = wt72b.MarshalFrame(&rh, rHvcc, rAU)
	if err != nil {
		return nil, nil, err
	}
	return ln, rn, nil
}
