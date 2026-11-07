package xraybridge

import (
	"errors"
	"sync"
	"sync/atomic"
	"syscall"

	"github.com/xtls/xray-core/transport/internet"
)

// SocketProtector lets the host app exempt Xray's own sockets from the VPN.
//
// On Android, implement it with VpnService.protect(fd) – otherwise Xray's
// connection to the server would be routed back into its own tunnel.
// In Kotlin the method is `fun protect(fd: Long): Boolean`.
type SocketProtector interface {
	Protect(fd int) bool
}

type protectorBox struct{ p SocketProtector }

var (
	activeProtector atomic.Pointer[protectorBox]
	registerOnce    sync.Once
	registerErr     error
)

var errProtectFailed = errors.New("VpnService.protect() refused the socket")

func protectRawConn(c syscall.RawConn) error {
	box := activeProtector.Load()
	if box == nil || box.p == nil {
		return nil
	}
	var ok bool
	if err := c.Control(func(fd uintptr) {
		ok = box.p.Protect(int(fd))
	}); err != nil {
		return err
	}
	if !ok {
		return errProtectFailed
	}
	return nil
}

// installProtector swaps the active protector. Xray only lets controllers be
// registered (never removed), so they are registered once per process and
// look up the current protector each time they run.
func installProtector(p SocketProtector) error {
	if p == nil {
		activeProtector.Store(nil)
	} else {
		activeProtector.Store(&protectorBox{p: p})
	}
	registerOnce.Do(func() {
		ctl := func(network, address string, c syscall.RawConn) error {
			return protectRawConn(c)
		}
		if err := internet.RegisterDialerController(ctl); err != nil {
			registerErr = err
			return
		}
		if err := internet.RegisterListenerController(ctl); err != nil {
			registerErr = err
		}
	})
	if p == nil {
		// Without a protector the controllers are no-ops, so a registration
		// problem doesn't matter (iOS, tests).
		return nil
	}
	return registerErr
}
