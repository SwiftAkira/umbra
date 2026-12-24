package adaptive

import "github.com/xtls/xray-core/app/stats"

// These numeric counters travel over the existing local metrics path.
// They describe scheduling decisions, never destinations or packet contents.
type counters struct {
	shared, reserved, cooldowns, fallback stats.Counter
	paced, cuts                           stats.Counter
	bonded, misses, drops                 stats.Counter
}

func (s *handler) register(m *stats.Instance, tag string) bool {
	c := &counters{}
	var registered []string
	for key, dst := range map[string]*stats.Counter{
		"shared": &c.shared, "reserved": &c.reserved, "cooldowns": &c.cooldowns, "fallback": &c.fallback,
		"paced": &c.paced, "cuts": &c.cuts,
		"bonded": &c.bonded, "misses": &c.misses, "drops": &c.drops,
	} {
		if s.pace == nil && (key == "paced" || key == "cuts") {
			continue
		}
		if s.bond == nil && (key == "bonded" || key == "misses" || key == "drops") {
			continue
		}
		name := "adaptive>>>" + tag + ">>>streams>>>" + key
		counter, err := m.RegisterCounter(name)
		if err != nil || counter == nil {
			for _, name := range registered {
				_ = m.UnregisterCounter(name)
			}
			return false
		}
		registered = append(registered, name)
		*dst = counter
	}
	s.counts = c
	if s.pace != nil {
		s.pace.counts = c
	}
	return true
}

// Called with the scheduler locked, or before the handler has started.
func (s *scheduler) useStandard() {
	s.fallback = true
	if s.counts != nil {
		s.counts.fallback.Set(1)
	}
}
