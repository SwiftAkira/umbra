//go:build linux || darwin

package adaptive

import (
	"net"
	"testing"
	"time"
)

func TestLiveSocketMeasurement(t *testing.T) {
	l, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	conn, err := net.Dial("tcp4", l.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	peer, err := l.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer peer.Close()
	raw, err := conn.(*net.TCPConn).SyscallConn()
	if err != nil {
		t.Fatal(err)
	}
	m := monitor{rtt: &testCounter{}, sent: &testCounter{}, retrans: &testCounter{}}
	m.add(raw)
	now := time.Now()
	m.tick(now)
	if m.sent.Value() == 0 {
		t.Fatal("no outgoing traffic")
	}
	sent := m.sent.Value()
	m.tick(now.Add(25 * time.Second))
	if m.sent.Value() != sent || m.rtt.Value() != 0 {
		t.Fatal("stale reading")
	}
	conn.Close()
	m.tick(now.Add(26 * time.Second))
	if len(m.sockets) != 0 {
		t.Fatal("closed socket retained")
	}
}
