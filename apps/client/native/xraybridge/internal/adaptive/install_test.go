package adaptive

import (
	"encoding/json"
	"os"
	"testing"

	"github.com/xtls/xray-core/app/proxyman"
	"github.com/xtls/xray-core/transport/internet/splithttp"
)

// Exercise the very same mixed-server config checked by the TypeScript
// builder and the privileged macOS helper. This test never starts a listener.
func TestPoolConfigMatchesApp(t *testing.T) {
	raw, err := os.ReadFile("../../../../tauri-plugin-vpn/src/desktop/fixtures/built-configs.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Config struct {
			Tags      []string          `json:"umbraAdaptive"`
			Outbounds []json.RawMessage `json:"outbounds"`
		}
	}
	if err := json.Unmarshal(raw, &cases); err != nil {
		t.Fatal(err)
	}
	for _, c := range cases {
		if len(c.Config.Tags) == 0 {
			continue
		}
		if len(c.Config.Tags) != 1 || c.Config.Tags[0] != "proxy-1" {
			t.Fatal("expected only the standard Stealth+ profile")
		}
		for _, raw := range c.Config.Outbounds {
			var out struct{ Tag string }
			if err := json.Unmarshal(raw, &out); err != nil {
				t.Fatal(err)
			}
			cfg := poolConfig(out.Tag, raw, false)
			if out.Tag != "proxy-1" {
				if cfg != nil {
					t.Fatalf("would replace %s", out.Tag)
				}
				continue
			}
			if cfg == nil || cfg.Tag != out.Tag || poolConfig("proxy-0", raw, false) != nil {
				t.Fatal("eligible route or tag mismatch")
			}
			msg, err := cfg.SenderSettings.GetInstance()
			if err != nil {
				t.Fatal(err)
			}
			settings := msg.(*proxyman.SenderConfig).StreamSettings
			if settings.SocketSettings.GetTcpUserTimeout() != 0 {
				t.Fatal("desktop socket options changed")
			}
			mobile := poolConfig(out.Tag, raw, true)
			if mobile == nil {
				t.Fatal("missing Android handler")
			}
			android, err := mobile.SenderSettings.GetInstance()
			if err != nil {
				t.Fatal(err)
			}
			opts := android.(*proxyman.SenderConfig).StreamSettings.SocketSettings
			if opts.GetDomainStrategy() != settings.SocketSettings.GetDomainStrategy() {
				t.Fatal("lost DNS settings")
			}
			if opts.GetTcpUserTimeout() != 12000 {
				t.Fatal("Android pool missing unacknowledged TCP timeout")
			}
			transport := settings.TransportSettings[0]
			msg, err = transport.Settings.GetInstance()
			if err != nil {
				t.Fatal(err)
			}
			mux := msg.(*splithttp.Config).Xmux
			if mux.MaxConnections.From != 1 || mux.MaxConnections.To != 1 || mux.MaxConcurrency.To != 0 ||
				mux.CMaxReuseTimes.From != 64 || mux.HMaxRequestTimes.To != 900 || mux.HMaxReusableSecs.From != 300 {
				t.Fatalf("pool lost its limit or rotation settings: %v", mux)
			}
		}
		return
	}
	t.Fatal("missing adaptive fixture")
}
