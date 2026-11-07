package xraybridge

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"time"

	xnet "github.com/xtls/xray-core/common/net"
	"github.com/xtls/xray-core/core"
)

const maxBody = 1 << 20 // 1 MiB

// clientThrough builds an http.Client whose connections are dispatched by the
// running Xray instance (i.e. routed exactly like app traffic would be).
func clientThrough(inst *core.Instance, timeout time.Duration) *http.Client {
	tr := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			dest, err := xnet.ParseDestination(network + ":" + addr)
			if err != nil {
				return nil, err
			}
			return core.Dial(ctx, inst, dest)
		},
		DisableKeepAlives:     true,
		ForceAttemptHTTP2:     false,
		TLSHandshakeTimeout:   timeout,
		ResponseHeaderTimeout: timeout,
	}
	return &http.Client{Transport: tr, Timeout: timeout}
}

func timeoutOf(ms int) time.Duration {
	if ms <= 0 {
		ms = 8000
	}
	return time.Duration(ms) * time.Millisecond
}

// MeasureDelay performs an HTTP GET to url THROUGH the tunnel and returns the
// round-trip time in milliseconds, or -1 on failure.
func MeasureDelay(url string, timeoutMs int) int64 {
	inst := current()
	if inst == nil {
		return -1
	}
	timeout := timeoutOf(timeoutMs)
	client := clientThrough(inst, timeout)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return -1
	}
	req.Header.Set("User-Agent", "umbra")
	start := time.Now()
	resp, err := client.Do(req)
	if err != nil {
		return -1
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	_ = resp.Body.Close()
	if resp.StatusCode >= 500 {
		return -1
	}
	return time.Since(start).Milliseconds()
}

type httpResult struct {
	Status int    `json:"status"`
	Body   string `json:"body"`
}

// HttpGet performs an HTTP GET THROUGH the tunnel and returns
// {"status":200,"body":"..."} as JSON. The body is capped at 1 MiB.
func HttpGet(url string, timeoutMs int) (string, error) {
	inst := current()
	if inst == nil {
		return "", errNotRunning
	}
	timeout := timeoutOf(timeoutMs)
	client := clientThrough(inst, timeout)
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "umbra")
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("request failed: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxBody))
	if err != nil {
		return "", err
	}
	b, err := json.Marshal(httpResult{Status: resp.StatusCode, Body: string(body)})
	if err != nil {
		return "", err
	}
	return string(b), nil
}
