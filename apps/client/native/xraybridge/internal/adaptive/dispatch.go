package adaptive

import (
	"context"
	"sync/atomic"
	"time"

	"github.com/xtls/xray-core/common"
	"github.com/xtls/xray-core/common/buf"
	"github.com/xtls/xray-core/common/net"
	"github.com/xtls/xray-core/common/session"
)

func (h *handler) Dispatch(ctx context.Context, link *buf.Link) {
	path := session.OutboundsFromContext(ctx)
	if len(path) == 0 {
		h.Handler.Dispatch(ctx, link)
		return
	}
	target := path[len(path)-1].Target
	in := session.InboundFromContext(ctx)
	dns := target.Port == 53 || (in != nil && in.Tag == "dns-internal")
	tcp := target.Network == net.Network_TCP
	if h.bond != nil {
		if tcp && !dns && h.tryBond(ctx, link, target) {
			return
		}
		// No relay, a full session limit or a probe in flight: retain
		// ordinary priority mode on the same proxy without replaying bytes.
		if h.pace == nil || dns || !tcp {
			h.Handler.Dispatch(ctx, link)
			return
		}
	}
	i := h.acquire(time.Now(), tcp, dns)
	if i == standard {
		h.Handler.Dispatch(ctx, link)
		return
	}

	// Preserve the original link and its timeout/interrupt semantics. Xray
	// can run the upload and download halves concurrently.
	f := &flow{ctx: ctx, scheduler: &h.scheduler, pool: i, tcp: tcp, start: time.Now()}
	defer func() {
		if h.spread {
			h.mu.Lock()
			h.pools[i].open--
			h.mu.Unlock()
		}
		if !f.settled.Swap(true) {
			h.unanswered(i, time.Now(), f.failed.Load())
		}
	}()
	reader := &meterReader{Reader: link.Reader, flow: f}
	wrapped := buf.Link{Reader: reader, Writer: &meterWriter{Writer: link.Writer, flow: f}}
	if r, ok := link.Reader.(buf.TimeoutReader); ok {
		wrapped.Reader = &timeoutReader{meterReader: reader, timed: r}
	}
	if h.pace != nil && tcp && !dns {
		f.signal = &burst{p: h.pace}
		wait, cancel := context.WithCancel(ctx)
		paced := &pacedReader{meterReader: reader, ctx: wait}
		defer paced.release()
		defer cancel()
		wrapped.Reader = paced
		if r, ok := link.Reader.(buf.TimeoutReader); ok {
			wrapped.Reader = &pacedTimeout{pacedReader: paced, timed: r}
		}
	}
	h.members[i].Dispatch(session.TrackedConnectionError(ctx, f), &wrapped)
}

type flow struct {
	ctx context.Context
	*scheduler
	signal          *burst
	pool            int
	tcp             bool
	start           time.Time
	failed, settled atomic.Bool
	bytes           atomic.Int64
}

// Keep observatory error reporting intact. Never retain the error itself.
func (f *flow) SubmitError(err error) {
	f.markFailure()
	session.SubmitOutboundErrorToOriginator(f.ctx, err)
}

// Capture cancellation before the handler interrupts the link. Tearing down
// the pipe can cancel a live context before Dispatch returns.
func (f *flow) markFailure() {
	if f.ctx.Err() == nil {
		f.failed.Store(true)
	}
}

// Inspect only lengths. Mark a busy period once per 64 KiB in either
// direction, without taking a lock or reading the clock on every buffer.
func (f *flow) transferred(n int32, down bool) {
	if n <= 0 {
		return
	}
	total := f.bytes.Add(int64(n))
	if chunks := total/bulkBytes - (total-int64(n))/bulkBytes; chunks > 0 {
		if down {
			chunks = 0
		}
		f.busy(f.pool, time.Now(), chunks)
	}
	if down && f.settled.CompareAndSwap(false, true) {
		now := time.Now()
		var delay time.Duration
		if f.tcp && total-int64(n) < bulkBytes {
			delay = now.Sub(f.start)
		}
		f.response(f.pool, now, delay)
	}
}

type meterReader struct {
	buf.Reader
	*flow
}

func (r *meterReader) ReadMultiBuffer() (buf.MultiBuffer, error) {
	b, err := r.Reader.ReadMultiBuffer()
	r.transferred(b.Len(), false)
	return b, err
}
func (r *meterReader) Interrupt()   { _ = common.Interrupt(r.Reader) }
func (r *meterReader) Close() error { return common.Close(r.Reader) }

type timeoutReader struct {
	*meterReader
	timed buf.TimeoutReader
}

func (r *timeoutReader) ReadMultiBufferTimeout(d time.Duration) (buf.MultiBuffer, error) {
	b, err := r.timed.ReadMultiBufferTimeout(d)
	r.transferred(b.Len(), false)
	return b, err
}

type meterWriter struct {
	buf.Writer
	*flow
}

func (w *meterWriter) WriteMultiBuffer(b buf.MultiBuffer) error {
	if w.signal != nil && b.Len() > 0 {
		w.signal.reply(time.Now())
	}
	w.transferred(b.Len(), true)
	return w.Writer.WriteMultiBuffer(b)
}
func (w *meterWriter) Interrupt() {
	// XHTTP can surface an early reset as io.ErrClosedPipe. Xray interrupts
	// the response writer in that case without calling SubmitError. A clean
	// EOF instead closes it, and the request reader is interrupted either way.
	w.markFailure()
	_ = common.Interrupt(w.Writer)
}
func (w *meterWriter) Close() error { return common.Close(w.Writer) }
