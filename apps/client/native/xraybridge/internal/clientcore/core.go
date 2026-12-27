// Package clientcore provides the same pinned Xray setup for the mobile
// bridge and the macOS sidecar. Neither the engine nor the server is forked.
package clientcore

import (
	"bytes"
	"fmt"

	"github.com/swiftakira/umbra/xraybridge/internal/adaptive"
	"github.com/xtls/xray-core/core"

	// Register all the protocols, transports, inbounds and JSON loader.
	_ "github.com/xtls/xray-core/main/distro/all"
	_ "github.com/xtls/xray-core/proxy/hysteria"
	_ "github.com/xtls/xray-core/proxy/tun"
	_ "github.com/xtls/xray-core/transport/internet/hysteria"
)

func New(raw []byte) (*core.Instance, error) {
	config, err := core.LoadConfig("json", bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("invalid config: %w", err)
	}
	inst, err := core.New(config)
	if err != nil {
		return nil, fmt.Errorf("failed to create core: %w", err)
	}
	if err := adaptive.Install(inst, raw); err != nil {
		_ = inst.Close()
		return nil, err
	}
	if err := installDestinations(inst, raw); err != nil {
		_ = inst.Close()
		return nil, err
	}
	return inst, nil
}
