package adaptive

import (
	"context"
	"encoding/json"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/xtls/xray-core/app/stats"
	"github.com/xtls/xray-core/core"
	"github.com/xtls/xray-core/transport/internet"
)

// The app runs one embedded core at a time. Observe only existing outer TCP
// sockets to numeric proxy endpoints. No extra dials, DNS lookups or payloads.
// Retain RawConn, never a descriptor number (which can be reused after close).
type monitors map[netip.AddrPort]*monitor

var active atomic.Pointer[monitors]

func init() {
	_ = internet.RegisterDialerController(func(network, address string, c syscall.RawConn) error {
		m := active.Load()
		if m != nil && strings.HasPrefix(network, "tcp") {
			if a, err := netip.ParseAddrPort(address); err == nil {
				if p := (*m)[a]; p != nil {
					p.add(c)
				}
			}
		}
		return nil
	})
}

type sample struct {
	rtt           time.Duration
	sent, retrans uint64
}
type socket struct {
	raw  syscall.RawConn
	prev sample
	last time.Time
}
type monitor struct {
	mu                 sync.Mutex
	sockets            []socket
	rtt, sent, retrans stats.Counter
	pace               *pacer
}

func (m *monitor) add(c syscall.RawConn) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.sockets) >= 32 {
		m.sockets = m.sockets[1:]
	}
	m.sockets = append(m.sockets, socket{raw: c})
}
func (m *monitor) tick(now time.Time) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var worst time.Duration
	var fresh bool
	live := m.sockets[:0]
	for _, s := range m.sockets {
		var v sample
		if s.raw.Control(func(fd uintptr) { v = tcpInfo(int(fd)) }) != nil {
			continue
		}
		if v.rtt > 0 {
			if v.sent != s.prev.sent || v.rtt != s.prev.rtt || v.retrans != s.prev.retrans {
				if v.sent >= s.prev.sent && v.retrans >= s.prev.retrans {
					m.sent.Add(int64(v.sent - s.prev.sent))
					m.retrans.Add(int64(v.retrans - s.prev.retrans))
				}
				s.last = now
				fresh = true
			}
			s.prev = v
			if now.Sub(s.last) < 20*time.Second {
				worst = max(worst, v.rtt)
			}
		}
		live = append(live, s)
	}
	clear(m.sockets[len(live):])
	m.sockets = live
	m.rtt.Set(worst.Microseconds())
	if m.pace != nil && fresh && worst > 0 {
		m.pace.observe(now, worst)
	}
}

func observe(inst *core.Instance, outbounds []json.RawMessage, priority *pacer) {
	if inst.Stats == nil {
		return
	}
	ms := monitors{}
	for _, entry := range outbounds {
		var o struct {
			Tag, Protocol string
			Settings      struct {
				Address string
				Port    uint16
			}
			StreamSettings struct{ Network string }
		}
		if json.Unmarshal(entry, &o) != nil || !strings.HasPrefix(o.Tag, "proxy-") || o.Protocol != "vless" {
			continue
		}
		switch o.StreamSettings.Network {
		case "tcp", "raw", "xhttp", "":
		default:
			continue
		}
		addr, e := netip.ParseAddr(strings.Trim(o.Settings.Address, "[]"))
		if e != nil || o.Settings.Port == 0 {
			continue
		}
		ep := netip.AddrPortFrom(addr.Unmap(), o.Settings.Port)
		if _, duplicate := ms[ep]; duplicate {
			continue
		}
		m := &monitor{}
		if o.Tag == "proxy-0" {
			m.pace = priority
		}
		for name, dst := range map[string]*stats.Counter{"rttUs": &m.rtt, "sent": &m.sent, "retrans": &m.retrans} {
			v, err := inst.Stats.RegisterCounter("transport>>>" + o.Tag + ">>>tcp>>>" + name)
			if err != nil || v == nil {
				return
			}
			*dst = v
		}
		ms[ep] = m
	}
	if len(ms) == 0 {
		return
	}
	active.Store(&ms)
	go ms.run(inst.Ctx, priority)
}

func (ms *monitors) run(ctx context.Context, p *pacer) {
	defer active.CompareAndSwap(ms, nil)
	timer := time.NewTimer(time.Second)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case now := <-timer.C:
			for _, m := range *ms {
				m.tick(now)
			}
			interval := time.Second
			if p != nil && p.busy(now) {
				interval = 200 * time.Millisecond
			}
			timer.Reset(interval)
		}
	}
}
