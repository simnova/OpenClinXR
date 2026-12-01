//go:build !darwin || !cgo

package wt72b

import (
	"fmt"
	"runtime"
)

// beginSchedActivity is the non-Darwin stub: enabling the bundle off Darwin
// fails closed with no OS change.
func beginSchedActivity() (uintptr, error) {
	return 0, fmt.Errorf("wt72b: Q72_SCHED_BUNDLE=1 unsupported on %s (darwin-only, no change made)", runtime.GOOS)
}

func endSchedActivity(token uintptr) {}

// armSchedThread is the non-Darwin stub. It is only called when the bundle
// is armed, so it always fails closed.
func armSchedThread(role string) (func() error, error) {
	return nil, fmt.Errorf("wt72b: Q72_SCHED_BUNDLE=1 unsupported on %s (darwin-only, no change made)", runtime.GOOS)
}

// ArmPacerThread is the non-Darwin stub (fail-closed when armed).
func ArmPacerThread(role string) (func() error, error) {
	return armSchedThread(role)
}
