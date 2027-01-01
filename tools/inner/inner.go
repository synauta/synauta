// SPDX-License-Identifier: AGPL-3.0-only

// Package inner runs one authorized TLS stream. It has no connector or network dialer.
package inner

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"net"
	"sync/atomic"
	"time"
)

type Role byte

const (
	Viewer   Role = 1
	Broker   Role = 2
	protocol      = "synauta-live/1"
)

var ErrClosed = errors.New("inner stream closed")

type Pin [sha256.Size]byte

// Binding is the complete canonical grant supplied independently by the trusted
// control plane. The issuer owns validation, expiry and single-use consumption.
type Grant struct {
	Viewer, Broker Pin
	Binding        []byte
}

func (r Role) usage() x509.ExtKeyUsage {
	if r == Viewer {
		return x509.ExtKeyUsageClientAuth
	}
	return x509.ExtKeyUsageServerAuth
}

func certificate(role Role) (tls.Certificate, error) {
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return tls.Certificate{}, ErrClosed
	}
	now := time.Now()
	leaf := &x509.Certificate{NotBefore: now.Add(-time.Minute), NotAfter: now.Add(11 * time.Minute),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{role.usage()}}
	der, err := x509.CreateCertificate(rand.Reader, leaf, leaf, &k.PublicKey, k)
	if err != nil {
		return tls.Certificate{}, ErrClosed
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: k}, nil
}

func config(role Role, cert tls.Certificate, peer Pin) *tls.Config {
	expectedUsage := x509.ExtKeyUsageServerAuth
	if role == Broker {
		expectedUsage = x509.ExtKeyUsageClientAuth
	}
	c := &tls.Config{
		MinVersion:             tls.VersionTLS13,
		MaxVersion:             tls.VersionTLS13,
		CurvePreferences:       []tls.CurveID{tls.X25519},
		NextProtos:             []string{protocol},
		SessionTicketsDisabled: true,
		Certificates:           []tls.Certificate{cert},
		// No DNS or public CA here. VerifyConnection authenticates the exact
		// single leaf on both sides. TLS itself verifies CertificateVerify.
		InsecureSkipVerify: role == Viewer,
		VerifyConnection: func(s tls.ConnectionState) error {
			if s.Version != tls.VersionTLS13 || s.DidResume || s.CurveID != tls.X25519 ||
				s.NegotiatedProtocol != protocol || len(s.PeerCertificates) != 1 {
				return ErrClosed
			}
			leaf := s.PeerCertificates[0]
			now := time.Now()
			if sha256.Sum256(leaf.Raw) != peer || leaf.IsCA || len(leaf.UnhandledCriticalExtensions) != 0 ||
				now.Before(leaf.NotBefore) || now.After(leaf.NotAfter) ||
				leaf.KeyUsage != x509.KeyUsageDigitalSignature || len(leaf.ExtKeyUsage) != 1 ||
				len(leaf.UnknownExtKeyUsage) != 0 || leaf.ExtKeyUsage[0] != expectedUsage {
				return ErrClosed
			}
			return nil
		},
	}
	if role == Broker {
		c.ClientAuth = tls.RequireAnyClientCert
	}
	return c
}

// Run owns wire (one side of net.Pipe). Cancel the context on any exit
// signal. authorize must use the protected control path and honor ctx.
// Only use may access payloads. Neither callback should retain its arguments.
func Run(ctx context.Context, role Role, wire net.Conn, authorize func(context.Context, Pin) (Grant, error), use func(*Session) error) error {
	var s Session
	closeStream := func() {
		s.conn.Store(nil)
		wire.Close()
	}
	stop := context.AfterFunc(ctx, closeStream)
	defer stop()
	defer closeStream()
	if role != Viewer && role != Broker || ctx.Err() != nil {
		return ErrClosed
	}
	cert, err := certificate(role)
	if err != nil {
		return ErrClosed
	}
	local := sha256.Sum256(cert.Certificate[0])
	g, err := authorize(ctx, local)
	if err != nil || len(g.Binding) == 0 || len(g.Binding) > 4096 ||
		g.Viewer == (Pin{}) || g.Broker == (Pin{}) || g.Viewer == g.Broker {
		return ErrClosed
	}
	own, peer := g.Viewer, g.Broker
	newConn := tls.Client
	if role == Broker {
		own, peer = g.Broker, g.Viewer
		newConn = tls.Server
	}
	if local != own {
		return ErrClosed
	}
	conn := newConn(wire, config(role, cert, peer))
	if conn.SetDeadline(time.Now().Add(30*time.Second)) != nil || conn.HandshakeContext(ctx) != nil {
		return ErrClosed
	}
	binding := bytes.Join([][]byte{g.Viewer[:], g.Broker[:], g.Binding}, nil)
	matched := bind(conn, role, binding)
	clear(binding)
	if !matched || conn.SetDeadline(time.Time{}) != nil {
		return ErrClosed
	}
	s.conn.Store(conn)
	if ctx.Err() != nil || use(&s) != nil || ctx.Err() != nil || s.conn.Load() == nil {
		return ErrClosed
	}
	return nil
}

type Session struct {
	conn               atomic.Pointer[tls.Conn]
	sending, receiving atomic.Bool
	sent, received     uint64
}
