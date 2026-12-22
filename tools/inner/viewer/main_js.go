// SPDX-License-Identifier: AGPL-3.0-only

// One synthetic attempt per dedicated Worker. No browser or connector API.
package main

import (
	"bytes"
	"context"
	"net"
	"synauta/inner"
	"synauta/inner/fixture"
	"syscall/js"
	"time"
)

func post(kind string, b []byte) {
	data := js.Global().Get("Uint8Array").New(len(b))
	js.CopyBytesToJS(data, b)
	js.Global().Call("postMessage", map[string]any{"kind": kind, "data": data})
}

func main() {
	connected := js.Global().Get("connected").Truthy()
	timeout := 15 * time.Second
	if connected {
		timeout = 11 * time.Minute
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	wire, hop := net.Pipe()
	defer hop.Close()
	control := make(chan []byte, 1)
	gotPin := false
	foreground := make(chan []byte, 1)
	stream := make(chan []byte, 32)
	onmessage := js.FuncOf(func(_ js.Value, args []js.Value) any {
		msg := args[0].Get("data")
		data := msg.Get("data")
		if !data.InstanceOf(js.Global().Get("Uint8Array")) || data.Length() < 1 || data.Length() > 16384 {
			cancel()
			return nil
		}
		b := make([]byte, data.Length())
		js.CopyBytesToGo(b, data)
		switch msg.Get("kind").String() {
		case "control":
			if (!connected && len(b) != 32) || gotPin {
				cancel()
				return nil
			}
			control <- b
			gotPin = true
		case "foreground":
			select {
			case foreground <- b:
			default:
				cancel()
			}
		case "wire":
			select {
			case stream <- b:
			default:
				cancel()
			}
		default:
			cancel()
		}
		return nil
	})
	js.Global().Set("onmessage", onmessage)
	defer onmessage.Release()
	go func() {
		for {
			select {
			case <-ctx.Done():
				return
			case p := <-stream:
				if _, err := hop.Write(p); err != nil {
					return
				}
				if connected {
					post("received", nil)
				}
			}
		}
	}()
	drained := make(chan struct{})
	go func() {
		defer close(drained)
		buf := make([]byte, 16384)
		for {
			n, err := hop.Read(buf)
			if n > 0 {
				post("wire", buf[:n])
			}
			if err != nil {
				return
			}
		}
	}()
	authorize := func(ctx context.Context, p inner.Pin) (inner.Grant, error) {
		post("control", p[:])
		select {
		case peer := <-control:
			if connected {
				return fixture.Grant(peer)
			}
			return inner.Grant{Viewer: p, Broker: inner.Pin(peer), Binding: []byte(fixture.Binding)}, nil
		case <-ctx.Done():
			return inner.Grant{}, inner.ErrClosed
		}
	}
	use := fixture.Viewer
	if connected {
		use = func(s *inner.Session) error {
			first := true
			for {
				msg, err := s.Receive()
				if err != nil {
					return inner.ErrClosed
				}
				switch string(msg) {
				case "idle", "hard", "clear":
					post("warning", msg)
					if first {
						first = false
						if fixture.Viewer(s) != nil {
							return inner.ErrClosed
						}
						post("verified", nil)
					}
				default:
					if len(msg) != 36 {
						return inner.ErrClosed
					}
					post("challenge", msg)
					select {
					case reply := <-foreground:
						if !bytes.Equal(msg, reply) || s.Send(reply) != nil {
							return inner.ErrClosed
						}
						clear(reply)
					case <-ctx.Done():
						return inner.ErrClosed
					}
				}
				clear(msg)
			}
		}
	}
	err := inner.Run(ctx, inner.Viewer, wire, authorize, use)
	<-drained
	if err != nil {
		post("failed", nil)
		return
	}
	post("passed", nil)
}
