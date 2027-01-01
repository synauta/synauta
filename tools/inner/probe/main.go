// SPDX-License-Identifier: AGPL-3.0-only

// Native synthetic broker. stdin/stdout carry only TLS. FDs 3 and 4 mock the
// independent trusted control channel. Exit after one exchange.
package main

import (
	"context"
	"io"
	"net"
	"os"
	"synauta/inner"
	"synauta/inner/fixture"
	"time"
)

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	// A stalled test control pipe must not keep a broker with a key alive.
	stop := context.AfterFunc(ctx, func() { os.Exit(1) })
	defer stop()
	wire, hop := net.Pipe()
	defer hop.Close()
	go func() { io.Copy(hop, os.Stdin); hop.Close() }()
	go func() { io.Copy(os.Stdout, hop); hop.Close() }()
	authorize := func(ctx context.Context, p inner.Pin) (inner.Grant, error) {
		in, out := os.NewFile(3, "controlIn"), os.NewFile(4, "controlOut")
		defer in.Close()
		defer out.Close()
		if _, err := out.Write(p[:]); err != nil {
			return inner.Grant{}, inner.ErrClosed
		}
		g := inner.Grant{Broker: p, Binding: []byte(fixture.Binding)}
		_, err := io.ReadFull(in, g.Viewer[:])
		return g, err
	}
	if inner.Run(ctx, inner.Broker, wire, authorize, fixture.Broker) != nil {
		os.Exit(1)
	}
}
