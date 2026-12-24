package adaptive

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"runtime"

	"github.com/xtls/xray-core/app/outbound"
	proxyman "github.com/xtls/xray-core/app/proxyman/outbound"
	"github.com/xtls/xray-core/app/stats"
	"github.com/xtls/xray-core/core"
	"github.com/xtls/xray-core/infra/conf"
)

// Install runs between core.New and Start. The router, observatory, default
// handler, and traffic accounting all continue to see the original tags.
// Only a top-level opt-in from Umbra can enable this, never a link's "extra".
func Install(inst *core.Instance, raw []byte) error {
	var plan struct {
		Tags      []string          `json:"umbraAdaptive"`
		Priority  bool              `json:"umbraPriority"`
		Bond      bool              `json:"umbraBond"`
		Outbounds []json.RawMessage `json:"outbounds"`
	}
	if json.Unmarshal(raw, &plan) != nil {
		return nil
	}
	var priority *pacer
	defer func() { observe(inst, plan.Outbounds, priority) }()
	if len(plan.Tags) == 0 {
		return nil
	}
	manager, counters := inst.Outbound, inst.Stats
	if manager == nil || counters == nil {
		return nil
	}
	ctx := context.Background()
	wanted := make(map[string]bool, len(plan.Tags))
	for _, tag := range plan.Tags {
		wanted[tag] = true
	}
	for i, entry := range plan.Outbounds {
		tag := fmt.Sprintf("proxy-%d", i)
		if !wanted[tag] {
			continue
		}
		original := manager.GetHandler(tag)
		mobile := runtime.GOOS == "android"
		config := poolConfig(tag, entry, mobile)
		if original == nil || config == nil {
			continue
		}
		h := &handler{Handler: original}
		h.mobile = mobile
		if plan.Bond && len(plan.Tags) == 1 && tag == "proxy-0" {
			h.bond = &bonding{}
		}
		if plan.Priority && len(plan.Tags) == 1 && tag == "proxy-0" {
			h.pace = &pacer{}
			h.spread = true
		}
		if !h.prepare(inst, config, counters) {
			h.closePools()
			continue
		}
		// RemoveHandler now closes the handler. Detach without closing so
		// the wrapper still owns a usable fallback until its own Close.
		manager.RemoveHandlerIfCurrent(original)
		if err := manager.AddHandler(ctx, h); err == nil {
			priority = h.pace
		} else {
			h.useStandard()
			h.closePools()
			// Never start with a missing proxy: that could change the default route.
			if err := manager.AddHandler(ctx, original); err != nil {
				_ = original.Close()
				return errors.New("failed to restore Stealth+ handler")
			}
		}
	}
	return nil
}

// Build a private copy through Xray's own parser. A separate handler gets a
// separate XHTTP client pool. Keep the original rotation settings. Concurrency
// and connection limits are mutually exclusive in XMUX.
func poolConfig(tag string, raw []byte, mobile bool) *core.OutboundHandlerConfig {
	var out conf.OutboundDetourConfig
	if json.Unmarshal(raw, &out) != nil || out.Tag != tag || out.Protocol != "vless" ||
		out.LegacyMux != nil || out.Settings == nil {
		return nil
	}
	var account conf.VLessOutboundConfig
	if json.Unmarshal(*out.Settings, &account) != nil || account.Address.Address == nil ||
		account.Encryption != "none" || account.Flow != "" || account.Reverse != nil || account.Testpre != 0 {
		return nil
	}
	stream := out.StreamSetting
	if stream == nil || stream.Network == nil || *stream.Network != "xhttp" ||
		stream.Method != nil || stream.Security != "reality" || stream.REALITYSettings == nil {
		return nil
	}
	x := stream.XHTTPSettings
	if x == nil || x.Extra != nil || x.DownloadSettings != nil ||
		(x.Mode != "" && x.Mode != "auto" && x.Mode != "stream-one") {
		return nil
	}
	x.Xmux.MaxConcurrency = conf.Int32Range{}
	x.Xmux.MaxConnections = conf.Int32Range{From: 1, To: 1}
	// Bound an unacknowledged upload on a dead mobile TCP path. The kernel
	// leaves idle connections alone. Keep explicit socket settings and the
	// original fallback handler unchanged.
	if mobile {
		if stream.SocketSettings == nil {
			stream.SocketSettings = &conf.SocketConfig{}
		}
		if stream.SocketSettings.TCPUserTimeout == 0 {
			stream.SocketSettings.TCPUserTimeout = 12000
		}
	}
	cfg, err := out.Build()
	if err != nil {
		return nil
	}
	return cfg
}

type handler struct {
	outbound.Handler // The unmodified, ordinary Xray handler for fallback.
	scheduler
	members [poolCount]outbound.Handler
	bond    *bonding
	pace    *pacer
}

// Xray creates network connections lazily on Dispatch. Private handlers use
// the same tag and counters but are never registered as extra server choices.
func (h *handler) prepare(inst *core.Instance, config *core.OutboundHandlerConfig, counters *stats.Instance) bool {
	for i := range h.members {
		member, err := proxyman.NewHandler(inst.Ctx, config, inst.Policy, inst.Stats, core.NewOutboundProxy)
		if err != nil {
			return false
		}
		h.members[i] = member
	}
	return h.register(counters, config.Tag)
}

func (h *handler) Start() error {
	if err := h.Handler.Start(); err != nil {
		return err
	}
	for _, member := range h.members {
		if err := member.Start(); err != nil {
			h.useStandard()
			break
		}
	}
	return nil
}

func (h *handler) closePools() error {
	var err error
	for _, member := range h.members {
		if member != nil {
			err = errors.Join(err, member.Close())
		}
	}
	return err
}

func (h *handler) Close() error {
	return errors.Join(h.closePools(), h.Handler.Close())
}
