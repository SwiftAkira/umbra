package adaptive

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"io"
	"sync"
	"time"

	"github.com/xtls/xray-core/common"
	"github.com/xtls/xray-core/common/buf"
	"github.com/xtls/xray-core/common/net"
	"github.com/xtls/xray-core/common/pipe"
	"github.com/xtls/xray-core/common/protocol"
	"github.com/xtls/xray-core/common/session"
)

// UB01 is negotiated inside three authenticated XHTTP streams. This is a
// virtual target at the peer, never dialled on the user's machine.
const (
	laneCount = 3
	window    = 32
	chunk     = 16384
	ack       = ^uint32(0)
)

type bonding struct {
	sync.Mutex
	inflight int
	verified bool
	disabled bool
	retryAt  time.Time
}

func (b *bonding) begin(now time.Time) bool {
	b.Lock()
	defer b.Unlock()
	if b.disabled || now.Before(b.retryAt) || b.inflight >= 8 || (!b.verified && b.inflight != 0) {
		return false
	}
	b.inflight++
	return true
}
func (b *bonding) finish() {
	b.Lock()
	defer b.Unlock()
	b.inflight--
}

func (h *handler) joinResult(success bool, now time.Time) {
	b := h.bond
	b.Lock()
	defer b.Unlock()
	// Ignore late joins from the same batch after a failed handshake.
	if b.disabled || now.Before(b.retryAt) {
		return
	}
	if success {
		b.verified = true
		b.retryAt = time.Time{}
		h.counts.misses.Set(0)
		return
	}
	// Only retry a previously confirmed relay. One failed retry leaves
	// ordinary traffic in place until reconnect, as for unsupported servers.
	if h.mobile && b.verified {
		b.retryAt = now.Add(mobileRetry)
	} else {
		b.disabled = true
	}
	b.verified = false
	h.counts.misses.Set(1)
}

type laneEvent struct {
	lane int
	seq  uint32
	size uint32
	data []byte
	lost bool
}

func receiveLane(ctx context.Context, i int, reader buf.Reader, ready chan<- bool, events chan<- laneEvent) {
	r := &buf.BufferedReader{Reader: reader}
	defer func() { buf.ReleaseMulti(r.Buffer) }()
	var header [8]byte
	_, err := io.ReadFull(r, header[:4])
	ok := err == nil && string(header[:4]) == "UBOK"
	ready <- ok
	if !ok {
		return
	}
	for {
		_, err = io.ReadFull(r, header[:])
		e := laneEvent{lane: i, seq: binary.BigEndian.Uint32(header[:]), size: binary.BigEndian.Uint32(header[4:])}
		if err == nil && e.size <= chunk {
			e.data = make([]byte, e.size)
			_, err = io.ReadFull(r, e.data)
		}
		e.lost = err != nil || (e.size > chunk && e.size != ack)
		select {
		case events <- e:
		case <-ctx.Done():
			return
		}
		if e.lost {
			return
		}
	}
}

type silentProbe struct{}

func (silentProbe) SubmitError(error) {} // one lane failing is not an outbound failure

func (h *handler) tryBond(parent context.Context, link *buf.Link, target net.Destination) bool {
	h.mu.Lock()
	standardOnly := h.onFallback(time.Now())
	h.mu.Unlock()
	if standardOnly || !h.bond.begin(time.Now()) {
		return false
	}
	defer h.bond.finish()
	var dest bytes.Buffer
	codec := protocol.NewAddressParser(protocol.AddressFamilyByte(1, net.AddressFamilyIPv4),
		protocol.AddressFamilyByte(2, net.AddressFamilyDomain), protocol.AddressFamilyByte(3, net.AddressFamilyIPv6), protocol.PortThenAddress())
	if err := codec.WriteAddressPort(&dest, target.Address, target.Port); err != nil {
		return false
	}

	ctx, cancel := context.WithCancel(parent)
	defer cancel()
	var hello [37]byte
	copy(hello[:], "UB01")
	rand.Read(hello[4:36])
	ready := make(chan bool, laneCount)
	events := make(chan laneEvent, window)
	var lanes [laneCount]*pipe.Writer
	for i := range laneCount {
		r, w := pipe.New(pipe.WithSizeLimit(1 << 20))
		down, remote := pipe.New(pipe.WithSizeLimit(128 << 10))
		lanes[i] = w
		defer r.Interrupt()
		defer down.Interrupt()
		hello[36] = byte(i)
		_ = w.WriteMultiBuffer(buf.MergeBytes(nil, hello[:]))
		ob := &session.Outbound{Target: net.TCPDestination(net.LocalHostIP, 48571)}
		laneCtx := session.ContextWithOutbounds(session.TrackedConnectionError(ctx, silentProbe{}), []*session.Outbound{ob})
		go h.members[i].Dispatch(laneCtx, &buf.Link{Reader: r, Writer: remote})
		go receiveLane(ctx, i, down, ready, events)
	}
	timer := time.NewTimer(2500 * time.Millisecond)
	defer timer.Stop()
	for range laneCount {
		ok := false
		select {
		case <-ctx.Done():
			return false
		case ok = <-ready:
		case <-timer.C:
		}
		if !ok {
			if ctx.Err() == nil {
				h.joinResult(false, time.Now())
			}
			return false
		}
	}
	// No fallback past this point. Even a partially consumed POST must never
	// be replayed as a new request.
	h.joinResult(true, time.Now())
	h.counts.bonded.Add(1)
	stop := context.AfterFunc(ctx, func() { common.Interrupt(link.Reader); common.Interrupt(link.Writer) })
	defer stop()
	defer common.Interrupt(link.Reader)
	if !h.stripe(ctx, link, lanes, events, dest.Bytes()) {
		common.Interrupt(link.Writer)
	}
	return true
}

func frame(seq, size uint32, data []byte) []byte {
	b := make([]byte, 8+len(data))
	binary.BigEndian.PutUint32(b, seq)
	binary.BigEndian.PutUint32(b[4:], size)
	copy(b[8:], data)
	return b
}

type bondInput struct {
	data []byte
	bulk bool
}

// Wait only in the producer. The stripe loop must be free to process
// downloads, control frames and recovery even during a long pacing wait.
func upload(ctx context.Context, r buf.Reader, input chan<- bondInput, signal *burst) {
	defer close(input)
	reader := &buf.BufferedReader{Reader: r}
	defer func() { buf.ReleaseMulti(reader.Buffer) }()
	for {
		b := make([]byte, chunk)
		n, err := reader.Read(b)
		if n > 0 {
			bulk := signal != nil && signal.upload(time.Now(), int32(n))
			for n > 0 {
				size := n
				if bulk {
					size = min(n, signal.p.bondQuantum())
					if signal.p.wait(ctx, int32(size)) != nil {
						return
					}
				}
				select {
				case input <- bondInput{data: b[:size], bulk: bulk}:
				case <-ctx.Done():
					return
				}
				b, n = b[size:], n-size
			}
		}
		if err != nil {
			if err == io.EOF {
				select {
				case input <- bondInput{}:
				case <-ctx.Done():
				}
			}
			return
		}
	}
}

// One owner for both sequence spaces. ACK is the next expected sequence.
// A closed lane redistributes the bounded unacknowledged window. Duplicate
// frames are discarded at the peer, including a lost ACK for a delivered FIN.
func (h *handler) stripe(ctx context.Context, link *buf.Link, lanes [laneCount]*pipe.Writer, events <-chan laneEvent, dest []byte) bool {
	input := make(chan bondInput, 1)
	input <- bondInput{data: dest}
	var signal *burst
	var schedule *bondSchedule
	if h.pace != nil {
		signal = &burst{p: h.pace}
		schedule = &bondSchedule{}
	}
	go upload(ctx, link.Reader, input, signal)
	pending := map[uint32][]byte{}
	reorder := map[uint32][]byte{}
	var sent, base, next uint32
	var localFin, remoteFin bool
	cursor, control, alive := 0, 0, laneCount
	send := func(data []byte, bulk, retry bool) bool {
		if schedule != nil && binary.BigEndian.Uint32(data[4:]) != ack {
			var skip [laneCount]bool
			for i, w := range lanes {
				skip[i] = w == nil
			}
			for range laneCount {
				i := schedule.choose(bulk, skip)
				if i < 0 {
					return false
				}
				if lanes[i].WriteMultiBuffer(buf.MergeBytes(nil, data)) == nil {
					var at time.Time
					if !retry {
						at = time.Now()
					}
					schedule.sent(binary.BigEndian.Uint32(data), i, len(data), at)
					return true
				}
				skip[i] = true
			}
			return false
		}
		if binary.BigEndian.Uint32(data[4:]) == ack {
			cursor, control = control, cursor
			defer func() { cursor, control = control, cursor }()
		}
		for range laneCount {
			w := lanes[cursor]
			cursor = (cursor + 1) % laneCount
			if w != nil && w.WriteMultiBuffer(buf.MergeBytes(nil, data)) == nil {
				return true
			}
		}
		return false
	}
	for !(localFin && remoteFin && base == sent) {
		source := input
		if localFin || sent-base >= window {
			source = nil
		}
		select {
		case <-ctx.Done():
			return false
		case block, ok := <-source:
			data := block.data
			if !ok || sent == ack {
				return false
			}
			localFin = len(data) == 0
			pending[sent] = frame(sent, uint32(len(data)), data)
			if !send(pending[sent], block.bulk, false) {
				return false
			}
			sent++
		case e := <-events:
			if e.lost {
				lanes[e.lane] = nil
				alive--
				if alive == 0 {
					return false
				}
				h.counts.drops.Add(1)
				if !send(frame(next, ack, nil), false, false) {
					return false
				}
				for i := base; i < sent; i++ {
					if !send(pending[i], true, true) {
						return false
					}
				}
				continue
			}
			if e.size == ack {
				if e.seq > sent {
					return false
				}
				single := e.seq == base+1
				for base < e.seq {
					if schedule != nil {
						schedule.complete(base, single, time.Now())
					}
					delete(pending, base)
					base++
				}
				continue
			}
			if e.seq >= next {
				if remoteFin || e.seq-next >= window || e.seq == ack {
					return false
				}
				reorder[e.seq] = e.data
				for {
					b, ok := reorder[next]
					if !ok {
						break
					}
					delete(reorder, next)
					next++
					if len(b) == 0 {
						remoteFin = true
						common.Close(link.Writer)
						break
					}
					if signal != nil {
						signal.reply(time.Now())
					}
					if link.Writer.WriteMultiBuffer(buf.MergeBytes(nil, b)) != nil {
						return false
					}
				}
			}
			if !send(frame(next, ack, nil), false, false) {
				return false
			}
		}
	}
	return true
}
