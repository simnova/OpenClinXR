//go:build !darwin

package wt72b

import (
	"fmt"
	"net"
	"os"
	"runtime"
)

// applyDiagnosticSocketService is the non-Darwin stub for the lab-only
// Q72_DIAGNOSTIC_INTERACTIVE_VIDEO=1 diagnostic. The actual OS service class
// socket option lives on the Mac QUIC path only; an explicit opt-in anywhere
// else fails closed with no socket change. Unset/"0" stays silent.
func applyDiagnosticSocketService(conn *net.UDPConn) (string, error) {
	_ = conn
	v := os.Getenv("Q72_DIAGNOSTIC_INTERACTIVE_VIDEO")
	switch v {
	case "", "0":
		return "", nil
	case "1":
		return "", fmt.Errorf("wt72b: Q72_DIAGNOSTIC_INTERACTIVE_VIDEO=1 unsupported on %s (darwin-only lab diagnostic, no network change made)", runtime.GOOS)
	default:
		return "", fmt.Errorf("wt72b: unexpected Q72_DIAGNOSTIC_INTERACTIVE_VIDEO=%q (want \"\"|\"0\"|\"1\")", v)
	}
}
