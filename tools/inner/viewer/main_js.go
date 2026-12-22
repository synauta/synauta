// SPDX-License-Identifier: AGPL-3.0-only

// One synthetic attempt per dedicated Worker. No browser or connector API.
package main

import (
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
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	wire, hop := net.Pipe()
	defer hop.Close()
	control := make(chan []byte, 1)
	gotPin := false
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
			if len(b) != 32 || gotPin {
				cancel()
				return nil
			}
			control <- b
			gotPin = true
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
			return inner.Grant{Viewer: p, Broker: inner.Pin(peer), Binding: []byte(fixture.Binding)}, nil
		case <-ctx.Done():
			return inner.Grant{}, inner.ErrClosed
		}
	}
	err := inner.Run(ctx, inner.Viewer, wire, authorize, fixture.Viewer)
	<-drained
	if err != nil {
		post("failed", nil)
		return
	}
	post("passed", nil)
}
