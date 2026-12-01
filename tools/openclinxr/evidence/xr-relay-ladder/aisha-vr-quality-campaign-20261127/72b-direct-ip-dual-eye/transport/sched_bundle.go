// SchedBundleEnv selects the default-off Darwin sender scheduling treatment.
//
//	"" or "0" (default, unset): disabled, silent. No NSProcessInfo activity,
//	no LockOSThread, no pthread QoS change, no markers. Zero per-packet cost:
//	the flag is resolved once at Server construction and once per Run/pacer
//	arm, never on the pair hot path.
//
//	"1": opt-in bench treatment. On darwin+cgo it arms, for the actual 90 Hz
//	release loop (fixture-replay pacer) and the actual pinned quic-go
//	sendQueue.Run worker (including recreated workers):
//	  - one retained NSProcessInfo activity (UserInitiated|LatencyCritical)
//	    held for the Server lifetime (begin in Start, end in Stop),
//	  - LockOSThread plus verified pthread USER_INTERACTIVE QoS on the
//	    calling thread, with requested/effective verification,
//	  - fail-closed arm: unsupported platform, rejected QoS, or unverified
//	    effective QoS fails the arm explicitly (NewServer/Start/Run/pacer
//	    return an error, no silent fallback).
//	Any other value fails closed at NewServer/arm time.
//
// The treatment never changes deadlines, retransmission, buffer depth,
// quality, fixture identity, the baseline two-stream path, the 30 ms cutoff,
// or app-handoff metrics. No queue/runtime observers. Disabled path is
// silent. Warnings and placement markers go to stderr only. Markers carry
// only role + actual Mach TID + requested/effective QoS; this bundle never
// calls thread_policy_set priority 47 nor claims P-core affinity.
package wt72b

import (
	"fmt"
	"os"
	"strings"
)

// SchedBundleEnv is the single opt-in flag for the scheduling bundle.
// Default off. One binary serves off/on via this env only.
const SchedBundleEnv = "Q72_SCHED_BUNDLE"

// SchedBundleEnabled resolves SchedBundleEnv once per construction/arm.
// "" and "0" mean disabled (silent). "1" means armed. Anything else fails
// closed.
func SchedBundleEnabled() (bool, error) {
	v := strings.TrimSpace(os.Getenv(SchedBundleEnv))
	switch v {
	case "", "0":
		return false, nil
	case "1":
		return true, nil
	default:
		return false, fmt.Errorf("wt72b: unexpected %s=%q (want \"\"|\"0\"|\"1\")", SchedBundleEnv, v)
	}
}

// SchedArmed reports whether this Server holds the scheduling bundle.
// Resolved once at NewServer; never on the pair path.
func (s *Server) SchedArmed() bool { return s.schedArmed }

// qosClassName maps Darwin qos_class_t values to short marker names.
// Values from <sys/qos.h>: 0x21 INTERACTIVE, 0x19 INITIATED, 0x15 DEFAULT,
// 0x11 UTILITY, 0x09 BACKGROUND, 0x00 UNSPECIFIED. Unknown values render hex.
func qosClassName(q int) string {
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

// emitSchedMarker logs one placement-check marker to stderr only.
// role is "pacer" or "send-queue". tid is the actual Mach TID from
// pthread_threadid_np. requested/effective are qos_class_t values.
func emitSchedMarker(role string, tid uint64, requested, effective int) {
	fmt.Fprintf(os.Stderr, "q72-sched role=%s tid=%d requested=%s effective=%s\n",
		role, tid, qosClassName(requested), qosClassName(effective))
}

// emitSchedWarning surfaces non-fatal scheduling warnings to stderr.
func emitSchedWarning(format string, a ...any) {
	fmt.Fprintf(os.Stderr, "q72-sched warning: "+format+"\n", a...)
}
