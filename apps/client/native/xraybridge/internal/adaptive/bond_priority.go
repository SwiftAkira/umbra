package adaptive

import "time"

// Owned by the stripe loop for a single transfer. UB01 sends cumulative
// acknowledgements over rotating return lanes. Track which lane *sent* each
// frame. A completion time includes return-path delay and is only a hint.
type bondSchedule struct {
	flight [window]struct {
		lane  int
		bytes int
		at    time.Time
	}
	queued [laneCount]int
	delay  [laneCount]time.Duration
	cursor int
}

// Keep short exchanges together on lane zero. Start sustained traffic on
// the other two, bringing zero back into rotation with a deeper queue or a
// lost lane. Prefer lanes with less outstanding work and faster completions.
func (s *bondSchedule) choose(bulk bool, skip [laneCount]bool) int {
	if !bulk && !skip[0] {
		return 0
	}
	if !skip[1] && !skip[2] && s.queued[1]+s.queued[2] < 4*chunk {
		skip[0] = true
	}
	best := -1
	var lowest int64
	for n := range laneCount {
		i := (s.cursor + n) % laneCount
		if skip[i] {
			continue
		}
		d := s.delay[i]
		if d == 0 {
			d = 100 * time.Millisecond
		}
		score := int64(s.queued[i]+chunk) * int64(d/time.Microsecond)
		if best < 0 || score < lowest {
			best, lowest = i, score
		}
	}
	if best >= 0 {
		s.cursor = (best + 1) % laneCount
	}
	return best
}

func (s *bondSchedule) sent(seq uint32, lane, size int, now time.Time) {
	f := &s.flight[seq%window]
	s.queued[f.lane] -= f.bytes
	f.lane, f.bytes, f.at = lane, size, now
	s.queued[lane] += size
}

func (s *bondSchedule) complete(seq uint32, single bool, now time.Time) {
	f := &s.flight[seq%window]
	i := f.lane
	s.queued[i] -= f.bytes
	f.bytes = 0
	// A batch may have waited behind a gap. Never time a retransmission.
	if !single || f.at.IsZero() {
		return
	}
	elapsed := min(2*time.Second, max(time.Millisecond, now.Sub(f.at)))
	if s.delay[i] == 0 {
		s.delay[i] = elapsed
	} else {
		s.delay[i] += (elapsed - s.delay[i]) / 8
	}
}

// Aim for at most about 10 ms of bulk data per turn, with a 4 KiB floor.
// Eight simultaneous 16 KiB reservations at the starting rate would exceed
// the pacer's 250 ms queue bound. Larger frames keep the 32-frame window
// useful on fast paths.
func (p *pacer) bondQuantum() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.rate < 819200 {
		return 4096
	}
	if p.rate < 1638400 {
		return 8192
	}
	return chunk
}
