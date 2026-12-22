package adaptive

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/xtls/xray-core/common"
	"github.com/xtls/xray-core/common/buf"
	"github.com/xtls/xray-core/common/net"
	"github.com/xtls/xray-core/common/session"
	"github.com/xtls/xray-core/features/outbound"
	"github.com/xtls/xray-core/transport"
)

type stub struct {
	outbound.Handler
	dispatch func(context.Context, *transport.Link)
}

func (s stub) Dispatch(ctx context.Context, link *transport.Link) { s.dispatch(ctx, link) }

type feedback struct{ errors []error }

func (f *feedback) SubmitError(err error) { f.errors = append(f.errors, err) }

func streamContext(t *testing.T) context.Context {
	return session.ContextWithOutbounds(t.Context(), []*session.Outbound{{Target: net.TCPDestination(net.LocalHostIP, 443)}})
}

func TestDoesNotReplayOrHideFailures(t *testing.T) {
	sentinel := errors.New("failed transport")
	ob := &feedback{}
	ctx := session.TrackedConnectionError(streamContext(t), ob)
	link := &transport.Link{}
	var sent []int
	h := &handler{Handler: stub{dispatch: func(_ context.Context, l *transport.Link) {
		if l != link {
			t.Fatal("standard handler got a modified stream")
		}
		sent = append(sent, standard)
	}}}
	for i := range h.members {
		h.members[i] = stub{dispatch: func(ctx context.Context, _ *transport.Link) {
			sent = append(sent, i)
			session.SubmitOutboundErrorToOriginator(ctx, sentinel)
		}}
	}
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	for range 3 {
		h.Dispatch(cancelled, link)
	}
	for range 5 {
		h.Dispatch(ctx, link)
	}
	want := []int{0, 0, 0, 0, 0, 1, 1, standard}
	if !slices.Equal(sent, want) || len(ob.errors) != len(want)-1 {
		t.Fatalf("dispatches %v, forwarded errors %d", sent, len(ob.errors))
	}
	for _, err := range ob.errors {
		if err != sentinel {
			t.Fatal("lost original error")
		}
	}
}

type timedPipe struct {
	t                   *testing.T
	closed, interrupted bool
}

func (p *timedPipe) ReadMultiBuffer() (buf.MultiBuffer, error) {
	p.t.Fatal("timed read changed to a blocking read")
	return nil, nil
}
func (p *timedPipe) ReadMultiBufferTimeout(d time.Duration) (buf.MultiBuffer, error) {
	if d != time.Second {
		p.t.Fatal("timeout changed")
	}
	return buf.MultiBuffer{buf.FromBytes(make([]byte, bulkBytes))}, nil
}
func (p *timedPipe) WriteMultiBuffer(b buf.MultiBuffer) error {
	if b.Len() != 1 {
		p.t.Fatal("wrong response length")
	}
	buf.ReleaseMulti(b)
	return nil
}
func (p *timedPipe) Close() error { p.closed = true; return nil }
func (p *timedPipe) Interrupt()   { p.interrupted = true }

func TestClosedPipeBeforeAReply(t *testing.T) {
	h := &handler{}
	ctx := streamContext(t)
	run := func(interrupt, cancelled bool) {
		t.Helper()
		p := &timedPipe{t: t}
		call, cancel := context.WithCancel(ctx)
		defer cancel()
		if cancelled {
			cancel()
		}
		h.members[0] = stub{dispatch: func(_ context.Context, l *transport.Link) {
			if interrupt {
				_ = common.Interrupt(l.Writer)
			} else {
				_ = common.Close(l.Writer)
			}
			// Xray interrupts the input on both clean and unclean shutdown.
			_ = common.Interrupt(l.Reader)
			cancel()
		}}
		h.Dispatch(call, &transport.Link{Reader: p, Writer: p})
		if !p.interrupted || p.closed == interrupt {
			t.Fatal("pipe shutdown did not reach the original link")
		}
	}
	run(false, false)
	run(true, true)
	if !h.pools[0].failed.IsZero() {
		t.Fatal("a clean close or a cancelled caller counted as a failure")
	}
	run(true, false)
	if h.pools[0].failed.IsZero() || !h.pools[0].avoidUntil.IsZero() {
		t.Fatal("one early interruption should count exactly once")
	}
	run(true, false)
	if h.pools[0].pending != 0 || !time.Now().Before(h.pools[0].avoidUntil) {
		t.Fatal("two early closed pipes did not sideline the failed pool")
	}
}

func TestAnUploadProtectsNewRequestsAndPreservesPipeSemantics(t *testing.T) {
	ctx := streamContext(t)
	h := &handler{}
	p := &timedPipe{t: t}
	link := &transport.Link{Reader: p, Writer: p}
	h.members[0] = stub{dispatch: func(ctx context.Context, l *transport.Link) {
		data, err := l.Reader.(buf.TimeoutReader).ReadMultiBufferTimeout(time.Second)
		if err != nil || data.Len() != bulkBytes {
			t.Fatal("upload did not reach the handler")
		}
		buf.ReleaseMulti(data)
		_ = l.Writer.WriteMultiBuffer(buf.MultiBuffer{buf.FromBytes([]byte{1})})
		_ = common.Interrupt(l.Reader)
		_ = common.Close(l.Writer)
	}}
	usedReserve := false
	h.members[reserve] = stub{dispatch: func(_ context.Context, _ *transport.Link) { usedReserve = true }}
	h.Dispatch(ctx, link)
	h.Dispatch(ctx, link)
	if !usedReserve || !p.closed || !p.interrupted || link.Reader != p || link.Writer != p {
		t.Fatal("upload isolation or link lifecycle changed")
	}
	if h.pools[0].pending != 0 || h.pools[reserve].pending != 0 {
		t.Fatal("stream settled more or less than once")
	}
}
