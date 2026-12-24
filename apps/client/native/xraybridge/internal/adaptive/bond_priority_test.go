package adaptive

import (
	"bytes"
	"context"
	"io"
	"testing"
	"time"

	"github.com/xtls/xray-core/common"
	"github.com/xtls/xray-core/common/buf"
	"github.com/xtls/xray-core/common/pipe"
	"github.com/xtls/xray-core/common/session"
)

func TestCombinedLaneSelectionAndRecovery(t *testing.T) {
	var s bondSchedule
	var skip [laneCount]bool
	now := time.Now()
	if s.choose(false, skip) != 0 {
		t.Fatal("short request did not use the quiet lane")
	}
	for i := range 4 {
		j := s.choose(true, skip)
		if j != 1+i%2 {
			t.Fatalf("bulk lane %d", j)
		}
		s.sent(uint32(i), j, chunk, now)
	}
	if s.choose(true, skip) != 0 {
		t.Fatal("full queue did not use third lane")
	}
	for i := range 4 {
		s.complete(uint32(i), false, now.Add(time.Second))
	}
	if s.queued != [laneCount]int{} || s.delay != [laneCount]time.Duration{} {
		t.Fatal("batched ACK skewed lane scores")
	}
	s.sent(4, 1, chunk, now)
	s.complete(4, true, now.Add(200*time.Millisecond))
	s.sent(5, 2, chunk, now)
	s.complete(5, true, now.Add(60*time.Millisecond))
	if s.choose(true, skip) != 2 {
		t.Fatal("did not prefer faster completion")
	}
	skip[2] = true
	if s.choose(true, skip) == 2 {
		t.Fatal("picked failed lane")
	}
	s.sent(6, 2, chunk, now)
	s.sent(6, 1, chunk, time.Time{})
	s.complete(6, true, now.Add(time.Second))
	if s.queued != [laneCount]int{} || s.delay[1] != 200*time.Millisecond {
		t.Fatal("replay double counted or distorted delay")
	}
	skip[1] = true
	if s.choose(true, skip) != 0 {
		t.Fatal("did not use sole survivor")
	}
	skip[0] = true
	if s.choose(false, skip) != -1 {
		t.Fatal("no lane left")
	}
}

func TestCombinedMissingRelayRetainsPacing(t *testing.T) {
	counts := &counters{misses: &testCounter{}, paced: &testCounter{}, shared: &testCounter{}, reserved: &testCounter{}}
	h := &handler{bond: &bonding{}, pace: &pacer{counts: counts}}
	h.counts = counts
	h.spread = true
	data := bytes.Repeat([]byte("sample"), 13000)
	deliveries := 0
	for i := range h.members {
		h.members[i] = stub{dispatch: func(ctx context.Context, l *buf.Link) {
			if session.OutboundsFromContext(ctx)[0].Target.Port == 48571 {
				common.Close(l.Writer)
				return
			}
			deliveries++
			got, err := io.ReadAll(&buf.BufferedReader{Reader: l.Reader})
			if err != nil || !bytes.Equal(data, got) {
				t.Errorf("original upload changed: %d, %v", len(got), err)
			}
		}}
	}
	for range 2 {
		r, w := pipe.New()
		if err := w.WriteMultiBuffer(buf.MergeBytes(nil, data)); err != nil {
			t.Fatal(err)
		}
		w.Close()
		h.Dispatch(streamContext(t), &buf.Link{Reader: r})
	}
	if counts.misses.Value() != 1 || deliveries != 2 || counts.paced.Value() == 0 {
		t.Fatalf("misses=%d deliveries=%d paced=%d", counts.misses.Value(), deliveries, counts.paced.Value())
	}
}

func TestCombinedCancelPendingUpload(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	r, w := pipe.New()
	if err := w.WriteMultiBuffer(buf.MergeBytes(nil, make([]byte, 5*chunk))); err != nil {
		t.Fatal(err)
	}
	w.Close()
	signal := &burst{p: &pacer{next: time.Now().Add(time.Second)}}
	blocks := make(chan bondInput)
	go upload(ctx, r, blocks, signal)
	for range 2 {
		if b := <-blocks; b.bulk || len(b.data) != chunk {
			t.Fatal("initial burst should bypass pacing")
		}
	}
	cancel()
	select {
	case _, ok := <-blocks:
		if ok {
			t.Fatal("unexpected block after cancellation")
		}
	case <-time.After(time.Second):
		t.Fatal("leaked upload worker")
	}
}

func TestCombinedPacingBudget(t *testing.T) {
	for _, rate := range []int64{minRate, startRate, 819200, 1638400, maxRate} {
		now := time.Now()
		p := &pacer{rate: rate, last: now, changed: now}
		n := int32(p.bondQuantum())
		for i := range 8 {
			want := time.Duration(i) * (time.Duration(n) * time.Second / time.Duration(rate))
			if got := p.reserve(now, n); got != want || got >= 250*time.Millisecond {
				t.Fatalf("budget at %d, stream %d got %v want %v", rate, i, got, want)
			}
		}
	}
}
