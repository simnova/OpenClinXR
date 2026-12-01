//go:build !darwin || !cgo

package quic

import (
	"fmt"
	"runtime"
)

// q72ArmThread is the non-Darwin stub. It is only called when the bundle is
// armed, so it always fails closed with no OS change.
func q72ArmThread(role string) (func(), error) {
	return nil, fmt.Errorf("quic: Q72_SCHED_BUNDLE=1 unsupported on %s (darwin-only, no change made)", runtime.GOOS)
}
