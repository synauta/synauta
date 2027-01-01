// SPDX-License-Identifier: AGPL-3.0-only

// Package fixture supplies only synthetic endpoints. Never import into product code.
package fixture

import (
	"bytes"
	"synauta/inner"
)

const Binding = "synthetic-grant-room-A-lease-B"
const input = "synthetic-viewer-input-canary"
const pixels = "synthetic-rgba-frame-canary!"

func Viewer(s *inner.Session) error {
	if s.Send([]byte(input)) != nil {
		return inner.ErrClosed
	}
	frame, err := s.Receive()
	defer clear(frame)
	if err != nil || !bytes.Equal(frame, bytes.Repeat([]byte(pixels), 2048)) {
		return inner.ErrClosed
	}
	return s.Send([]byte("synthetic-acknowledgement"))
}

func Broker(s *inner.Session) error {
	got, err := s.Receive()
	defer clear(got)
	if err != nil || !bytes.Equal(got, []byte(input)) {
		return inner.ErrClosed
	}
	if s.Send(bytes.Repeat([]byte(pixels), 2048)) != nil {
		return inner.ErrClosed
	}
	ack, err := s.Receive()
	defer clear(ack)
	if err != nil || !bytes.Equal(ack, []byte("synthetic-acknowledgement")) {
		return inner.ErrClosed
	}
	return nil
}
