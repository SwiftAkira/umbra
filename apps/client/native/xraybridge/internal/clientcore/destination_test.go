package clientcore

import (
	"context"
	"io"
	"strings"
	"testing"

	"github.com/xtls/xray-core/common/buf"
	"github.com/xtls/xray-core/common/net"
	"github.com/xtls/xray-core/common/session"
)

// Feed HTTP through the pinned Xray sniffer and router. Both exits are
// blackholes so no request leaves the process.
func TestDestinationAfterRouting(t *testing.T) {
	for _, on := range []bool{false, true} {
		marker := ""
		if on {
			marker = `"umbraKeepDestination":["tiktok.com"],`
		}
		inst, err := New([]byte(`{` + marker + `
          "stats":{},
          "outbounds":[{"tag":"proxy-0","protocol":"blackhole"},{"tag":"block","protocol":"blackhole"}],
          "routing":{"rules":[
            {"domain":["full:blocked.tiktok.com"],"outboundTag":"block"},
            {"domain":["domain:tiktok.com","domain:other.test"],"outboundTag":"proxy-0"},
            {"network":"tcp,udp","outboundTag":"block"}
          ]}
        }`))
		if err != nil {
			t.Fatal(err)
		}
		defer inst.Close()
		if err := inst.Start(); err != nil {
			t.Fatal(err)
		}
		for _, tc := range []struct {
			host, inbound, tag string
			keep               bool
		}{
			{"api.tiktok.com", "tun-in", "proxy-0", on},
			{"other.test", "tun-in", "proxy-0", false},
			{"blocked.tiktok.com", "tun-in", "block", false},
			{"api.tiktok.com", "socks-in", "proxy-0", false},
		} {
			ctx := session.ContextWithInbound(context.Background(), &session.Inbound{Tag: tc.inbound})
			ctx = session.ContextWithContent(ctx, &session.Content{SniffingRequest: session.SniffingRequest{
				Enabled: true, OverrideDestinationForProtocol: []string{"http", "tls", "quic"},
			}})
			ctx = session.SubContextFromMuxInbound(ctx)
			ob := session.OutboundsFromContext(ctx)[0]
			dst := net.TCPDestination(net.ParseAddress("203.0.113.8"), 80)
			input := strings.NewReader("GET / HTTP/1.1\r\nHost: " + tc.host + "\r\n\r\n")
			link := &buf.Link{Reader: &buf.TimeoutWrapperReader{Reader: buf.NewReader(input)}, Writer: buf.NewWriter(io.Discard)}
			if err := inst.Dispatcher.DispatchLink(ctx, dst, link); err != nil {
				t.Fatal(err)
			}
			if ob.Tag != tc.tag || (ob.Target == dst) != tc.keep {
				t.Fatalf("on=%v %v got tag %q target %v", on, tc, ob.Tag, ob.Target)
			}
			named := ob.Target
			if tc.keep {
				named = ob.RouteTarget
			}
			if named.Address.String() != tc.host {
				t.Fatalf("lost hostname %s", tc.host)
			}
		}
		count := inst.Stats.GetCounter(KeptCounter)
		if (on && (count == nil || count.Value() != 1)) || (!on && count != nil) {
			t.Fatalf("on=%v unexpected counter %v", on, count)
		}
	}
}

func TestDestinationScope(t *testing.T) {
	h := destinationHandler{domains: map[string]bool{"tiktok.com": true}}
	for _, tc := range []struct {
		ip, domain string
		want       bool
	}{
		{"2001:db8::25", "API.TikTok.com.", true},
		{"203.0.113.5", "tiktok.com", true},
		{"203.0.113.5", "nottiktok.com", false},
		{"203.0.113.5", "tiktok.com.other.test", false},
		{"127.0.0.1", "tiktok.com", false},
		{"192.168.1.1", "tiktok.com", false},
		{"169.254.169.254", "tiktok.com", false},
		{"100.64.0.2", "tiktok.com", false},
		{"198.18.0.1", "tiktok.com", false},
		{"fd00::2", "tiktok.com", false},
	} {
		ip := net.UDPDestination(net.ParseAddress(tc.ip), 443)
		name := net.UDPDestination(net.DomainAddress(tc.domain), 443)
		ob := &session.Outbound{OriginalTarget: ip, Target: name}
		if h.keep(ob) != tc.want || (ob.Target == ip) != tc.want || (ob.RouteTarget == name) != tc.want {
			t.Fatalf("%v got %v", tc, ob)
		}
	}
}
