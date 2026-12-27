// Package xraybridge embeds Xray-core for the umbra mobile apps.
//
// It is compiled with gomobile into an Android .aar and an iOS .xcframework.
// Only gomobile-compatible types (string, int, int64, bool, error and
// interfaces) appear in the exported API.
//
//	Android (Kotlin):  xraybridge.Xraybridge.start(config, assetDir, fd.toLong(), protector)
//	iOS (Swift):       XraybridgeStart(config, assetDir, Int(fd), nil, &error)
package xraybridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"

	"github.com/swiftakira/umbra/xraybridge/internal/clientcore"
	"github.com/xtls/xray-core/app/observatory"
	"github.com/xtls/xray-core/app/stats"
	"github.com/xtls/xray-core/common/platform"
	"github.com/xtls/xray-core/core"
)

var (
	mu       sync.Mutex
	instance *core.Instance
)

// Version returns the embedded Xray-core version, e.g. "26.12.22".
func Version() string {
	return core.Version()
}

// IsRunning reports whether an Xray instance is currently running.
func IsRunning() bool {
	mu.Lock()
	defer mu.Unlock()
	return instance != nil && instance.IsRunning()
}

// Start loads configJSON and starts Xray.
//
//   - assetDir: directory that contains geoip.dat and geosite.dat
//   - tunFd:    TUN file descriptor from VpnService / NEPacketTunnelProvider
//     (pass a value < 0 when the config has no tun inbound)
//   - protector: Android passes an object whose Protect calls VpnService.protect(fd)
//     so Xray's own sockets bypass the VPN. iOS passes nil (the extension's
//     sockets are never routed into its own tunnel).
//
// Any instance that is already running is stopped first.
func Start(configJSON string, assetDir string, tunFd int, protector SocketProtector) error {
	mu.Lock()
	defer mu.Unlock()

	if instance != nil {
		_ = instance.Close()
		instance = nil
		resetProbe()
	}

	// Xray reads these with os.LookupEnv when the config is built / the tun
	// inbound starts, so setting them from Go is guaranteed to be visible.
	if assetDir != "" {
		_ = os.Setenv(platform.AssetLocation, assetDir)
		_ = os.Setenv(platform.NormalizeEnvName(platform.AssetLocation), assetDir)
	}
	if tunFd >= 0 {
		fd := strconv.Itoa(tunFd)
		_ = os.Setenv(platform.TunFdKey, fd)
		_ = os.Setenv(platform.NormalizeEnvName(platform.TunFdKey), fd)
	} else {
		_ = os.Unsetenv(platform.TunFdKey)
		_ = os.Unsetenv(platform.NormalizeEnvName(platform.TunFdKey))
	}

	if err := installProtector(protector); err != nil {
		return err
	}

	inst, err := clientcore.New([]byte(configJSON))
	if err != nil {
		return err
	}
	if err := inst.Start(); err != nil {
		_ = inst.Close()
		return fmt.Errorf("failed to start core: %w", err)
	}
	instance = inst
	appendLog("[Info] umbra: Xray " + core.Version() + " started")
	return nil
}

// Stop shuts down the running instance (no-op when nothing is running).
func Stop() error {
	mu.Lock()
	defer mu.Unlock()
	if instance == nil {
		return nil
	}
	err := instance.Close()
	instance = nil
	resetProbe()
	appendLog("[Info] umbra: Xray stopped")
	return err
}

// SetMemoryLimit sets a soft memory limit for the Go runtime in MiB and makes
// the GC more aggressive. iOS kills a Network Extension that goes over ~50 MiB,
// so the PacketTunnel calls this with ~40 before Start. mb <= 0 is ignored.
func SetMemoryLimit(mb int) {
	if mb <= 0 {
		return
	}
	debug.SetMemoryLimit(int64(mb) << 20)
	debug.SetGCPercent(20)
}

// FreeMemory forces a GC and returns as much memory to the OS as possible.
func FreeMemory() {
	debug.FreeOSMemory()
}

func current() *core.Instance {
	mu.Lock()
	defer mu.Unlock()
	return instance
}

type trafficCounter struct {
	Uplink   int64 `json:"uplink"`
	Downlink int64 `json:"downlink"`
}

type observation struct {
	Alive       bool   `json:"alive"`
	Delay       int64  `json:"delay"`
	OutboundTag string `json:"outbound_tag"`
}

type metricsDoc struct {
	Stats struct {
		Inbound          map[string]*trafficCounter  `json:"inbound"`
		Outbound         map[string]*trafficCounter  `json:"outbound"`
		Transport        map[string]map[string]int64 `json:"transport,omitempty"`
		Adaptive         map[string]map[string]int64 `json:"adaptive,omitempty"`
		KeptDestinations *int64                      `json:"keptDestinations,omitempty"`
	} `json:"stats"`
	Observatory map[string]observation `json:"observatory,omitempty"`
}

// QueryMetrics returns the same JSON shape as the "stats" and "observatory"
// parts of Xray's /debug/vars endpoint, read in-process:
//
//	{"stats":{"inbound":{...},"outbound":{"proxy-0":{"uplink":1,"downlink":2}}},
//	 "observatory":{"proxy-0":{"alive":true,"delay":120,"outbound_tag":"proxy-0"}}}
//
// It returns "" when no instance is running.
func QueryMetrics() string {
	inst := current()
	if inst == nil {
		return ""
	}
	doc := metricsDoc{}
	doc.Stats.Inbound = map[string]*trafficCounter{}
	doc.Stats.Outbound = map[string]*trafficCounter{}
	doc.Stats.Transport = map[string]map[string]int64{}
	doc.Stats.Adaptive = map[string]map[string]int64{}

	if m := inst.Stats; m != nil {
		m.VisitCounters(func(name string, c stats.Counter) bool {
			if name == clientcore.KeptCounter {
				count := c.Value()
				doc.Stats.KeptDestinations = &count
				return true
			}
			kind, tag, dir, ok := splitCounterName(name)
			if !ok {
				return true
			}
			var bucket map[string]*trafficCounter
			switch kind {
			case "transport":
				if doc.Stats.Transport[tag] == nil {
					doc.Stats.Transport[tag] = map[string]int64{}
				}
				doc.Stats.Transport[tag][dir] = c.Value()
				return true
			case "adaptive":
				if doc.Stats.Adaptive[tag] == nil {
					doc.Stats.Adaptive[tag] = map[string]int64{}
				}
				doc.Stats.Adaptive[tag][dir] = c.Value()
				return true
			case "inbound":
				bucket = doc.Stats.Inbound
			case "outbound":
				bucket = doc.Stats.Outbound
			default:
				return true
			}
			tc := bucket[tag]
			if tc == nil {
				tc = &trafficCounter{}
				bucket[tag] = tc
			}
			if dir == "uplink" {
				tc.Uplink = c.Value()
			} else {
				tc.Downlink = c.Value()
			}
			return true
		})
	}

	if o := inst.Observatory; o != nil {
		if msg, err := o.GetObservation(context.Background()); err == nil {
			if res, ok := msg.(*observatory.ObservationResult); ok {
				doc.Observatory = map[string]observation{}
				for _, s := range res.GetStatus() {
					doc.Observatory[s.GetOutboundTag()] = observation{
						Alive:       s.GetAlive(),
						Delay:       s.GetDelay(),
						OutboundTag: s.GetOutboundTag(),
					}
				}
			}
		}
	}

	b, err := json.Marshal(doc)
	if err != nil {
		return ""
	}
	return string(b)
}

// splitCounterName parses "outbound>>>proxy-0>>>traffic>>>uplink".
func splitCounterName(name string) (kind, tag, dir string, ok bool) {
	parts := strings.Split(name, ">>>")
	if len(parts) == 4 && parts[0] == "transport" && parts[2] == "tcp" {
		switch parts[3] {
		case "rttUs", "sent", "retrans":
			return parts[0], parts[1], parts[3], true
		}
	}
	if len(parts) == 4 && parts[0] == "adaptive" && parts[2] == "streams" {
		switch parts[3] {
		case "shared", "reserved", "cooldowns", "fallback", "bonded", "misses", "drops", "paced", "cuts":
			return parts[0], parts[1], parts[3], true
		}
	}
	if len(parts) != 4 || parts[2] != "traffic" {
		return "", "", "", false
	}
	if parts[3] != "uplink" && parts[3] != "downlink" {
		return "", "", "", false
	}
	return parts[0], parts[1], parts[3], true
}

var errNotRunning = errors.New("core is not running")
