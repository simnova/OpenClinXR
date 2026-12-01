//go:build !darwin || !cgo

package wt72b

import (
	"fmt"
	"runtime"
)

// pacerBundleSupported is the non-Darwin stub: enabling the bundle off Darwin
// fails closed with no OS change.
func pacerBundleSupported() error {
	return fmt.Errorf("wt72b: %s=1 unsupported on %s (darwin-only, no change made)", PacerBundleEnv, runtime.GOOS)
}
