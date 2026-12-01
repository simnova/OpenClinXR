//go:build !darwin || !cgo

package main

import (
	"context"
	"fmt"
	"runtime"
	"time"
)

// nativeWaitUntil is the non-Darwin stub: the pacer bundle is darwin-only.
func nativeWaitUntil(ctx context.Context, t time.Time) error {
	return fmt.Errorf("fixture-replay: Q72_PACER_BUNDLE=1 unsupported on %s (darwin-only)", runtime.GOOS)
}
