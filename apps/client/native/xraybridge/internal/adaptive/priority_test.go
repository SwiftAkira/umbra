package adaptive

import (
	"bytes"
	"context"
	"errors"
	"github.com/xtls/xray-core/common/buf"
	"io"
	"testing"
	"time"
)

func TestPriorityClock(t *testing.T) {
	now := time.Unix(100, 0)
	p := &pacer{}
	if p.reserve(now, 4000) != 0 || p.reserve(now, 4000) != 10*time.Millisecond {
		t.Fatal("bulk senders did not share time slots")
	}
	p.observe(now, 80*time.Millisecond)
	p.observe(now.Add(interval), 81*time.Millisecond)
	if p.rate <= startRate {
		t.Fatal("no increase on clear route")
	}
	p.observe(now.Add(2*interval), 120*time.Millisecond)
	if p.rate >= startRate {
		t.Fatal("no backoff")
	}
	p.reserve(now.Add(time.Second*4), 4000)
	if p.rate != startRate {
		t.Fatal("no restart after idle")
	}
	b := &burst{p: p}
	if b.upload(now, 800) || !b.upload(now, burstBytes) || b.upload(now.Add(time.Second), 512) {
		t.Fatal("burst classification")
	}
}

func TestPriorityStreamIntegrity(t *testing.T) {
	data := bytes.Repeat([]byte("hello"), 13001)
	input := buf.MergeBytes(nil, data)
	c := &pacer{rate: maxRate, last: time.Now(), changed: time.Now()}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	r := &pacedReader{ctx: ctx, meterReader: &meterReader{flow: &flow{scheduler: &scheduler{}, signal: &burst{p: c}}}}
	defer r.release()
	var got []byte
	for {
		b, err := r.read(func() (buf.MultiBuffer, error) {
			if input == nil {
				t.Fatal("read past EOF")
			}
			part := input
			input = nil
			return part, io.EOF
		})
		if b.Len() > 4096 {
			t.Fatal("large burst")
		}
		for _, v := range b {
			got = append(got, v.Bytes()...)
		}
		buf.ReleaseMulti(b)
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	if !bytes.Equal(data, got) {
		t.Fatal("payload changed")
	}
	c.next = time.Now().Add(time.Second)
	cancel()
	b, err := r.read(func() (buf.MultiBuffer, error) { return buf.MergeBytes(nil, data), nil })
	if !errors.Is(err, context.Canceled) || len(b) != 0 {
		t.Fatal("wait ignored cancellation")
	}
}

func TestPriorityTimeoutAndSpread(t *testing.T) {
	h := &handler{pace: &pacer{}, scheduler: scheduler{spread: true}}
	pipe := &timedPipe{t: t}
	h.members[0] = stub{dispatch: func(ctx context.Context, l *buf.Link) {
		data, err := l.Reader.(buf.TimeoutReader).ReadMultiBufferTimeout(time.Second)
		if err != nil || data.Len() != 4096 {
			t.Fatal("timeout reader")
		}
		buf.ReleaseMulti(data)
		h.response(0, time.Now(), 0)
		if h.acquire(time.Now(), true, false) != 1 {
			t.Fatal("active pool reused while another was free")
		}
		l.Reader.(*pacedTimeout).settled.Store(true)
	}}
	h.Dispatch(streamContext(t), &buf.Link{Reader: pipe, Writer: pipe})
	if h.pools[0].open != 0 {
		t.Fatal("open count leaked")
	}
}
