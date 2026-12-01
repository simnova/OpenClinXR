//go:build darwin && cgo

package wt72b

import (
	"fmt"
	"os"
	"runtime"
)

/*
#cgo darwin CFLAGS: -x objective-c
#cgo darwin LDFLAGS: -framework Foundation
#import <Foundation/Foundation.h>
#import <pthread.h>
#import <sys/qos.h>
#import <stdint.h>

// Retained NSProcessInfo activity token. begin returns 0 on failure.
static uintptr_t q72_begin_activity(void) {
	uintptr_t token = 0;
	@autoreleasepool {
		NSActivityOptions opts = NSActivityUserInitiated | NSActivityLatencyCritical;
		NSString* reason = @"72b sender scheduling bundle (bench-only)";
		id act = [[NSProcessInfo processInfo] beginActivityWithOptions:opts reason:reason];
		if (act != nil) {
			[act retain];
			token = (uintptr_t)act;
		}
	}
	return token;
}

static void q72_end_activity(uintptr_t token) {
	if (token == 0) return;
	@autoreleasepool {
		id act = (id)token;
		[[NSProcessInfo processInfo] endActivity:act];
		[act release];
	}
}

// q72_thread_ids fills pthread handle + Mach TID (pthread_threadid_np).
static void q72_thread_ids(uint64_t* pthread_out, uint64_t* tid_out) {
	pthread_t self = pthread_self();
	if (pthread_out) *pthread_out = (uint64_t)self;
	uint64_t tid = 0;
	pthread_threadid_np(self, &tid);
	if (tid_out) *tid_out = tid;
}

// q72_set_interactive records prior QoS, requests USER_INTERACTIVE (relpri 0),
// and verifies requested==USER_INTERACTIVE. Returns 0 on verified success,
// else errno (or -1 for verify mismatch with prior filled).
static int q72_set_interactive(int* prev_qos, int* prev_pri) {
	qos_class_t prev = QOS_CLASS_UNSPECIFIED;
	int relpri = 0;
	int gerr = pthread_get_qos_class_np(pthread_self(), &prev, &relpri);
	if (gerr != 0) return gerr;
	if (prev_qos) *prev_qos = (int)prev;
	if (prev_pri) *prev_pri = relpri;
	int serr = pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE, 0);
	if (serr != 0) return serr;
	qos_class_t cur = QOS_CLASS_UNSPECIFIED;
	int curpri = 0;
	int verr = pthread_get_qos_class_np(pthread_self(), &cur, &curpri);
	if (verr != 0) return verr;
	if (cur != QOS_CLASS_USER_INTERACTIVE) return -1;
	qos_class_t eff = qos_class_self();
	if (eff != QOS_CLASS_USER_INTERACTIVE) return -1;
	return 0;
}

static int q72_get_qos(int* requested, int* req_pri, int* effective) {
	qos_class_t req = QOS_CLASS_UNSPECIFIED;
	int rp = 0;
	int e = pthread_get_qos_class_np(pthread_self(), &req, &rp);
	if (e != 0) return e;
	if (requested) *requested = (int)req;
	if (req_pri) *req_pri = rp;
	if (effective) *effective = (int)qos_class_self();
	return 0;
}

static int q72_restore_qos(int prev_qos, int prev_pri) {
	int serr = pthread_set_qos_class_self_np((qos_class_t)prev_qos, prev_pri);
	if (serr != 0) return serr;
	qos_class_t cur = QOS_CLASS_UNSPECIFIED;
	int curpri = 0;
	int verr = pthread_get_qos_class_np(pthread_self(), &cur, &curpri);
	if (verr != 0) return verr;
	if ((int)cur != prev_qos) return -1;
	return 0;
}
*/
import "C"

// beginSchedActivity starts one retained NSProcessInfo UserInitiated|
// LatencyCritical activity. Returns an opaque token; endSchedActivity ends it.
// Fails closed (error, no token) when unsupported or rejected.
func beginSchedActivity() (uintptr, error) {
	tok := C.q72_begin_activity()
	if tok == 0 {
		return 0, fmt.Errorf("wt72b: NSProcessInfo beginActivity UserInitiated|LatencyCritical rejected/unsupported (fail-closed)")
	}
	return uintptr(tok), nil
}

func endSchedActivity(token uintptr) {
	if token == 0 {
		return
	}
	C.q72_end_activity(C.uintptr_t(token))
}

// armSchedThread locks the current goroutine to its OS thread, elevates it to
// USER_INTERACTIVE, verifies requested+effective, and emits one stderr marker
// (role + actual Mach TID + requested/effective QoS). Returns a restore func
// that restores prior QoS before UnlockOSThread; on restore failure the
// thread is retired (kept locked, never unlocked) and an error is returned.
// Disabled path is handled by the caller (no call when bundle off), so this
// function always arms and is never on the per-packet path.
func armSchedThread(role string) (func() error, error) {
	runtime.LockOSThread()
	var prevQos C.int
	var prevPri C.int
	if rc := C.q72_set_interactive(&prevQos, &prevPri); rc != 0 {
		runtime.UnlockOSThread()
		return nil, fmt.Errorf("wt72b: pthread USER_INTERACTIVE arm failed for role=%s (errno=%d, fail-closed)", role, int(rc))
	}
	var req, reqPri, eff C.int
	var pthreadH, tid C.uint64_t
	C.q72_thread_ids(&pthreadH, &tid)
	if rc := C.q72_get_qos(&req, &reqPri, &eff); rc != 0 {
		if rrc := C.q72_restore_qos(prevQos, prevPri); rrc != 0 {
			fmt.Fprintf(os.Stderr, "q72-sched role=%s tid=%d restore FAILED (errno=%d); retiring thread (kept locked)\n", role, uint64(tid), int(rrc))
			return nil, fmt.Errorf("wt72b: pthread QoS verify failed for role=%s (errno=%d); restore failed (errno=%d); thread retired (kept locked)", role, int(rc), int(rrc))
		}
		runtime.UnlockOSThread()
		return nil, fmt.Errorf("wt72b: pthread QoS verify failed for role=%s (errno=%d)", role, int(rc))
	}
	if uint64(tid) == 0 {
		if rrc := C.q72_restore_qos(prevQos, prevPri); rrc != 0 {
			fmt.Fprintf(os.Stderr, "q72-sched role=%s tid=%d restore FAILED (errno=%d); retiring thread (kept locked)\n", role, uint64(tid), int(rrc))
			return nil, fmt.Errorf("wt72b: pthread QoS verify failed for role=%s (zero TID, no proof); restore failed (errno=%d); thread retired (kept locked)", role, int(rrc))
		}
		runtime.UnlockOSThread()
		return nil, fmt.Errorf("wt72b: pthread QoS verify failed for role=%s (zero TID, no proof)", role)
	}
	if int(req) != 0x21 || int(eff) != 0x21 {
		if rrc := C.q72_restore_qos(prevQos, prevPri); rrc != 0 {
			fmt.Fprintf(os.Stderr, "q72-sched role=%s tid=%d restore FAILED (errno=%d); retiring thread (kept locked)\n", role, uint64(tid), int(rrc))
			return nil, fmt.Errorf("wt72b: pthread QoS unverified for role=%s requested=%s effective=%s (want USER_INTERACTIVE); restore failed (errno=%d); thread retired (kept locked)", role, qosClassName(int(req)), qosClassName(int(eff)), int(rrc))
		}
		runtime.UnlockOSThread()
		return nil, fmt.Errorf("wt72b: pthread QoS unverified for role=%s requested=%s effective=%s (want USER_INTERACTIVE)", role, qosClassName(int(req)), qosClassName(int(eff)))
	}
	emitSchedMarker(role, uint64(tid), int(req), int(eff))
	restored := false
	return func() error {
		if restored {
			return nil
		}
		restored = true
		if rc := C.q72_restore_qos(prevQos, prevPri); rc != 0 {
			// Retire the thread: keep it locked so the elevated QoS is
			// never reused under a false identity. Surface to stderr.
			fmt.Fprintf(os.Stderr, "q72-sched role=%s tid=%d restore FAILED (errno=%d); retiring thread (kept locked)\n", role, uint64(tid), int(rc))
			return fmt.Errorf("wt72b: QoS restore failed for role=%s (errno=%d); thread retired (kept locked)", role, int(rc))
		}
		runtime.UnlockOSThread()
		return nil
	}, nil
}

// ArmPacerThread elevates the calling (pacer) thread for the timed window.
// Exported for fixture-replay. Fails closed when the bundle is armed but the
// platform rejects the request.
func ArmPacerThread(role string) (func() error, error) {
	return armSchedThread(role)
}
