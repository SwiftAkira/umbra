package adaptive

import (
	"context"
	"io"
	"sync/atomic"
	"testing"
	"time"

	"github.com/xtls/xray-core/common"
	"github.com/xtls/xray-core/common/buf"
	"github.com/xtls/xray-core/common/pipe"
)

type testCounter struct{ atomic.Int64 }

func (c *testCounter) Value() int64      { return c.Load() }
func (c *testCounter) Set(v int64) int64 { return c.Swap(v) }

func TestBondUnavailableDoesNotConsumeOrRetry(t *testing.T) {
	var calls int
	input := &buf.Link{Reader: &timedPipe{t: t}}
	h := &handler{bond: &bonding{}, Handler: stub{dispatch: func(_ context.Context, l *buf.Link) {
		if l != input {
			t.Error("original link replaced")
		}
		calls++
	}}}
	h.counts = &counters{misses: &testCounter{}}
	for i := range laneCount {
		h.members[i] = stub{dispatch: func(_ context.Context, l *buf.Link) {
			common.Close(l.Writer)
		}}
	}
	for range 4 {
		h.Dispatch(streamContext(t), input)
	}
	if calls != 4 || h.counts.misses.Value() != 1 {
		t.Fatalf("%d fallbacks, %d failed probes", calls, h.counts.misses.Value())
	}
}

func TestBondReordersAndDeduplicatesAfterLoss(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	var lanes [laneCount]*pipe.Writer
	for i := range lanes {
		_, lanes[i] = pipe.New()
	}
	source, up := pipe.New()
	out, sink := pipe.New()
	up.Close()
	h := &handler{}
	h.counts = &counters{drops: &testCounter{}}
	events := make(chan laneEvent, 8)
	for _, e := range []laneEvent{
		{lane: 1, seq: 1, size: 1, data: []byte("b")},
		{lane: 0, lost: true},
		{lane: 2, seq: 0, size: 1, data: []byte("a")},
		{lane: 1, seq: 0, size: 1, data: []byte("a")},
		{lane: 1, seq: 2},
	} {
		events <- e
	}
	go h.stripe(ctx, &buf.Link{Reader: source, Writer: sink}, lanes, events, []byte("dest"))
	stop := context.AfterFunc(ctx, func() { out.Interrupt() })
	defer stop()
	got, err := io.ReadAll(&buf.BufferedReader{Reader: out})
	if err != nil || string(got) != "ab" || h.counts.drops.Value() != 1 {
		t.Fatalf("output %q, err %v", got, err)
	}
}

func TestBondLimits(t *testing.T) {
	b := new(bonding)
	if !b.begin(time.Now()) || b.begin(time.Now()) {
		t.Fatal("only one unverified session allowed")
	}
	h := &handler{bond: b}
	h.counts = &counters{misses: &testCounter{}}
	h.joinResult(true, time.Now())
	for range 7 {
		if !b.begin(time.Now()) {
			t.Fatal("unexpected refusal")
		}
	}
	if b.begin(time.Now()) {
		t.Fatal("unbounded session count")
	}
	b.finish()
	if !b.begin(time.Now()) {
		t.Fatal("leaked slot")
	}
}

func TestAndroidBondRejoin(t *testing.T) {
	now := time.Now()
	h := &handler{bond: &bonding{}}
	h.mobile = true
	h.counts = &counters{misses: &testCounter{}}
	b := h.bond
	h.joinResult(true, now)
	h.joinResult(false, now)
	h.joinResult(true, now.Add(time.Second)) // late success from the old batch
	if b.begin(now.Add(mobileRetry-time.Millisecond)) || h.counts.misses.Value() != 1 {
		t.Fatal("retried too early")
	}
	now = now.Add(mobileRetry)
	if !b.begin(now) || b.begin(now) {
		t.Fatal("expected just one relay retry")
	}
	h.joinResult(true, now)
	b.finish()
	if !b.verified || h.counts.misses.Value() != 0 {
		t.Fatal("failed to restore bonding")
	}
	h.joinResult(false, now)
	now = now.Add(mobileRetry)
	if !b.begin(now) {
		t.Fatal("missing retry")
	}
	h.joinResult(false, now)
	b.finish()
	if b.begin(now.Add(time.Hour)) {
		t.Fatal("repeated retries of an unavailable relay")
	}
}
