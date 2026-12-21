package xraybridge

import (
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}

// A config shaped like the one the app generates, minus the tun inbound and
// the real server: a local SOCKS inbound and a freedom outbound tagged
// "proxy-0" so its traffic shows up in QueryMetrics.
func testConfig(port int) string {
	return fmt.Sprintf(`{
  "log": {"loglevel": "info", "access": "none"},
  "inbounds": [{"tag": "socks-in", "protocol": "socks", "listen": "127.0.0.1", "port": %d, "settings": {"udp": true}}],
  "outbounds": [
    {"tag": "proxy-0", "protocol": "freedom"},
    {"tag": "direct", "protocol": "freedom"}
  ],
  "routing": {"rules": [{"network": "tcp,udp", "outboundTag": "proxy-0"}]},
  "stats": {},
  "policy": {"system": {"statsOutboundUplink": true, "statsOutboundDownlink": true}}
}`, port)
}

func TestStartQueryStop(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = io.WriteString(w, strings.Repeat("x", 4096))
	}))
	defer srv.Close()

	if IsRunning() {
		t.Fatal("should not be running before Start")
	}
	if QueryMetrics() != "" {
		t.Fatal("QueryMetrics should be empty when stopped")
	}

	if err := Start(testConfig(freePort(t)), t.TempDir(), -1, nil); err != nil {
		t.Fatalf("Start: %v", err)
	}
	if !IsRunning() {
		t.Fatal("expected running after Start")
	}

	// Traffic through the instance (core.Dial) should be counted on proxy-0.
	raw, err := HttpGet(srv.URL, 5000)
	if err != nil {
		t.Fatalf("HttpGet: %v", err)
	}
	var res struct {
		Status int    `json:"status"`
		Body   string `json:"body"`
	}
	if err := json.Unmarshal([]byte(raw), &res); err != nil {
		t.Fatalf("HttpGet json: %v (%s)", err, raw)
	}
	if res.Status != 200 || len(res.Body) != 4096 {
		t.Fatalf("unexpected response: status=%d len=%d", res.Status, len(res.Body))
	}

	// Any method, headers and body, as the account API needs
	echo := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		w.WriteHeader(201)
		_, _ = fmt.Fprintf(w, "%s %s %s %s", r.Method, r.Header.Get("Authorization"), r.Header.Get("Content-Type"), b)
	}))
	defer echo.Close()
	reqJSON, _ := json.Marshal(map[string]any{
		"url": echo.URL + "/v1/login", "method": "post",
		"headers": map[string]string{"Authorization": "Bearer umb_x", "Content-Type": "application/json"},
		"body":    `{"account_number":"1234"}`,
	})
	raw, err = HttpRequest(string(reqJSON), 5000)
	if err != nil {
		t.Fatalf("HttpRequest: %v", err)
	}
	if err := json.Unmarshal([]byte(raw), &res); err != nil || res.Status != 201 ||
		res.Body != `POST Bearer umb_x application/json {"account_number":"1234"}` {
		t.Fatalf("unexpected HttpRequest answer: %s (%v)", raw, err)
	}
	if _, err := HttpRequest(`{"url": "`+echo.URL+`", "method": "TRACE"}`, 5000); err == nil {
		t.Fatal("TRACE should be refused")
	}
	if _, err := HttpRequest(`not json`, 5000); err == nil {
		t.Fatal("a broken request should be refused")
	}

	// Redirects: a plain GET follows them; a request with a body is never sent on to where one
	// points (signing in carries the account number), its 3xx answer comes back as it is
	var arrivedMu sync.Mutex
	var arrived []string
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/there" {
			arrivedMu.Lock()
			arrived = append(arrived, r.Method)
			arrivedMu.Unlock()
			_, _ = io.WriteString(w, "arrived")
			return
		}
		http.Redirect(w, r, "/there", http.StatusTemporaryRedirect)
	}))
	defer redirect.Close()
	raw, err = HttpGet(redirect.URL+"/from", 5000)
	if err != nil {
		t.Fatalf("HttpGet through a redirect: %v", err)
	}
	if err := json.Unmarshal([]byte(raw), &res); err != nil || res.Status != 200 || res.Body != "arrived" {
		t.Fatalf("a GET should follow the redirect: %s (%v)", raw, err)
	}
	raw, err = HttpRequest(`{"url": "`+redirect.URL+`/from", "method": "POST", "body": "the account number"}`, 5000)
	if err != nil {
		t.Fatalf("HttpRequest answered with a redirect: %v", err)
	}
	if err := json.Unmarshal([]byte(raw), &res); err != nil || res.Status != http.StatusTemporaryRedirect {
		t.Fatalf("a POST should get the redirect itself: %s (%v)", raw, err)
	}
	arrivedMu.Lock()
	if len(arrived) != 1 || arrived[0] != "GET" {
		t.Fatalf("only the GET should have been sent on, got %v", arrived)
	}
	arrivedMu.Unlock()
	if _, err := HttpGet("file:///etc/hostname", 5000); err == nil {
		t.Fatal("only http(s) addresses should be requested")
	}

	// An endless answer is cut off at 1 MiB
	big := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		chunk := strings.Repeat("y", 64<<10)
		for i := 0; i < 48; i++ {
			if _, err := io.WriteString(w, chunk); err != nil {
				return
			}
		}
	}))
	defer big.Close()
	raw, err = HttpGet(big.URL, 5000)
	if err != nil {
		t.Fatalf("HttpGet of a big answer: %v", err)
	}
	if err := json.Unmarshal([]byte(raw), &res); err != nil || len(res.Body) != maxBody {
		t.Fatalf("expected the body cut at %d bytes, got %d (%v)", maxBody, len(res.Body), err)
	}

	if d := MeasureDelay(srv.URL, 5000); d < 0 {
		t.Fatalf("MeasureDelay failed: %d", d)
	}

	metrics := QueryMetrics()
	var doc struct {
		Stats struct {
			Outbound map[string]struct {
				Uplink   int64 `json:"uplink"`
				Downlink int64 `json:"downlink"`
			} `json:"outbound"`
		} `json:"stats"`
	}
	if err := json.Unmarshal([]byte(metrics), &doc); err != nil {
		t.Fatalf("metrics json: %v (%s)", err, metrics)
	}
	p := doc.Stats.Outbound["proxy-0"]
	if p.Downlink < 4096 || p.Uplink == 0 {
		t.Fatalf("expected traffic on proxy-0, got %+v (raw %s)", p, metrics)
	}

	if !strings.Contains(RecentLogs(), "started") {
		t.Fatalf("expected start line in logs, got %q", RecentLogs())
	}
	if Version() == "" {
		t.Fatal("empty version")
	}

	if err := Stop(); err != nil {
		t.Fatalf("Stop: %v", err)
	}
	if IsRunning() {
		t.Fatal("still running after Stop")
	}
	if MeasureDelay(srv.URL, 1000) != -1 {
		t.Fatal("MeasureDelay should fail when stopped")
	}
	if _, err := HttpRequest(`{"url": "`+srv.URL+`"}`, 1000); err != errNotRunning {
		t.Fatalf("HttpRequest should fail when stopped, got %v", err)
	}
	if err := Stop(); err != nil {
		t.Fatalf("second Stop should be a no-op: %v", err)
	}
}

type countingProtector struct{ n int }

func (c *countingProtector) Protect(fd int) bool {
	c.n++
	return fd > 0
}

func TestProtectorIsCalled(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(204)
	}))
	defer srv.Close()

	p := &countingProtector{}
	if err := Start(testConfig(freePort(t)), t.TempDir(), -1, p); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer Stop()
	if d := MeasureDelay(srv.URL, 5000); d < 0 {
		t.Fatalf("MeasureDelay failed: %d", d)
	}
	if p.n == 0 {
		t.Fatal("protector was never called for the outbound socket")
	}
	// Swapping back to nil must disable protection without breaking dials.
	if err := Start(testConfig(freePort(t)), t.TempDir(), -1, nil); err != nil {
		t.Fatalf("restart: %v", err)
	}
	before := p.n
	if d := MeasureDelay(srv.URL, 5000); d < 0 {
		t.Fatalf("MeasureDelay after restart failed: %d", d)
	}
	if p.n != before {
		t.Fatal("old protector still active after restart with nil")
	}
}

// The latency probe should time a request on a kept connection, not a fresh
// dial + handshakes every 15 s, and recover when that connection dies.
func TestMeasureDelayReusesConnection(t *testing.T) {
	var mu sync.Mutex
	opened := 0
	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(204)
	}))
	srv.Config.ConnState = func(_ net.Conn, s http.ConnState) {
		if s == http.StateNew {
			mu.Lock()
			opened++
			mu.Unlock()
		}
	}
	srv.Start()
	defer srv.Close()
	conns := func() int { mu.Lock(); defer mu.Unlock(); return opened }

	if err := Start(testConfig(freePort(t)), t.TempDir(), -1, nil); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer Stop()

	for i := 0; i < 3; i++ {
		if d := MeasureDelay(srv.URL, 5000); d < 0 {
			t.Fatalf("probe %d failed: %d", i, d)
		}
	}
	if n := conns(); n != 1 {
		t.Fatalf("expected 3 probes over 1 kept connection, server saw %d connections", n)
	}

	ResetDelayProbe()
	if d := MeasureDelay(srv.URL, 5000); d < 0 || conns() != 2 {
		t.Fatalf("expected the new route to get a fresh probe connection, delay=%d connections=%d", d, conns())
	}

	// The server drops it (like a network change): the next probes still work
	srv.CloseClientConnections()
	ok := false
	for i := 0; i < 2 && !ok; i++ {
		ok = MeasureDelay(srv.URL, 5000) >= 0
	}
	if !ok {
		t.Fatal("probe did not recover after the kept connection was closed")
	}

	// A restart gets a fresh connection on the new instance
	if err := Start(testConfig(freePort(t)), t.TempDir(), -1, nil); err != nil {
		t.Fatalf("restart: %v", err)
	}
	before := conns()
	if d := MeasureDelay(srv.URL, 5000); d < 0 {
		t.Fatalf("probe after restart failed: %d", d)
	}
	if conns() != before+1 {
		t.Fatalf("expected one new connection after restart, got %d", conns()-before)
	}
}

func TestSplitCounterName(t *testing.T) {
	k, tag, dir, ok := splitCounterName("outbound>>>proxy-1>>>traffic>>>downlink")
	if !ok || k != "outbound" || tag != "proxy-1" || dir != "downlink" {
		t.Fatalf("bad split: %v %v %v %v", k, tag, dir, ok)
	}
	if _, _, _, ok := splitCounterName("user>>>a@b>>>online"); ok {
		t.Fatal("should reject non-traffic counters")
	}
}
