// q72_sched_bundle.go — shared env gate for the default-off Darwin sender
// scheduling treatment inside pinned quic-go@v0.66.0 (copied to a job-private
// scratch by the bench builder; the module cache is never patched).
//
// Q72_SCHED_BUNDLE=""|"0" (default): disabled, silent. q72SchedArmSendQueue
// returns (nil, nil) with no OS change and no per-packet cost (checked once
// per Run, never per queue entry).
//
// Q72_SCHED_BUNDLE="1": opt-in. The caller (sendQueue.Run, including
// recreated workers) elevates its own thread via q72ArmThread (darwin+cgo:
// LockOSThread + verified USER_INTERACTIVE + stderr marker; other platforms:
// fail-closed).
//
// Anything else fails closed.
package quic

import (
	"fmt"
	"os"
	"strings"
)

const q72SchedBundleEnv = "Q72_SCHED_BUNDLE"

func q72SchedBundleEnabled() (bool, error) {
	v := strings.TrimSpace(os.Getenv(q72SchedBundleEnv))
	switch v {
	case "", "0":
		return false, nil
	case "1":
		return true, nil
	default:
		return false, fmt.Errorf("quic: unexpected %s=%q (want \"\"|\"0\"|\"1\")", q72SchedBundleEnv, v)
	}
}

func q72SchedQoSName(q int) string {
	switch q {
	case 0x21:
		return "USER_INTERACTIVE"
	case 0x19:
		return "USER_INITIATED"
	case 0x15:
		return "DEFAULT"
	case 0x11:
		return "UTILITY"
	case 0x09:
		return "BACKGROUND"
	case 0x00:
		return "UNSPECIFIED"
	default:
		return fmt.Sprintf("UNKNOWN(0x%x)", q)
	}
}

// q72SchedArmSendQueue checks the bundle flag once per Run (never per packet).
// Disabled: (nil, nil), silent. Enabled: delegates to the platform arm.
// Invalid: fail-closed error (Run fails, no silent fallback).
func q72SchedArmSendQueue() (func(), error) {
	enabled, err := q72SchedBundleEnabled()
	if err != nil {
		return nil, err
	}
	if !enabled {
		return nil, nil
	}
	return q72ArmThread("send-queue")
}
