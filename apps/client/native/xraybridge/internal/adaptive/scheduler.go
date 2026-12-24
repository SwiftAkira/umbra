// Package adaptive schedules new Stealth+ streams after Xray has picked a
// server. It never moves, splits or retries an existing stream.
package adaptive

import (
	"sync"
	"time"
)

const (
	sharedPools = 3
	reserve     = sharedPools
	poolCount   = sharedPools + 1
	standard    = -1

	// These are deliberately conservative starting points for the experiment.
	// An idle, long-lived stream alone shouldn't keep opening new connections.
	bulkBytes     = 64 << 10
	busyWindow    = 2 * time.Second
	maxBusyWindow = 10 * time.Second
	uploadDrain   = 500 * time.Millisecond // time per buffered 64 KiB at about 1 Mbit/s
	burstWindow   = 400 * time.Millisecond
	mobileRetry   = 30 * time.Second
	reserveDelay  = 200 * time.Millisecond
	warmWindow    = 30 * time.Second
	stallWindow   = 2 * time.Second
	cooldown      = 20 * time.Second
	slowResponse  = 2500 * time.Millisecond
)

type pool struct {
	open                    int
	pending                 int // waiting for first response, not open keep-alives
	started, busyUntil      time.Time
	waitingSince, lastReply time.Time
	failed, avoidUntil      time.Time
}

// All decisions are local to one outbound and one VPN session. No timers,
// polling, probe requests, host names or application identifiers.
type scheduler struct {
	mu        sync.Mutex
	spread    bool
	mobile    bool
	retryAt   time.Time
	pools     [poolCount]pool
	slow      int
	slowSince time.Time
	fallback  bool
	counts    *counters
}

// Called with mu held. Only traffic failures can re-arm the pools.
// A handler that failed to start must never be selected.
func (s *scheduler) onFallback(now time.Time) bool {
	if s.fallback && !s.retryAt.IsZero() && !now.Before(s.retryAt) {
		s.fallback = false
		s.retryAt = time.Time{}
		s.slow = 0
		if s.counts != nil {
			s.counts.fallback.Set(0)
		}
	}
	return s.fallback
}

func (s *scheduler) pause(now time.Time) {
	if !s.fallback && s.mobile {
		s.retryAt = now.Add(mobileRetry)
	}
	s.useStandard()
}

// A backlog of unanswered starts can also mean a silent handover stall.
// A first reply resets the clock. A new start on a busy pool does not.
func (p *pool) stalled(now time.Time) bool {
	age := now.Sub(p.waitingSince)
	return p.pending > 0 && age >= stallWindow && age < cooldown
}

func (s *scheduler) acquire(now time.Time, tcp, dns bool) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.onFallback(now) {
		return standard
	}

	// Spread overlapping starts and prefer a quiet pool over one moving data.
	// Ties go to the first pool, so a series of small requests reuses it.
	best, bestLoad := standard, 0
	underLoad, stalled := false, false
	allWaiting := true
	var oldest time.Duration
	for i := range sharedPools {
		p := &s.pools[i]
		if now.Before(p.avoidUntil) {
			continue
		}
		if p.pending == 0 {
			allWaiting = false
		} else {
			oldest = max(oldest, now.Sub(p.waitingSince))
		}
		if s.mobile && p.stalled(now) {
			stalled = true
			continue
		}
		load := p.pending
		// Spread concurrent streams before the first bulk write. Reuse pool zero when idle.
		if s.spread {
			load += min(3, p.open)
		}
		if now.Before(p.busyUntil) {
			underLoad = true
			load += 4 // prefer the quiet pool up to four outstanding starts
		}
		if best == standard || load < bestLoad {
			best, bestLoad = i, load
		}
	}

	// When every available pool has unanswered starts, an idle Android
	// reserve can help before declaring a stall. Allow a normal burst to
	// settle before paying for a cold handshake. Never queue or replay a request.
	r := &s.pools[reserve]
	warm := !r.lastReply.IsZero() && now.Sub(r.lastReply) < warmWindow
	early := s.mobile && allWaiting && r.pending == 0 && (tcp || dns) &&
		(warm || oldest >= reserveDelay)
	// Keep the existing burst guard for bulk traffic and sustained stalls.
	normal := (underLoad || stalled && best == standard) &&
		(dns || (tcp && now.Sub(r.started) >= burstWindow && r.pending < 3))
	if (early || normal) && !now.Before(r.avoidUntil) && !now.Before(r.busyUntil) &&
		(!s.mobile || !r.stalled(now)) {
		best = reserve
	}
	if best != standard {
		p := &s.pools[best]
		p.started = now
		if p.pending == 0 || now.Sub(p.waitingSince) >= cooldown {
			p.waitingSince = now
		}
		p.pending++
		if s.spread {
			p.open++
		}
		if s.counts != nil {
			if best == reserve {
				s.counts.reserved.Add(1)
			} else {
				s.counts.shared.Add(1)
			}
		}
	}
	return best
}

// Uploads can be buffered locally long before the network drains them.
// Extend protection in proportion to queued bytes, with a short hard cap.
// This is a conservative estimate, not a bandwidth limit or a timer.
func (s *scheduler) busy(i int, now time.Time, uploadedChunks int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := &s.pools[i]
	left := max(0, p.busyUntil.Sub(now)) + time.Duration(uploadedChunks)*uploadDrain
	p.busyUntil = now.Add(min(maxBusyWindow, max(busyWindow, left)))
}

// First response delay includes application time. Only trip on repeated
// slow, small requests on the reserve. One distant or slow site isn't enough.
func (s *scheduler) response(i int, now time.Time, delay time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pools[i].pending--
	s.pools[i].waitingSince = now
	s.pools[i].lastReply = now
	s.pools[i].failed = time.Time{}
	if i != reserve || delay <= 0 {
		return
	}
	if delay < slowResponse || now.Sub(s.slowSince) > 45*time.Second {
		s.slow = 0
	}
	if delay >= slowResponse {
		if s.slow == 0 {
			s.slowSince = now
		}
		s.slow++
		if s.slow >= 3 {
			s.pause(now)
		}
	}
}

// A pair of early failures temporarily sidelines one pool. If another
// follows, use the original Xray outbound until recovery.
// Xray itself discards broken HTTP/2 clients. Never replay a failed request.
func (s *scheduler) unanswered(i int, now time.Time, failed bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := &s.pools[i]
	p.pending--
	if !failed || now.Before(p.avoidUntil) {
		return
	}
	p.lastReply = time.Time{}
	if now.Sub(p.failed) > 15*time.Second {
		p.failed = now
		return
	}
	p.failed = time.Time{}
	p.avoidUntil = now.Add(cooldown)
	if s.counts != nil {
		s.counts.cooldowns.Add(1)
	}
	for j := range s.pools {
		if j != i && now.Before(s.pools[j].avoidUntil) {
			s.pause(now)
		}
	}
}
