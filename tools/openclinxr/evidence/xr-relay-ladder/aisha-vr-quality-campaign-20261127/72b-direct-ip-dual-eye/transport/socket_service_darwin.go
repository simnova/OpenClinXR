//go:build darwin

package wt72b

import (
	"fmt"
	"net"
	"os"

	"golang.org/x/sys/unix"
)

// netServiceTypeInteractiveVideo is NET_SERVICE_TYPE_VI (Interactive Video).
// Verified in /Library/Developer/CommandLineTools/SDKs/MacOSX.sdk/usr/include/sys/socket.h:
// SO_NET_SERVICE_TYPE 0x1116, NET_SERVICE_TYPE_VI 3.
const netServiceTypeInteractiveVideo = 3

// applyDiagnosticSocketService implements the lab-only opt-in
// Q72_DIAGNOSTIC_INTERACTIVE_VIDEO=1 diagnostic: it marks the already-bound
// Mac QUIC UDP socket with SO_NET_SERVICE_TYPE=NET_SERVICE_TYPE_VI via
// SyscallConn + unix.SetsockoptInt/GetsockoptInt (SOL_SOCKET level) and
// verifies the readback before quic-go serves on it.
//
// Contract:
//   - "" or "0" (unset/explicit off): disabled, silent, no socket change.
//   - "1": apply on this socket only, verify readback == 3.
//   - anything else: fail closed (no socket change).
//
// No default change, no global network/DNS mutation, sites scope preserved.
func applyDiagnosticSocketService(conn *net.UDPConn) (string, error) {
	v := os.Getenv("Q72_DIAGNOSTIC_INTERACTIVE_VIDEO")
	switch v {
	case "", "0":
		return "", nil
	case "1":
	default:
		return "", fmt.Errorf("wt72b: unexpected Q72_DIAGNOSTIC_INTERACTIVE_VIDEO=%q (want \"\"|\"0\"|\"1\")", v)
	}
	sc, err := conn.SyscallConn()
	if err != nil {
		return "", fmt.Errorf("wt72b: interactive-video diagnostic SyscallConn: %w", err)
	}
	var setErr, getErr error
	var ctlErr error
	got := -1
	ctlErr = sc.Control(func(fd uintptr) {
		setErr = unix.SetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_NET_SERVICE_TYPE, netServiceTypeInteractiveVideo)
		if setErr != nil {
			return
		}
		got, getErr = unix.GetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_NET_SERVICE_TYPE)
	})
	if ctlErr != nil {
		return "", fmt.Errorf("wt72b: interactive-video diagnostic control: %w", ctlErr)
	}
	if setErr != nil {
		return "", fmt.Errorf("wt72b: SO_NET_SERVICE_TYPE VI setsockopt: %w", setErr)
	}
	if getErr != nil {
		return "", fmt.Errorf("wt72b: SO_NET_SERVICE_TYPE VI getsockopt: %w", getErr)
	}
	if got != netServiceTypeInteractiveVideo {
		return "", fmt.Errorf("wt72b: SO_NET_SERVICE_TYPE readback %d != VI(%d)", got, netServiceTypeInteractiveVideo)
	}
	return fmt.Sprintf("diagnostic SO_NET_SERVICE_TYPE=VI(3) verified on %s (Q72_DIAGNOSTIC_INTERACTIVE_VIDEO=1, lab-only Mac->Quest 5GHz)", conn.LocalAddr().String()), nil
}
