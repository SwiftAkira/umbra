package clientcore

import (
	"context"
	"encoding/json"
	"errors"
	"net/netip"
	"strings"

	"github.com/xtls/xray-core/app/outbound"
	"github.com/xtls/xray-core/app/stats"
	"github.com/xtls/xray-core/common/buf"
	"github.com/xtls/xray-core/common/session"
	"github.com/xtls/xray-core/core"
)

const KeptCounter = "umbra>>>keptDestinations"

// Xray's routeOnly option affects the whole inbound. Apply its equivalent
// after routing, before any adaptive, priority or bonding handler sees the
// target. Direct, DNS and blocked traffic never pass through this wrapper.
type destinationHandler struct {
	outbound.Handler
	domains map[string]bool
	count   stats.Counter
}

func installDestinations(inst *core.Instance, raw []byte) error {
	var opts struct {
		Domains []string `json:"umbraKeepDestination"`
	}
	if json.Unmarshal(raw, &opts) != nil || len(opts.Domains) == 0 {
		return nil
	}
	if inst.Stats == nil || inst.Outbound == nil {
		return errors.New("destination test requires routing and stats")
	}
	domains := make(map[string]bool, len(opts.Domains))
	for _, name := range opts.Domains {
		domains[name] = true
	}
	count, err := inst.Stats.RegisterCounter(KeptCounter)
	if err != nil {
		return err
	}
	m := inst.Outbound
	ctx := context.Background()
	for _, original := range m.ListHandlers(ctx) {
		if !strings.HasPrefix(original.Tag(), "proxy-") {
			continue
		}
		// Before Start, transfer ownership without closing the underlying handler.
		m.RemoveHandlerIfCurrent(original)
		if err := m.AddHandler(ctx, &destinationHandler{original, domains, count}); err != nil {
			_ = original.Close()
			return err
		}
	}
	return nil
}

func (h *destinationHandler) Dispatch(ctx context.Context, link *buf.Link) {
	in := session.InboundFromContext(ctx)
	path := session.OutboundsFromContext(ctx)
	if in != nil && in.Tag == "tun-in" && len(path) == 1 && h.keep(path[0]) {
		h.count.Add(1)
	}
	h.Handler.Dispatch(ctx, link)
}

var (
	carrierNAT = netip.MustParsePrefix("100.64.0.0/10")
	benchmark  = netip.MustParsePrefix("198.18.0.0/15")
)

func (h *destinationHandler) keep(ob *session.Outbound) bool {
	original, target := ob.OriginalTarget, ob.Target
	if original.Address == nil || !original.Address.Family().IsIP() ||
		target.Address == nil || !target.Address.Family().IsDomain() ||
		target.Network != original.Network || target.Port != original.Port || target.Port == 53 {
		return false
	}
	addr, ok := netip.AddrFromSlice(original.Address.IP())
	addr = addr.Unmap()
	if !ok || !addr.IsGlobalUnicast() || addr.IsPrivate() || carrierNAT.Contains(addr) || benchmark.Contains(addr) {
		return false
	}
	name := strings.TrimSuffix(strings.ToLower(target.Address.Domain()), ".")
	for name != "" {
		if h.domains[name] {
			ob.RouteTarget, ob.Target = target, original
			return true
		}
		_, name, _ = strings.Cut(name, ".")
	}
	return false
}
