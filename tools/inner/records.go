// SPDX-License-Identifier: AGPL-3.0-only

package inner

import (
	"bytes"
	"crypto/tls"
	"encoding/binary"
	"io"
)

const (
	offer      byte = 1
	accept     byte = 2
	confirm    byte = 3
	payload    byte = 4
	maxPayload      = 256 << 10
)

// Each side checks the entire binding before acknowledging it. Only the
// matching peer can advance the broker to the application callback.
func bind(c *tls.Conn, role Role, binding []byte) bool {
	check := func(kind byte) bool {
		b, ok := read(c, kind, 0, len(binding))
		defer clear(b)
		return ok && bytes.Equal(binding, b)
	}
	if role == Viewer {
		return write(c, offer, 0, binding) && check(accept) && write(c, confirm, 0, binding)
	}
	return check(offer) && write(c, accept, 0, binding) && check(confirm)
}

// Inside TLS only. A nonempty message has a type, sequence and byte length.
func write(c *tls.Conn, kind byte, seq uint64, b []byte) bool {
	packet := make([]byte, 13+len(b))
	defer clear(packet)
	packet[0] = kind
	binary.BigEndian.PutUint64(packet[1:], seq)
	binary.BigEndian.PutUint32(packet[9:], uint32(len(b)))
	copy(packet[13:], b)
	n, err := c.Write(packet)
	return err == nil && n == len(packet)
}

func read(c *tls.Conn, kind byte, seq uint64, limit int) ([]byte, bool) {
	var h [13]byte
	if _, err := io.ReadFull(c, h[:]); err != nil || h[0] != kind || binary.BigEndian.Uint64(h[1:]) != seq {
		return nil, false
	}
	n := binary.BigEndian.Uint32(h[9:])
	if n == 0 || n > uint32(limit) {
		return nil, false
	}
	b := make([]byte, n)
	if _, err := io.ReadFull(c, b); err != nil {
		clear(b)
		return nil, false
	}
	return b, true
}

func (s *Session) abort() error {
	if c := s.conn.Swap(nil); c != nil {
		c.NetConn().Close()
	}
	return ErrClosed
}

// Send and Receive can run concurrently, with one caller per direction.
// A failed operation ends both directions permanently.
func (s *Session) Send(b []byte) error {
	if !s.sending.CompareAndSwap(false, true) {
		return s.abort()
	}
	defer s.sending.Store(false)
	c := s.conn.Load()
	s.sent++
	if c == nil || len(b) == 0 || len(b) > maxPayload || s.sent == 0 || !write(c, payload, s.sent, b) || s.conn.Load() == nil {
		return s.abort()
	}
	return nil
}

// Receive transfers ownership of the buffer to the caller. Clear after use.
func (s *Session) Receive() ([]byte, error) {
	if !s.receiving.CompareAndSwap(false, true) {
		return nil, s.abort()
	}
	defer s.receiving.Store(false)
	c := s.conn.Load()
	s.received++
	if c == nil || s.received == 0 {
		return nil, s.abort()
	}
	b, ok := read(c, payload, s.received, maxPayload)
	if !ok || s.conn.Load() == nil {
		clear(b)
		return nil, s.abort()
	}
	return b, nil
}
