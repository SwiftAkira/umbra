package xraybridge

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/swiftakira/umbra/xraybridge/internal/clientcore"
)

func TestDestinationCounter(t *testing.T) {
	for _, enable := range []bool{true, false} {
		config := testConfig(freePort(t))
		if enable {
			config = strings.Replace(config, "{", `{"umbraKeepDestination":["tiktok.com"],`, 1)
		}
		if err := Start(config, t.TempDir(), -1, nil); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { Stop() })
		check := func(want int64) {
			raw := QueryMetrics()
			var doc metricsDoc
			if err := json.Unmarshal([]byte(raw), &doc); err != nil {
				t.Fatal(err)
			}
			got := doc.Stats.KeptDestinations
			if (enable && (got == nil || *got != want)) || (!enable && got != nil) || strings.Contains(raw, "tiktok.com") {
				t.Fatalf("enable=%v want=%d got %s", enable, want, raw)
			}
		}
		check(0)
		if enable {
			current().Stats.GetCounter(clientcore.KeptCounter).Add(3)
			check(3)
		}
		Stop()
	}
}
