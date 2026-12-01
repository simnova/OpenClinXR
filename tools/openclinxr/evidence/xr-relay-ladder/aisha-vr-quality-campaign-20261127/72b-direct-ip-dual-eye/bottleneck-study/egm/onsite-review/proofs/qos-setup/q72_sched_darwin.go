//go:build darwin && cgo

package quic

import (
	"fmt"
	"os"
	"runtime"
)

/*
#include <pthread.h>
#include <sys/qos.h>
#include <stdint.h>

static void q72_thread_ids(uint64_t* pthread_out, uint64_t* tid_out) {
	pthread_t self = pthread_self();
	if (pthread_out) *pthread_out = (uint64_t)self;
	uint64_t tid = 0;
	pthread_threadid_np(self, &tid);
	if (tid_out) *tid_out = tid;
}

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

// q72ArmThread locks the current goroutine to its OS thread, requests
// USER_INTERACTIVE, verifies requested+effective, and emits one stderr marker
// (role + actual Mach TID + requested/effective QoS). Never calls
// thread_policy_set priority 47 nor claims P-core affinity. Returns a restore
// func that restores prior QoS before UnlockOSThread; on restore failure the
// thread is retired (kept locked) and an error is returned.
func q72ArmThread(role string) (func(), error) {
	runtime.LockOSThread()
	var prevQos C.int
	var prevPri C.int
	if rc := C.q72_set_interactive(&prevQos, &prevPri); rc != 0 {
		runtime.UnlockOSThread()
		return nil, fmt.Errorf("quic: pthread USER_INTERACTIVE arm failed for role=%s (errno=%d, fail-closed)", role, int(rc))
	}
	var req, reqPri, eff C.int
	var pthreadH, tid C.uint64_t
	C.q72_thread_ids(&pthreadH, &tid)
	if rc := C.q72_get_qos(&req, &reqPri, &eff); rc != 0 {
		if rrc := C.q72_restore_qos(prevQos, prevPri); rrc != 0 {
			fmt.Fprintf(os.Stderr, "q72-sched role=%s tid=%d restore FAILED (errno=%d); retiring thread (kept locked)\n", role, uint64(tid), int(rrc))
			return nil, fmt.Errorf("quic: pthread QoS verify failed for role=%s (errno=%d); restore failed (errno=%d); thread retired (kept locked)", role, int(rc), int(rrc))
		}
		runtime.UnlockOSThread()
		return nil, fmt.Errorf("quic: pthread QoS verify failed for role=%s (errno=%d)", role, int(rc))
	}
	if uint64(tid) == 0 {
		if rrc := C.q72_restore_qos(prevQos, prevPri); rrc != 0 {
			fmt.Fprintf(os.Stderr, "q72-sched role=%s tid=%d restore FAILED (errno=%d); retiring thread (kept locked)\n", role, uint64(tid), int(rrc))
			return nil, fmt.Errorf("quic: pthread QoS verify failed for role=%s (zero TID, no proof); restore failed (errno=%d); thread retired (kept locked)", role, int(rrc))
		}
		runtime.UnlockOSThread()
		return nil, fmt.Errorf("quic: pthread QoS verify failed for role=%s (zero TID, no proof)", role)
	}
	if int(req) != 0x21 || int(eff) != 0x21 {
		if rrc := C.q72_restore_qos(prevQos, prevPri); rrc != 0 {
			fmt.Fprintf(os.Stderr, "q72-sched role=%s tid=%d restore FAILED (errno=%d); retiring thread (kept locked)\n", role, uint64(tid), int(rrc))
			return nil, fmt.Errorf("quic: pthread QoS unverified for role=%s requested=%s effective=%s (want USER_INTERACTIVE); restore failed (errno=%d); thread retired (kept locked)", role, q72SchedQoSName(int(req)), q72SchedQoSName(int(eff)), int(rrc))
		}
		runtime.UnlockOSThread()
		return nil, fmt.Errorf("quic: pthread QoS unverified for role=%s requested=%s effective=%s (want USER_INTERACTIVE)", role, q72SchedQoSName(int(req)), q72SchedQoSName(int(eff)))
	}
	fmt.Fprintf(os.Stderr, "q72-sched role=%s tid=%d requested=%s effective=%s\n",
		role, uint64(tid), q72SchedQoSName(int(req)), q72SchedQoSName(int(eff)))
	restored := false
	return func() {
		if restored {
			return
		}
		restored = true
		if rc := C.q72_restore_qos(prevQos, prevPri); rc != 0 {
			fmt.Fprintf(os.Stderr, "q72-sched role=%s tid=%d restore FAILED (errno=%d); retiring thread (kept locked)\n", role, uint64(tid), int(rc))
			return
		}
		runtime.UnlockOSThread()
	}, nil
}
