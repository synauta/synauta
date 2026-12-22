// SPDX-License-Identifier: AGPL-3.0-only
// Single-attempt native endpoint. The connector receives only stdin/stdout.
// The protected broker alone owns descriptors 3 and 4.
package main

import (
	"bufio"
	"context"
	"encoding/hex"
	"io"
	"net"
	"os"
	"synauta/inner"
	"synauta/inner/fixture"
	"time"
)

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 11*time.Minute)
	defer cancel()
	context.AfterFunc(ctx, func() { os.Exit(1) })
	wire, hop := net.Pipe()
	defer hop.Close()
	go func() { io.Copy(hop, os.Stdin); cancel() }()
	go func() { io.Copy(os.Stdout, hop); cancel() }()
	in := bufio.NewScanner(os.NewFile(3, "protected"))
	in.Buffer(make([]byte, 4097), 4097)
	out := os.NewFile(4, "protected")
	report := func(s string) error { _, err := io.WriteString(out, s+"\n"); return err }
	authorize := func(_ context.Context, p inner.Pin) (inner.Grant, error) {
		if report(hex.EncodeToString(p[:])) != nil || !in.Scan() {
			return inner.Grant{}, inner.ErrClosed
		}
		return fixture.Grant([]byte(in.Text()))
	}
	use := func(s *inner.Session) error {
		if report("proved") != nil {
			return inner.ErrClosed
		}
		first := true
		for in.Scan() {
			msg := in.Text()
			if s.Send([]byte(msg)) != nil {
				return inner.ErrClosed
			}
			if len(msg) == 36 {
				response, err := s.Receive()
				if err != nil || string(response) != msg || report(msg) != nil {
					return inner.ErrClosed
				}
				clear(response)
			} else if first {
				// Only a warning update from the authorized lease starts the fixture.
				first = false
				if fixture.Broker(s) != nil || report("verified") != nil {
					return inner.ErrClosed
				}
			}
		}
		return inner.ErrClosed
	}
	if inner.Run(ctx, inner.Broker, wire, authorize, use) != nil {
		os.Exit(1)
	}
}
