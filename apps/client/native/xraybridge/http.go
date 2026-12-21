package xraybridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptrace"
	"strings"
	"sync"
	"time"

	xnet "github.com/xtls/xray-core/common/net"
	"github.com/xtls/xray-core/core"
)

const maxBody = 1 << 20 // 1 MiB

// transportThrough builds an http.Transport whose connections are dispatched by
// the running Xray instance (i.e. routed exactly like app traffic would be).
func transportThrough(inst *core.Instance) *http.Transport {
	return &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			dest, err := xnet.ParseDestination(network + ":" + addr)
			if err != nil {
				return nil, err
			}
			return core.Dial(ctx, inst, dest)
		},
		ForceAttemptHTTP2: false,
	}
}

// clientThrough builds a one-off http.Client through the tunnel.
func clientThrough(inst *core.Instance, timeout time.Duration) *http.Client {
	tr := transportThrough(inst)
	tr.DisableKeepAlives = true
	tr.TLSHandshakeTimeout = timeout
	tr.ResponseHeaderTimeout = timeout
	return &http.Client{Transport: tr, Timeout: timeout, CheckRedirect: carefulRedirects}
}

const maxRedirects = 5

// carefulRedirects follows a few redirects at most and never from https to plain http. Only a
// plain GET is followed at all: a request with a body (signing in sends the account number) is
// never sent on to wherever a redirect points; its 3xx answer is returned as it is.
func carefulRedirects(req *http.Request, via []*http.Request) error {
	first, last := via[0], via[len(via)-1]
	if first.Method != http.MethodGet || (first.Body != nil && first.Body != http.NoBody) {
		return http.ErrUseLastResponse
	}
	if len(via) > maxRedirects {
		return errors.New("too many redirects")
	}
	if last.URL.Scheme == "https" && req.URL.Scheme != "https" {
		return errors.New("a redirect from https to http was refused")
	}
	return nil
}

// The latency probe keeps one warm connection per running instance. Dialing
// fresh every time would also time the tunnel dial, two TLS handshakes and,
// on a phone, waking the mobile radio: on 5G that read ~600 ms while the real
// round trip was ~40 ms.
var probe struct {
	sync.Mutex
	inst *core.Instance
	tr   *http.Transport
}

func probeTransport(inst *core.Instance) *http.Transport {
	probe.Lock()
	defer probe.Unlock()
	if probe.inst != inst || probe.tr == nil {
		if probe.tr != nil {
			probe.tr.CloseIdleConnections()
		}
		tr := transportThrough(inst)
		tr.MaxIdleConnsPerHost = 1
		tr.IdleConnTimeout = 60 * time.Second // probes run every 15 s, so it stays warm while connected
		probe.inst, probe.tr = inst, tr
	}
	return probe.tr
}

// ResetDelayProbe releases only the latency probe's idle connections after the
// balancer changes routes. Existing app traffic stays on its current sockets.
func ResetDelayProbe() { resetProbe() }

// resetProbe drops the kept connection (instance stopped or replaced).
func resetProbe() {
	probe.Lock()
	defer probe.Unlock()
	if probe.tr != nil {
		probe.tr.CloseIdleConnections()
	}
	probe.inst, probe.tr = nil, nil
}

func timeoutOf(ms int) time.Duration {
	if ms <= 0 {
		ms = 8000
	}
	return time.Duration(ms) * time.Millisecond
}

// MeasureDelay performs an HTTP GET to url THROUGH the tunnel and returns the
// round-trip time in milliseconds, or -1 on failure. It reuses a kept
// connection, so the number is one request's round trip through the server.
func MeasureDelay(url string, timeoutMs int) int64 {
	inst := current()
	if inst == nil {
		return -1
	}
	tr := probeTransport(inst)
	client := &http.Client{Transport: tr}
	ctx, cancel := context.WithTimeout(context.Background(), timeoutOf(timeoutMs))
	defer cancel()

	ms, reused, err := probeOnce(ctx, client, url)
	if err != nil {
		// The kept connection may be dead (network change, server restart): start fresh next time
		tr.CloseIdleConnections()
		return -1
	}
	if !reused {
		// A cold request also paid for the dial and handshakes. It proved the server
		// answers; time one more on the now-warm connection.
		if warm, _, err := probeOnce(ctx, client, url); err == nil {
			ms = warm
		}
	}
	return ms
}

func probeOnce(ctx context.Context, client *http.Client, url string) (ms int64, reused bool, err error) {
	trace := &httptrace.ClientTrace{GotConn: func(info httptrace.GotConnInfo) { reused = info.Reused }}
	req, err := http.NewRequestWithContext(httptrace.WithClientTrace(ctx, trace), http.MethodGet, url, nil)
	if err != nil {
		return -1, false, err
	}
	req.Header.Set("User-Agent", "umbra")
	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		return -1, false, err
	}
	// Drain the (tiny) body so the connection can be reused
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	_ = resp.Body.Close()
	if resp.StatusCode >= 500 {
		return -1, reused, fmt.Errorf("probe: HTTP %d", resp.StatusCode)
	}
	return time.Since(start).Milliseconds(), reused, nil
}

type httpResult struct {
	Status int    `json:"status"`
	Body   string `json:"body"`
}

// HttpGet performs an HTTP GET THROUGH the tunnel and returns
// {"status":200,"body":"..."} as JSON. The body is capped at 1 MiB.
func HttpGet(url string, timeoutMs int) (string, error) {
	return through(httpRequest{URL: url, Method: http.MethodGet}, timeoutMs)
}

// httpRequest is what HttpRequest takes, as JSON.
type httpRequest struct {
	URL     string            `json:"url"`
	Method  string            `json:"method"`
	Headers map[string]string `json:"headers"`
	Body    *string           `json:"body"`
}

var allowedMethods = map[string]bool{
	http.MethodGet: true, http.MethodPost: true, http.MethodPut: true, http.MethodPatch: true, http.MethodDelete: true,
}

// HttpRequest performs an HTTP request THROUGH the tunnel (the account API: signing in,
// fetching servers). request is JSON {"url","method","headers":{…},"body":"…"|null};
// the answer is {"status":…,"body":"…"} as JSON, the body capped at 1 MiB.
func HttpRequest(request string, timeoutMs int) (string, error) {
	var r httpRequest
	if err := json.Unmarshal([]byte(request), &r); err != nil {
		return "", fmt.Errorf("bad request: %w", err)
	}
	return through(r, timeoutMs)
}

func through(r httpRequest, timeoutMs int) (string, error) {
	inst := current()
	if inst == nil {
		return "", errNotRunning
	}
	method := strings.ToUpper(r.Method)
	if method == "" {
		method = http.MethodGet
	}
	if !allowedMethods[method] {
		return "", fmt.Errorf("method %q not allowed", r.Method)
	}
	timeout := timeoutOf(timeoutMs)
	client := clientThrough(inst, timeout)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	var body io.Reader
	if r.Body != nil {
		body = strings.NewReader(*r.Body)
	}
	req, err := http.NewRequestWithContext(ctx, method, r.URL, body)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "umbra")
	for k, v := range r.Headers {
		req.Header.Set(k, v)
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("request failed: %w", err)
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxBody))
	if err != nil {
		return "", err
	}
	b, err := json.Marshal(httpResult{Status: resp.StatusCode, Body: string(data)})
	if err != nil {
		return "", err
	}
	return string(b), nil
}
