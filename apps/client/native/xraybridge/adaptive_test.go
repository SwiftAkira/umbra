package xraybridge

import (
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xtls/xray-core/features/outbound"
)

// Count actual outer TCP connections independently of the scheduler's
// counters. This catches accidental reuse of the same XMUX client by all
// four handlers even if the scheduler reports the expected decisions.
func countTunnels(t *testing.T, target int, reset *atomic.Bool) (int, *atomic.Int32) {
	t.Helper()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	ctx := t.Context()
	opened := &atomic.Int32{}
	go func() {
		for {
			in, err := listener.Accept()
			if err != nil {
				return
			}
			opened.Add(1)
			if reset.Load() {
				_ = in.(*net.TCPConn).SetLinger(0)
				in.Close()
				continue
			}
			go func() {
				defer in.Close()
				out, err := net.DialTimeout("tcp4", fmt.Sprintf("127.0.0.1:%d", target), time.Second)
				if err != nil {
					return
				}
				defer out.Close()
				stop := context.AfterFunc(ctx, func() { in.Close() })
				defer stop()
				go func() {
					_, _ = io.Copy(out, in)
					out.Close()
				}()
				_, _ = io.Copy(in, out)
			}()
		}
	}()
	return listener.Addr().(*net.TCPAddr).Port, opened
}

// One in-process client and server, a local TLS target and a loopback-only
// origin. No real credentials, DNS, geodata or external network needed.
func TestAdaptiveStealthPlus(t *testing.T) {
	cover := httptest.NewUnstartedServer(http.NotFoundHandler())
	cover.EnableHTTP2 = true
	cover.Config.ErrorLog = log.New(io.Discard, "", 0)
	cover.StartTLS()
	defer cover.Close()
	large := strings.Repeat("x", 128<<10)
	var downloads atomic.Int32
	ready := make(chan struct{})
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/large" {
			// No response before all three requests have reached the origin.
			if downloads.Add(1) == 3 {
				close(ready)
			}
			select {
			case <-ready:
			case <-r.Context().Done():
				return
			case <-time.After(5 * time.Second):
				http.Error(w, "concurrent requests did not arrive", http.StatusRequestTimeout)
				return
			}
			_, _ = io.WriteString(w, large)
		} else {
			_, _ = io.WriteString(w, "ok")
		}
	}))
	defer origin.Close()

	key, err := ecdh.X25519().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	port := freePort(t)
	var reset atomic.Bool
	clientPort, opened := countTunnels(t, port, &reset)
	const id = "2b7e1516-28ae-4d2a-a6ab-f7158809cf4f"
	config := fmt.Sprintf(`{
  "log":{"loglevel":"warning","access":"none"},
  "inbounds":[{"listen":"127.0.0.1","port":%d,"tag":"server","protocol":"vless",
    "settings":{"clients":[{"id":"%s"}],"decryption":"none"},
    "streamSettings":{"network":"xhttp","xhttpSettings":{"path":"/test","mode":"auto"},
      "security":"reality","realitySettings":{"target":"%s","serverNames":["local.test"],
        "privateKey":"%s","shortIds":["1234567890abcdef"]}}}],
  "outbounds":[{"tag":"proxy-0","protocol":"vless",
    "settings":{"address":"127.0.0.1","port":%d,"id":"%s","encryption":"none"},
    "streamSettings":{"network":"xhttp","security":"reality",
      "xhttpSettings":{"path":"/test","mode":"auto","xmux":{"maxConcurrency":"16-32",
        "cMaxReuseTimes":"64-128","hMaxRequestTimes":"600-900","hMaxReusableSecs":"300-2700"}},
      "realitySettings":{"serverName":"local.test","password":"%s","fingerprint":"chrome","shortId":"1234567890abcdef"}}},
    {"tag":"local","protocol":"freedom","settings":{"finalRules":[{"action":"allow","ip":["127.0.0.1"]}]}}],
  "routing":{"rules":[{"inboundTag":["server"],"outboundTag":"local"},{"network":"tcp,udp","outboundTag":"proxy-0"}]},
  "stats":{},"policy":{"system":{"statsOutboundUplink":true,"statsOutboundDownlink":true}}
}`, port, id, cover.Listener.Addr(), base64.RawURLEncoding.EncodeToString(key.Bytes()),
		clientPort, id, base64.RawURLEncoding.EncodeToString(key.PublicKey().Bytes()))

	dir := t.TempDir()
	defer Stop()
	adaptive := `{"umbraAdaptive":["proxy-0"],` + config[1:]
	if err := Start(adaptive, dir, -1, nil); err != nil {
		t.Fatal(err)
	}
	manager := current().GetFeature(outbound.ManagerType()).(outbound.Manager)
	if manager.GetHandler("proxy-0") != manager.GetDefaultHandler() || len(manager.ListHandlers(t.Context())) != 2 {
		t.Fatal("adaptive handlers changed server selection")
	}
	get := func(path, want string) error {
		raw, err := HttpGet(origin.URL+path, 5000)
		if err != nil {
			return err
		}
		var response struct {
			Status int
			Body   string
		}
		if json.Unmarshal([]byte(raw), &response) != nil || response.Status != 200 || response.Body != want {
			return fmt.Errorf("wrong response to %s (%d bytes)", path, len(raw))
		}
		return nil
	}
	small := func() {
		t.Helper()
		if err := get("/small", "ok"); err != nil {
			t.Fatal(err)
		}
	}
	// The local Xray inbound warms up its TLS target asynchronously.
	time.Sleep(400 * time.Millisecond)
	if opened.Load() != 0 {
		t.Fatal("idle session opened a tunnel")
	}
	small()
	small()
	if n := opened.Load(); n != 1 {
		t.Fatalf("sequential requests opened %d tunnels, want 1", n)
	}
	results := make(chan error, 3)
	for range 3 {
		go func() { results <- get("/large", large) }()
	}
	for range 3 {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	if n := opened.Load(); n != 3 {
		t.Fatalf("concurrent transfers opened %d tunnels, want 3", n)
	}
	small()
	if n := opened.Load(); n != 4 {
		t.Fatalf("reserve request took the total to %d tunnels, want 4", n)
	}
	var doc metricsDoc
	if err := json.Unmarshal([]byte(QueryMetrics()), &doc); err != nil {
		t.Fatal(err)
	}
	m := doc.Stats.Adaptive["proxy-0"]
	if m["shared"] != 5 || m["reserved"] != 1 || m["fallback"] != 0 {
		t.Fatalf("adaptive decisions: %v", m)
	}
	if traffic := doc.Stats.Outbound["proxy-0"]; traffic == nil || traffic.Downlink < int64(3*len(large)) || traffic.Downlink > int64(3*len(large)+16384) {
		t.Fatalf("missing or double-counted proxy traffic: %v", traffic)
	}

	// Simulate restoring the same server after switching the experiment off.
	if err := Start(config, dir, -1, nil); err != nil {
		t.Fatal(err)
	}
	// The local Xray inbound warms up its TLS target asynchronously.
	time.Sleep(400 * time.Millisecond)
	small()
	if strings.Contains(QueryMetrics(), "adaptive") {
		t.Fatal("adaptive state survived a normal reconnect")
	}

	// Reset new TCP connections before the XHTTP handshake. The transport
	// can report this as a closed response pipe without a tracked error.
	reset.Store(true)
	if err := Start(adaptive, dir, -1, nil); err != nil {
		t.Fatal(err)
	}
	time.Sleep(400 * time.Millisecond)
	for range 6 {
		if err := get("/small", "ok"); err == nil {
			t.Fatal("request succeeded while the only tunnel endpoint was offline")
		}
		// The error can reach HttpGet just before the outbound finishes.
		time.Sleep(20 * time.Millisecond)
		if err := json.Unmarshal([]byte(QueryMetrics()), &doc); err != nil {
			t.Fatal(err)
		}
		m = doc.Stats.Adaptive["proxy-0"]
		if m["fallback"] == 1 {
			break
		}
	}
	if m["cooldowns"] != 2 || m["fallback"] != 1 {
		t.Fatalf("repeated transport resets did not cause fallback: %v", m)
	}
	reset.Store(false)
	small()
}
