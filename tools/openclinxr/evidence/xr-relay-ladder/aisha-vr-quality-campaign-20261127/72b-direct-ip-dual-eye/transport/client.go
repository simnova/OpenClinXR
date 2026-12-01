// Loopback client for Lane 72B: pinned WebTransport dial, pose/ping
// datagram uplink, per-eye unidirectional stream receive. Used by the
// ephemeral loopback tests, the Go bench, and the bench CLI subcommand.
package wt72b

import (
	"context"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/quic-go/quic-go"
	webtransport "github.com/quic-go/webtransport-go"
)

// recvScratch pools 32 KiB stream-read scratch buffers so the 90 Hz
// dual-eye receive path does not churn the GC every frame. Record buffers
// remain caller-owned (EyeFrame.Record).
var recvScratch = sync.Pool{New: func() any {
	b := make([]byte, 32<<10)
	return &b
}}

// Client is a pinned WebTransport viewer session.
type Client struct {
	T    *webtransport.Transport
	Sess *webtransport.Session
	URL  string
}

// Dial opens a pinned WebTransport session to url (e.g.
// https://127.0.0.1:PORT/72b). fingerprintDER is the hex SHA-256 of the DER
// leaf the server advertised; the TLS handshake fails closed on mismatch.
// serverName should be the literal IP the server bound.
func Dial(ctx context.Context, url, fingerprintDER, serverName string, origin string) (*Client, error) {
	want, err := hex.DecodeString(strings.TrimSpace(fingerprintDER))
	if err != nil || len(want) != sha256.Size {
		return nil, errors.New("wt72b: bad DER fingerprint (want 64 hex chars)")
	}
	tlsConf := &tls.Config{
		ServerName:         serverName,
		NextProtos:         []string{"h3"},
		InsecureSkipVerify: true,
		VerifyPeerCertificate: func(raw [][]byte, _ [][]*x509.Certificate) error {
			if len(raw) == 0 {
				return errors.New("wt72b: empty chain")
			}
			sum := sha256.Sum256(raw[0])
			if string(sum[:]) != string(want) {
				return errors.New("wt72b: leaf pin mismatch")
			}
			return nil
		},
	}
	t := &webtransport.Transport{
		TLSClientConfig: tlsConf,
		QUICConfig: &quic.Config{
			EnableDatagrams:                  true,
			EnableStreamResetPartialDelivery: true,
			InitialConnectionReceiveWindow:   8 << 20,
			MaxConnectionReceiveWindow:       32 << 20,
			InitialStreamReceiveWindow:       8 << 20,
			MaxStreamReceiveWindow:           16 << 20,
		},
	}
	hdr := http.Header{}
	if origin != "" {
		hdr.Set("Origin", origin)
	}
	_, sess, err := t.Dial(ctx, url, hdr)
	if err != nil {
		t.Close()
		return nil, fmt.Errorf("wt72b: dial: %w", err)
	}
	return &Client{T: t, Sess: sess, URL: url}, nil
}

// Close terminates the session and the underlying transport.
func (c *Client) Close() {
	if c.Sess != nil {
		_ = c.Sess.CloseWithError(0, "done")
	}
	if c.T != nil {
		_ = c.T.Close()
	}
}

// SendPose transmits one 280-byte Q72P datagram (fire-and-forget, no ACK).
func (c *Client) SendPose(p *Pose) error {
	return c.Sess.SendDatagram(MarshalPose(p))
}

// SendRawPose transmits pre-encoded pose bytes (tests/fixtures).
func (c *Client) SendRawPose(b []byte) error { return c.Sess.SendDatagram(b) }

// Ping sends one Q72T nonce and waits for its verbatim echo, returning the
// datagram ingress RTT. Poses are never gated on pings.
func (c *Client) Ping(ctx context.Context, nonce uint32) (time.Duration, error) {
	t0 := time.Now()
	ts := float64(t0.UnixNano()) / 1e6
	if err := c.Sess.SendDatagram(MarshalPing(nonce, ts)); err != nil {
		return 0, err
	}
	for {
		dg, err := c.Sess.ReceiveDatagram(ctx)
		if err != nil {
			return 0, err
		}
		if len(dg) != PingLen || string(dg[:4]) != MagicQ72T {
			continue // pose-path datagrams never arrive here; skip strays
		}
		if n, _, err := ParsePing(dg); err == nil && n == nonce {
			return time.Since(t0), nil
		}
	}
}

// EyeFrame is one received downstream record with transport timing.
// Transit spans AcceptUniStream return -> FIN fully read; ReadMs spans
// first payload byte -> FIN (payload delivery without accept wait).
type EyeFrame struct {
	Header  FrameHeader
	Record  []byte
	Transit time.Duration
	ReadMs  float64
}

// ReceiveEye accepts the next unidirectional stream and reads its single
// WIRE record through FIN, validating the full header + caps.
func (c *Client) ReceiveEye(ctx context.Context) (*EyeFrame, error) {
	t0 := time.Now()
	str, err := c.Sess.AcceptUniStream(ctx)
	if err != nil {
		return nil, err
	}
	buf := make([]byte, 0, 1<<16)
	tmpP := recvScratch.Get().(*[]byte)
	tmp := *tmpP
	defer recvScratch.Put(tmpP)
	var first time.Time
	for {
		n, rerr := str.Read(tmp)
		if n > 0 {
			if first.IsZero() {
				first = time.Now()
			}
			buf = append(buf, tmp[:n]...)
			if len(buf) > FrameHeaderLen+MaxHvcc+MaxAU {
				str.CancelRead(0)
				return nil, ErrAUCap
			}
		}
		if rerr != nil {
			if rerr == io.EOF {
				break
			}
			return nil, rerr
		}
	}
	h, err := ParseFrameHeader(buf)
	if err != nil {
		return nil, err
	}
	f := &EyeFrame{Header: h, Record: buf, Transit: time.Since(t0)}
	if !first.IsZero() {
		f.ReadMs = float64(time.Since(first)) / float64(time.Millisecond)
	}
	return f, nil
}
