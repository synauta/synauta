// SPDX-License-Identifier: AGPL-3.0-only
package inner

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"net"
	"testing"
	"time"
)

// Model an opaque forwarding hop. Inspect only synthetic test traffic.
type tap struct {
	net.Conn
	wire     bytes.Buffer
	attack   string
	previous []byte
}

func (t *tap) Write(p []byte) (int, error) {
	original := len(p)
	switch t.attack {
	case "tamper":
		p = bytes.Clone(p)
		p[len(p)-1] ^= 1
	case "replay":
		if t.previous != nil {
			p = t.previous
		} else {
			t.previous = bytes.Clone(p)
		}
	case "malformed":
		p = []byte{23, 3, 3, 255, 255}
	}
	t.wire.Write(p)
	_, err := t.Conn.Write(p)
	if err != nil {
		return 0, err
	}
	return original, nil
}

func pair(t *testing.T, scenario string) Grant {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 2*time.Second)
	defer cancel()
	a, b := net.Pipe()
	client, server := &tap{Conn: a}, &tap{Conn: b}
	pins := make(chan Pin, 1)
	grants := make(chan Grant, 1)
	done := make(chan error, 1)
	entered := false
	var retained *Session
	input := []byte("synthetic-typed-canary")
	image := bytes.Repeat([]byte("synthetic-pixel-pattern"), 4096)
	go func() {
		done <- Run(ctx, Broker, server, func(_ context.Context, p Pin) (Grant, error) {
			pins <- p
			return <-grants, nil
		}, func(s *Session) error {
			entered = true
			retained = s
			got, err := s.Receive()
			if scenario == "replay" && err == nil && bytes.Equal(got, input) {
				got, err = s.Receive()
			}
			if scenario != "" {
				if err == nil || got != nil {
					t.Error("unexpected delivery")
				}
				return ErrClosed
			}
			if err != nil || !bytes.Equal(got, input) {
				return ErrClosed
			}
			return s.Send(image)
		})
	}()
	var g Grant
	viewerEntered := false
	err := Run(ctx, Viewer, client, func(_ context.Context, p Pin) (Grant, error) {
		g = Grant{p, <-pins, []byte("synthetic-single-use-grant:room-a")}
		other := g
		switch scenario {
		case "viewer substitution":
			other.Viewer[0] ^= 1
		case "broker substitution":
			g.Broker[0] ^= 1
		case "grant swap":
			other.Binding = []byte("synthetic-single-use-grant:room-b")
		case "empty":
			g.Binding = nil
		}
		grants <- other
		return g, nil
	}, func(s *Session) error {
		viewerEntered = true
		client.attack = scenario
		switch scenario {
		case "wrong sequence":
			write(s.conn.Load(), payload, 2, input)
		case "wrong phase":
			write(s.conn.Load(), offer, 0, input)
		case "oversize":
			return s.Send(make([]byte, maxPayload+1))
		case "cancel":
			cancel()
		default:
			if s.Send(input) != nil {
				return ErrClosed
			}
			if scenario == "replay" {
				s.Send(input)
			}
		}
		got, err := s.Receive()
		if err != nil || !bytes.Equal(got, image) {
			return ErrClosed
		}
		return nil
	})
	remote := <-done
	if scenario == "" {
		if err != nil || remote != nil || !entered || !viewerEntered {
			t.Fatal("exchange failed")
		}
	} else {
		if err == nil || remote == nil {
			t.Fatal("failure accepted")
		}
		switch scenario {
		case "broker substitution", "viewer substitution", "grant swap", "empty":
			if entered || viewerEntered {
				t.Fatal("application reached before authentication")
			}
		default:
			if !viewerEntered {
				t.Fatal("did not exercise application fault")
			}
		}
	}
	if retained != nil && (retained.conn.Load() != nil || retained.Send(input) == nil) {
		t.Fatal("closed session reusable")
	}
	for _, hop := range []*tap{client, server} {
		for _, secret := range [][]byte{input, image[:32], []byte("synthetic-single-use"), g.Viewer[:], g.Broker[:]} {
			if bytes.Contains(hop.wire.Bytes(), secret) {
				t.Error("plaintext exposed")
			}
		}
	}
	return g
}

func TestExchange(t *testing.T) {
	a, b := pair(t, ""), pair(t, "")
	if a.Viewer == b.Viewer || a.Broker == b.Broker || a.Viewer == a.Broker {
		t.Fatal("key reuse")
	}
}
func TestRefuse(t *testing.T) {
	for _, name := range []string{"broker substitution", "viewer substitution", "grant swap", "empty", "tamper", "malformed", "replay", "wrong sequence", "wrong phase", "oversize", "cancel"} {
		t.Run(name, func(t *testing.T) { pair(t, name) })
	}
}

func TestHandshake(t *testing.T) {
	for _, bad := range []string{"viewer role", "broker role", "wrong signing key", "missing viewer", "TLS 1.2", "wrong protocol", "early payload", "no confirmation"} {
		t.Run(bad, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(t.Context(), time.Second)
			defer cancel()
			a, b := net.Pipe()
			defer a.Close()
			defer b.Close()
			cRole, sRole := Viewer, Broker
			if bad == "viewer role" {
				cRole = Broker
			}
			if bad == "broker role" {
				sRole = Viewer
			}
			client, _ := certificate(cRole)
			server, _ := certificate(sRole)
			cc := config(Viewer, client, sha256.Sum256(server.Certificate[0]))
			sc := config(Broker, server, sha256.Sum256(client.Certificate[0]))
			for _, cfg := range []*tls.Config{cc, sc} {
				if !cfg.SessionTicketsDisabled || cfg.ClientSessionCache != nil || cfg.MinVersion != tls.VersionTLS13 || cfg.MaxVersion != tls.VersionTLS13 || cfg.KeyLogWriter != nil {
					t.Fatal("unsafe settings")
				}
			}
			switch bad {
			case "TLS 1.2":
				cc.MinVersion = tls.VersionTLS12
				cc.MaxVersion = tls.VersionTLS12
			case "wrong signing key":
				impostor, _ := certificate(Broker)
				sc.Certificates[0].PrivateKey = impostor.PrivateKey
			case "missing viewer":
				cc.Certificates = nil
			case "wrong protocol":
				cc.NextProtos = []string{"other"}
			}
			c, s := tls.Client(a, cc), tls.Server(b, sc)
			a.SetDeadline(time.Now().Add(time.Second))
			b.SetDeadline(time.Now().Add(time.Second))
			result := make(chan bool, 1)
			binding := []byte("synthetic")
			go func() {
				defer b.Close()
				ok := s.HandshakeContext(ctx) == nil
				if ok && (bad == "early payload" || bad == "no confirmation") {
					ok = bind(s, Broker, binding)
				}
				result <- ok
			}()
			ok := c.HandshakeContext(ctx) == nil
			if bad == "early payload" || bad == "no confirmation" {
				if !ok {
					t.Fatal("handshake failed before binding")
				}
				if bad == "no confirmation" {
					if !write(c, offer, 0, binding) {
						t.Fatal("offer failed")
					}
					if _, ok := read(c, accept, 0, len(binding)); !ok {
						t.Fatal("accept failed")
					}
				}
				if !write(c, payload, 1, []byte("unexpected")) {
					t.Fatal("fault not sent")
				}
			}
			a.Close()
			if accepted := <-result; accepted && ok {
				t.Fatal("accepted invalid peer or phase")
			}
		})
	}
}
