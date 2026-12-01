//go:build darwin && cgo

package main

import (
	"context"
	"fmt"
	"time"
)

/*
#include <mach/mach.h>
#include <mach/mach_time.h>
#include <stdint.h>

// q72_mach_now returns mach_absolute_time ticks.
static uint64_t q72_mach_now(void) { return mach_absolute_time(); }

// q72_mach_wait blocks until absolute tick deadline. Returns kern_return_t.
static int q72_mach_wait(uint64_t deadline) { return (int)mach_wait_until(deadline); }

// q72_timebase fills numer/denom (nanos = ticks * numer / denom).
static int q72_timebase(uint32_t* numer, uint32_t* denom) {
	mach_timebase_info_data_t info;
	kern_return_t kr = mach_timebase_info(&info);
	if (kr != KERN_SUCCESS) return (int)kr;
	*numer = info.numer;
	*denom = info.denom;
	return 0;
}
*/
import "C"

// nativeWaitUntil blocks until absolute wall time t using mach_wait_until.
// The Go relative duration (t - now) is mapped to absolute mach ticks:
// deadlineTicks = mach_absolute_time() + nanos*denom/numer. Short waits that
// already fall inside the spin tail return immediately (caller spins).
func nativeWaitUntil(ctx context.Context, t time.Time) error {
	delay := time.Until(t)
	if delay <= 0 {
		return nil
	}
	var numer, denom C.uint32_t
	if rc := C.q72_timebase(&numer, &denom); rc != 0 {
		return fmt.Errorf("fixture-replay: mach_timebase_info failed (%d)", int(rc))
	}
	if numer == 0 || denom == 0 {
		return fmt.Errorf("fixture-replay: bad mach timebase")
	}
	nowTicks := uint64(C.q72_mach_now())
	// ticks = nanos * denom / numer (careful: nanos up to ~11ms fits in u64).
	delayNs := uint64(delay.Nanoseconds())
	if delayNs > uint64(5*time.Second.Nanoseconds()) {
		// Sanity bound: pacer waits are ~11ms; anything seconds-scale is a
		// schedule bug, fail closed rather than parking the thread.
		return fmt.Errorf("fixture-replay: pacer delay %v exceeds 5s bound", delay)
	}
	addTicks := delayNs * uint64(denom) / uint64(numer)
	deadline := nowTicks + addTicks
	if err := ctx.Err(); err != nil {
		return err
	}
	if rc := C.q72_mach_wait(C.uint64_t(deadline)); rc != 0 {
		return fmt.Errorf("fixture-replay: mach_wait_until failed (%d)", int(rc))
	}
	return nil
}
