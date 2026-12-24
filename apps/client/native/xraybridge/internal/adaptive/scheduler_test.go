package adaptive

import (
	"sync"
	"testing"
	"time"
)

func TestScaleWithDemand(t *testing.T) {
	var s scheduler
	now := time.Now()
	for range 10 {
		i := s.acquire(now, true, false)
		if i != 0 {
			t.Fatalf("sequential traffic opened pool %d", i)
		}
		s.response(i, now, time.Millisecond)
	}
	for i := range sharedPools {
		if got := s.acquire(now, true, false); got != i {
			t.Fatalf("overlapping stream %d went to %d", i, got)
		}
	}
	s.busy(0, now, 0)
	if i := s.acquire(now, true, false); i != reserve {
		t.Fatalf("isolated request under load went to %d", i)
	}
	if i := s.acquire(now, true, false); i == reserve || i == 0 {
		t.Fatalf("follow-up burst sent to busy or reserved pool %d", i)
	}
	if i := s.acquire(now, false, true); i != reserve {
		t.Fatalf("DNS did not get priority, got %d", i)
	}
	now = now.Add(burstWindow)
	if i := s.acquire(now, false, false); i == reserve {
		t.Fatal("general UDP should avoid the reserve")
	}
	s.busy(reserve, now, 0)
	if i := s.acquire(now, true, false); i == reserve {
		t.Fatal("misclassified large transfer kept attracting new streams")
	}
	if i := s.acquire(now.Add(busyWindow), true, false); i != 0 {
		t.Fatal("idle long-lived streams kept extra pools in use")
	}
}

func TestUploadBufferAndUnansweredStarts(t *testing.T) {
	var s scheduler
	now := time.Now()
	s.busy(0, now, 16)                 // 1 MiB accepted by Xray well before delivery
	s.busy(0, now.Add(time.Second), 0) // a reply mustn't shorten that estimate
	if got := s.acquire(now.Add(6*time.Second), true, false); got != reserve {
		t.Fatal("gave up on an upload while it could still be queued")
	}
	s.busy(0, now.Add(7*time.Second), 1024)
	after := now.Add(7*time.Second + maxBusyWindow)
	if got := s.acquire(after, true, false); got != 0 {
		t.Fatal("upload protection should expire")
	}
	if got := s.acquire(after.Add(10*time.Second), true, false); got != 1 {
		t.Fatal("a stalled connection became the first choice")
	}
}

func TestHealthIsIndependentAndTemporary(t *testing.T) {
	var s scheduler
	now := time.Now()
	fail := func() int {
		i := s.acquire(now, true, false)
		s.unanswered(i, now, true)
		return i
	}
	if fail() != 0 || fail() != 0 || fail() != 1 {
		t.Fatal("two consecutive early errors should sideline one pool")
	}
	s.response(s.acquire(now, true, false), now, time.Millisecond)
	now = now.Add(cooldown)
	if fail() != 0 {
		t.Fatal("cooled pool never rejoined")
	}
	s.response(s.acquire(now, true, false), now, time.Second)
	if fail() != 0 || fail() != 0 || fail() != 1 || fail() != 1 {
		t.Fatal("a response should reset an isolated failure")
	}
	if i := s.acquire(now.Add(time.Hour), true, true); i != standard {
		t.Fatal("repeated pool failures should use stock Xray for this session")
	}
	var next scheduler
	if next.acquire(now, true, false) != 0 {
		t.Fatal("fallback leaked to a different connection")
	}
}

func TestSlowReserve(t *testing.T) {
	var s scheduler
	now := time.Now()
	observe := func(now time.Time, delay time.Duration) {
		s.busy(0, now, 0)
		i := s.acquire(now, true, true)
		if i != reserve {
			t.Fatalf("healthy reserve not selected, got %d", i)
		}
		s.response(i, now.Add(delay), delay)
	}
	for _, d := range []time.Duration{3 * time.Second, 5 * time.Second, 400 * time.Millisecond, 3 * time.Second, 4 * time.Second} {
		observe(now, d)
		now = now.Add(d)
	}
	if s.fallback {
		t.Fatal("a good response should reset the slow streak")
	}
	observe(now.Add(time.Minute), 3*time.Second)
	s.response(s.acquire(now.Add(time.Minute), false, false), now.Add(time.Minute), 30*time.Second)
	if s.fallback {
		t.Fatal("stale samples or slow bulk responses tripped the reserve")
	}
	observe(now.Add(time.Minute+3*time.Second), 3*time.Second)
	observe(now.Add(time.Minute+7*time.Second), 4*time.Second)
	if !s.fallback {
		t.Fatal("sustained slow responses did not switch back")
	}
}

func TestConcurrentScheduling(t *testing.T) {
	var s scheduler
	var wg sync.WaitGroup
	for range 32 {
		wg.Go(func() {
			for range 100 {
				i := s.acquire(time.Now(), true, false)
				if i < 0 || i >= poolCount {
					t.Errorf("unexpected pool %d", i)
					return
				}
				s.busy(i, time.Now(), 1)
				s.response(i, time.Now(), 120*time.Millisecond)
			}
		})
	}
	wg.Wait()
	for _, p := range s.pools {
		if p.pending != 0 {
			t.Fatalf("leaked %d stream(s)", p.pending)
		}
	}
}

func TestMobileSilentStall(t *testing.T) {
	now := time.Now()
	s := scheduler{mobile: true}
	for i := range sharedPools {
		if s.acquire(now, true, false) != i {
			t.Fatal("did not spread pending starts")
		}
	}
	// Overlapping starts must not keep delaying detection.
	s.acquire(now.Add(time.Second), true, false)
	now = now.Add(stallWindow)
	if s.acquire(now, true, false) != reserve {
		t.Fatal("failed to use independent reserve")
	}
	if s.acquire(now.Add(stallWindow), true, false) != standard || s.fallback {
		t.Fatal("all paths stalled: use standard for this request only")
	}
	s.response(0, now.Add(stallWindow), time.Second)
	if s.acquire(now.Add(stallWindow), true, false) != 0 {
		t.Fatal("pool did not recover on first reply")
	}
	if s.acquire(now.Add(cooldown), true, false) == standard {
		t.Fatal("a silent application excluded a pool indefinitely")
	}
}

func TestMobileFallbackRecovery(t *testing.T) {
	now := time.Now()
	s := scheduler{mobile: true, counts: &counters{shared: &testCounter{}, cooldowns: &testCounter{}, fallback: &testCounter{}}}
	for range 4 {
		i := s.acquire(now, true, false)
		s.unanswered(i, now, true)
	}
	if s.acquire(now.Add(mobileRetry-time.Millisecond), true, false) != standard || s.counts.fallback.Value() != 1 {
		t.Fatal("did not respect cooldown")
	}
	if s.acquire(now.Add(mobileRetry), true, false) != 0 || s.counts.fallback.Value() != 0 {
		t.Fatal("did not recover automatically")
	}
	broken := scheduler{mobile: true}
	broken.useStandard()
	if broken.acquire(now.Add(time.Hour), true, false) != standard {
		t.Fatal("retried an unavailable handler")
	}
}

func TestAndroidEarlyReserve(t *testing.T) {
	now := time.Now()
	loaded := func() *scheduler {
		s := &scheduler{mobile: true}
		for range sharedPools {
			s.acquire(now, true, false)
		}
		return s
	}
	for _, tc := range []struct {
		name    string
		age     time.Duration
		prepare func(*scheduler)
		want    bool
	}{
		{"healthy burst", 199 * time.Millisecond, nil, false},
		{"cold", 200 * time.Millisecond, nil, true},
		{"warm", 0, func(s *scheduler) { s.pools[reserve].lastReply = now.Add(-time.Second) }, true},
		{"expired", 0, func(s *scheduler) { s.pools[reserve].lastReply = now.Add(-30 * time.Second) }, false},
		{"desktop", time.Second, func(s *scheduler) { s.mobile = false }, false},
		{"shared reply", time.Second, func(s *scheduler) { s.response(1, now, time.Millisecond) }, false},
		{"busy spare", time.Second, func(s *scheduler) { s.busy(reserve, now, 0) }, false},
		{"waiting spare", time.Second, func(s *scheduler) { s.pools[reserve].pending = 1; s.pools[reserve].waitingSince = now }, false},
		{"cooling spare", time.Second, func(s *scheduler) { s.pools[reserve].avoidUntil = now.Add(cooldown) }, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			s := loaded()
			if tc.prepare != nil {
				tc.prepare(s)
			}
			got := s.acquire(now.Add(tc.age), true, false)
			if got == standard || (got == reserve) != tc.want {
				t.Fatalf("selected pool %d, want reserve %t", got, tc.want)
			}
		})
	}
	s := loaded()
	if s.acquire(now.Add(reserveDelay), false, false) == reserve {
		t.Fatal("general UDP used the spare")
	}
	if s.acquire(now.Add(reserveDelay), false, true) != reserve {
		t.Fatal("proxied DNS could not use the spare")
	}
	s.response(reserve, now.Add(reserveDelay), time.Millisecond)
	if s.acquire(now.Add(reserveDelay), true, false) != reserve {
		t.Fatal("recent reply should allow immediate reuse")
	}
	s.unanswered(reserve, now.Add(reserveDelay), true)
	if !s.pools[reserve].lastReply.IsZero() {
		t.Fatal("failed spare still marked warm")
	}
}
