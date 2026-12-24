package adaptive

import (
	"context"
	"sync"
	"time"

	"github.com/xtls/xray-core/common/buf"
)

// One shared send clock per selected outbound. A new upload gets a short
// unpaced burst. Sustained senders take turns in small quanta. The scheduler
// can give subsequent streams a separate pool without migrating a live TCP flow.
const (
	burstBytes = 32 << 10
	startRate  = 400000 // bytes/second
	minRate    = 350000
	maxRate    = 125000000
	interval   = 200 * time.Millisecond
)

type pacer struct {
	mu                          sync.Mutex
	rate                        int64
	next, last, changed, baseAt time.Time
	floor                       time.Duration
	counts                      *counters
}

func (p *pacer) busy(now time.Time) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	return now.Sub(p.last) < time.Second
}

func (p *pacer) observe(now time.Time, rtt time.Duration) {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.floor == 0 || rtt < p.floor || now.Sub(p.baseAt) > time.Minute {
		p.floor, p.baseAt = rtt, now
	}
	p.adjust(now, rtt-p.floor)
}

// Ignore a single slow site by using changes relative to each stream's own
// baseline and limiting feedback to one decision per interval. A slow path
// can still be caused by something other than congestion. Bound the penalty.
func (p *pacer) adjust(now time.Time, extra time.Duration) {
	if now.Sub(p.last) > time.Second || now.Sub(p.changed) < interval {
		return
	}
	p.changed = now
	if extra > 12*time.Millisecond {
		old := p.rate
		p.rate = max(minRate, p.rate*7/10)
		if p.counts != nil && old > p.rate {
			p.counts.cuts.Add(1)
		}
	} else if extra <= 5*time.Millisecond {
		p.rate = min(maxRate, p.rate+max(50000, p.rate/5))
	}
}
func (p *pacer) reserve(now time.Time, n int32) time.Duration {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.rate == 0 || now.Sub(p.last) > 2*time.Second {
		p.rate, p.changed = startRate, now
	} else if now.Sub(p.changed) > time.Second {
		// With no reliable delay signal, progressively return control to TCP.
		p.rate = min(maxRate, p.rate*2)
		p.changed = now
	}
	p.last = now
	// Never queue unbounded time behind many simultaneous writers.
	wait := min(250*time.Millisecond, max(0, p.next.Sub(now)))
	p.next = now.Add(wait + time.Duration(n)*time.Second/time.Duration(p.rate))
	if p.counts != nil {
		p.counts.paced.Add(int64(n))
	}
	return wait
}

func (p *pacer) wait(ctx context.Context, n int32) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if delay := p.reserve(time.Now(), n); delay > 0 {
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
		}
	}
	return nil
}

// Only timings and lengths. A single small write then a reply on an already
// warm stream is an additional delay signal when the network hides TCP RTT.
type burst struct {
	mu          sync.Mutex
	p           *pacer
	start, last time.Time
	sent        int64
	pending     bool
	warm        bool
	floor       time.Duration
}

func (b *burst) upload(now time.Time, n int32) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if now.Sub(b.last) > 350*time.Millisecond {
		b.sent = 0
	}
	b.sent += int64(n)
	b.last = now
	if !b.pending {
		b.start = now
	}
	b.pending = true
	return b.sent > burstBytes
}
func (b *burst) reply(now time.Time) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !b.pending {
		return
	}
	b.pending = false
	d := now.Sub(b.start)
	if !b.warm || b.sent > 8192 || d <= 0 || d > 2*time.Second {
		b.warm = true
		return
	}
	if b.floor == 0 || d < b.floor {
		b.floor = d
		return
	}
	if d-b.floor > 12*time.Millisecond || d-b.floor <= 5*time.Millisecond {
		b.p.mu.Lock()
		b.p.adjust(now, d-b.floor)
		b.p.mu.Unlock()
	}
}

// Xray owns each returned buffer. Only the unsent remainder belongs to us.
// Dispatch may finish while a read is outstanding, so protect cleanup and
// cancel a pacing wait independently of the underlying pipe.
type pacedReader struct {
	*meterReader
	ctx    context.Context
	mu     sync.Mutex
	rest   buf.MultiBuffer
	end    error
	closed bool
	bulk   bool
}

func (r *pacedReader) release() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.closed = true
	r.rest = buf.ReleaseMulti(r.rest)
}
func (r *pacedReader) ReadMultiBuffer() (buf.MultiBuffer, error) { return r.read(nil) }
func (r *pacedReader) read(fetch func() (buf.MultiBuffer, error)) (buf.MultiBuffer, error) {
	r.mu.Lock()
	if r.closed {
		r.mu.Unlock()
		return nil, context.Canceled
	}
	if len(r.rest) == 0 {
		r.mu.Unlock()
		if fetch == nil {
			fetch = r.Reader.ReadMultiBuffer
		}
		b, e := fetch()
		if len(b) == 0 {
			return b, e
		}
		r.mu.Lock()
		if r.closed {
			r.mu.Unlock()
			buf.ReleaseMulti(b)
			return nil, context.Canceled
		}
		r.rest, r.end = b, e
		r.bulk = r.signal.upload(time.Now(), b.Len())
	}
	b, e := r.rest, r.end
	if r.bulk {
		r.rest, b = buf.SplitSize(b, 4096)
		if len(r.rest) > 0 {
			e = nil
		}
	} else {
		r.rest = nil
	}
	r.mu.Unlock()
	if r.bulk {
		if err := r.signal.p.wait(r.ctx, b.Len()); err != nil {
			buf.ReleaseMulti(b)
			return nil, err
		}
	}
	r.transferred(b.Len(), false)
	return b, e
}

type pacedTimeout struct {
	*pacedReader
	timed buf.TimeoutReader
}

func (r *pacedTimeout) ReadMultiBufferTimeout(d time.Duration) (buf.MultiBuffer, error) {
	return r.read(func() (buf.MultiBuffer, error) { return r.timed.ReadMultiBufferTimeout(d) })
}
