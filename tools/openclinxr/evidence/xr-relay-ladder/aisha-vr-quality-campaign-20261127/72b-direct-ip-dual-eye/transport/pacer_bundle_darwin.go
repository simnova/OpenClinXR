//go:build darwin && cgo

package wt72b

// pacerBundleSupported verifies the pacer treatment platform: darwin+cgo only.
func pacerBundleSupported() error { return nil }
