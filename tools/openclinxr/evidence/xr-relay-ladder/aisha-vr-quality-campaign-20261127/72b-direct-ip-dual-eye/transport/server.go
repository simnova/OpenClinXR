// WebTransport server for Lane 72B: binary datagram pose ingress, per-frame
// unidirectional stream egress, single live viewer session, bounded queues.
//
// Production media path is the atomic stereo pair API (SendPair / BSendPair):
// both eyes share one capture seq/epoch/raster, enter the wire together with
// per-eye concurrent writes under a single offer->FIN deadline, and any
// failure (busy, no-session, one-eye write error, stale generation) demands a
// new synchronized key epoch instead of silently forwarding dependent deltas.
//
// The per-eye SendEye / BSendEye entry points remain strictly legacy
// diagnostic: bounded, never blocking, generation-fenced, and any drop or
// write failure re-arms the IDR/rekey signal so production gating stays safe.
package wt72b

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	"github.com/quic-go/quic-go"
	"github.com/quic-go/quic-go/http3"
	"github.com/quic-go/quic-go/qlog"
	webtransport "github.com/quic-go/webtransport-go"
)

// Defaults for bounded server behavior.
const (
	DefaultPath          = "/72b"
	DefaultQueuePerEye   = 8
	DefaultStreamTimeout = 250 * time.Millisecond
	DefaultSendRingCap   = 16384
	// DefaultPairTimeout is the single live offer->FIN deadline for one
	// atomic stereo pair (both opens + both writes + both FINs). At 90 Hz a
	// frame interval is ~11.1 ms; 30 ms is ~3 intervals: far below the legacy
	// 250 ms split timeouts (up to ~500 ms worst case) yet well above the
	// loopback open->FIN p95 (~3 ms).
	DefaultPairTimeout = 30 * time.Millisecond
)

// Pair admission errors. All drops are counted; rekey/busy/no-session are
// distinct so the native host can tell "send a new key epoch" from "invalid".
var (
	ErrBusy          = errors.New("wt72b: pair path busy (one live pair max)")
	ErrNoSession     = errors.New("wt72b: no live viewer session")
	ErrPairMismatch  = errors.New("wt72b: pair eyes must share seq/epoch/raster/keyness")
	ErrRekeyRequired = errors.New("wt72b: new synchronized key epoch required")
	ErrStalePair     = errors.New("wt72b: stale pair seq")
	ErrStaleGen      = errors.New("wt72b: stale transport generation")
)

// UnknownGen is the fail-closed sentinel for an unknown transport session
// generation (bridge not running). Never a valid Generation() value:
// generations start at 0 and bump per accepted session, so ^uint64(0) can
// never collide. Capture owners must fail closed on it, never send.
const UnknownGen = ^uint64(0)

// SingleEyeKeyMaxAU bounds an asymmetric one-eye key accepted during
// existing-epoch continuity (physics policy allows small keys). The key eye
// must carry prev=0 with AULen <= this bound while the other eye's delta
// dependency stays intact (prev == last sent). Fresh session/rekey still
// requires paired keys.
const SingleEyeKeyMaxAU = 500000

// Config controls the transport server. Bind must be an explicit IP:port
// (Direct IP); hostnames are rejected. No HTTP/WS media and no ADB are
// involved at any point: pose ingress is QUIC datagrams, video egress is
// per-frame unidirectional QUIC streams.
type Config struct {
	Bind           string
	CertFile       string
	KeyFile        string
	Path           string
	AllowedOrigins []string
	AllowCIDR      []string
	QueuePerEye    int
	StreamTimeout  time.Duration
	// PairTimeout bounds one atomic SendPair offer->FIN (both eyes). Zero
	// means DefaultPairTimeout.
	PairTimeout time.Duration
}

func (c *Config) withDefaults() Config {
	o := *c
	if o.Path == "" {
		o.Path = DefaultPath
	}
	if o.QueuePerEye <= 0 {
		o.QueuePerEye = DefaultQueuePerEye
	}
	if o.StreamTimeout <= 0 {
		o.StreamTimeout = DefaultStreamTimeout
	}
	if o.PairTimeout <= 0 {
		o.PairTimeout = DefaultPairTimeout
	}
	return o
}

func (c *Config) pairTimeout() time.Duration {
	if c.PairTimeout <= 0 {
		return DefaultPairTimeout
	}
	return c.PairTimeout
}

// Stats is a point-in-time snapshot of server counters.
//
// Legacy per-eye Sent/Drops cover the diagnostic SendEye path only.
// Production pair accounting is PairOffered/PairSent/PairDrops (pairs, not
// eyes). Pose ingress is split into PosesReceived (accepted new samples) vs
// PosesStale (reordered/duplicate, never overwriting the mailbox) so bench
// labels can distinguish upstream-sent from actually-received.
type Stats struct {
	SentL, SentR   uint64
	DropsL, DropsR uint64
	Rejected       uint64
	Malformed      uint64
	SendP50Ms      float64
	SendP95Ms      float64
	SendN          int
	HasPose        bool
	HasSession     bool

	PosesReceived uint64
	PosesStale    uint64
	Pings         uint64

	PairOffered   uint64
	PairSent      uint64
	PairDrops     uint64
	PairSendP50Ms float64
	PairSendP95Ms float64
	PairSendN     int

	// Isolated stage diagnostics (opt-in, see send_stage.go): SendPath is
	// the resolved Q72_DIAGNOSTIC_SEND_PATH treatment; DirectImmediate /
	// DirectFallback count immediate vs credit-wait stream opens (both
	// stay zero on the baseline path). The bounded per-pair stage trace
	// itself is read via SendStageTrace, not Stats (unbounded copy).
	SendPath        string
	DirectImmediate uint64
	DirectFallback  uint64
	BorrowedPairs   uint64

	RekeyRequired bool
	Generation    uint64
}

// queuedSlot tags a legacy diagnostic record with the session generation
// that admitted it. sendLoop discards slots whose generation != current, so
// media queued under an old viewer session never reaches a new viewer.
type queuedSlot struct {
	gen uint64
	rec []byte
}

// Server is a Lane 72B WebTransport endpoint.
type Server struct {
	cfg  Config
	nets []*net.IPNet

	wt   *webtransport.Server
	udp  net.PacketConn
	addr net.Addr

	ctx    context.Context
	cancel context.CancelFunc
	wg     sync.WaitGroup

	poseMu  sync.Mutex
	pose    [PoseLen]byte
	hasPose bool
	poseSeq uint32

	// needIDR is set on every newly accepted viewer session AND on every
	// transport failure (busy, write error, stale generation, legacy drop).
	// The next pose read ORs the fresh-IDR request flag (bit 0) into the
	// returned flags word so the host emits one synchronized key pair. It
	// clears on first read; rejections re-arm it.
	needIDR atomic.Bool

	queues [2]chan queuedSlot
	drops  [2]atomic.Uint64
	sent   [2]atomic.Uint64

	sessMu sync.Mutex
	sess   *webtransport.Session

	// generation fences media across viewer sessions. Bumped on every newly
	// accepted session; every queued or in-flight pair carries the generation
	// observed at admission and is discarded when it no longer matches.
	generation atomic.Uint64

	rejected  atomic.Uint64
	malformed atomic.Uint64

	posesReceived atomic.Uint64
	posesStale    atomic.Uint64
	pings         atomic.Uint64

	durMu sync.Mutex
	durMs []float64 // ring of server-side legacy open-to-FIN call durations

	// Production pair gate. Guarded by pairMu except pairInFlight which is
	// the nonblocking try-lock (no waits for busy before media).
	pairMu        sync.Mutex
	lastPairSeq   uint32
	lastPairEpoch uint32
	rekeyRequired bool
	pairInFlight  atomic.Bool

	pairOffered atomic.Uint64
	pairSent    atomic.Uint64
	pairDrops   atomic.Uint64
	pairDurMu   sync.Mutex
	pairDurMs   []float64 // ring of successful pair offer->FIN durations

	// Isolated stage diagnostics (opt-in, see send_stage.go). sendPath is
	// resolved once at construction, never on the pair path. trace is one
	// preallocated bounded record slice (nil unless armed); the pair path
	// only fills slots, never logs or allocates. Counters distinguish
	// immediate opens from credit-wait fallbacks in direct-open mode.
	sendPath        SendPathMode
	traceMu         sync.Mutex
	trace           []SendStageSample
	traceNext       int
	directImmediate atomic.Uint64
	directFallback  atomic.Uint64

	// Default-off Darwin scheduling bundle (Q72_SCHED_BUNDLE). Resolved once
	// at construction, never on the pair path. When armed, Start holds one
	// retained NSProcessInfo UserInitiated|LatencyCritical activity for the
	// Server lifetime (ended in Stop). The pacer thread (fixture-replay) and
	// the pinned quic-go sendQueue.Run worker each elevate their own thread
	// (LockOSThread + verified USER_INTERACTIVE). Disabled path is silent.
	schedArmed         bool
	schedActivityToken uintptr

	// Default-off pacer bundle (Q72_PACER_BUNDLE, Track 1). Resolved once
	// at construction, never on the pair path. When armed, the release loop
	// uses native mach_wait_until pacing and SendPairBorrowed zero-copy.
	pacerArmed   bool
	borrowedPairs atomic.Uint64
}

// checkLeafLifetime fails closed: the lane requires a short-lived ECDSA leaf
// (at most MaxCertDays). Generation clamps this, but a hand-supplied cert/key
// pair must be validated at load too.
func checkLeafLifetime(cert tls.Certificate) error {
	if len(cert.Certificate) == 0 {
		return errors.New("wt72b: empty cert chain")
	}
	leaf, err := x509.ParseCertificate(cert.Certificate[0])
	if err != nil {
		return fmt.Errorf("wt72b: parse leaf: %w", err)
	}
	now := time.Now()
	if now.After(leaf.NotAfter) || now.Before(leaf.NotBefore.Add(-5*time.Minute)) {
		return fmt.Errorf("wt72b: leaf not currently valid (notBefore=%v notAfter=%v)",
			leaf.NotBefore, leaf.NotAfter)
	}
	if leaf.NotAfter.Sub(leaf.NotBefore) > time.Duration(MaxCertDays)*24*time.Hour+10*time.Minute {
		return fmt.Errorf("wt72b: leaf lifetime %v exceeds %d-day ceiling",
			leaf.NotAfter.Sub(leaf.NotBefore), MaxCertDays)
	}
	return nil
}

// checkLeafFile is the fail-closed PEM entry point used by NewServer/Start.
func checkLeafFile(certFile, keyFile string) error {
	pemB, err := os.ReadFile(certFile)
	if err != nil {
		return err
	}
	blk, _ := pem.Decode(pemB)
	if blk == nil {
		return errors.New("wt72b: cert PEM decode failed")
	}
	leaf, err := x509.ParseCertificate(blk.Bytes)
	if err != nil {
		return fmt.Errorf("wt72b: parse leaf PEM: %w", err)
	}
	now := time.Now()
	if now.After(leaf.NotAfter) {
		return fmt.Errorf("wt72b: leaf expired %v", leaf.NotAfter)
	}
	if leaf.NotAfter.Sub(leaf.NotBefore) > time.Duration(MaxCertDays)*24*time.Hour+10*time.Minute {
		return fmt.Errorf("wt72b: leaf lifetime exceeds %d-day ceiling", MaxCertDays)
	}
	return nil
}

// NewServer validates cfg (explicit IP bind, cert/key present and short-lived)
// without opening sockets.
func NewServer(c Config) (*Server, error) {
	cfg := c.withDefaults()
	host, _, err := net.SplitHostPort(cfg.Bind)
	if err != nil {
		return nil, fmt.Errorf("wt72b: bad bind %q: %w", cfg.Bind, err)
	}
	if ip := net.ParseIP(host); ip == nil {
		return nil, fmt.Errorf("wt72b: bind host must be an explicit IP literal, got %q", host)
	}
	var nets []*net.IPNet
	for _, cidr := range cfg.AllowCIDR {
		_, n, err := net.ParseCIDR(cidr)
		if err != nil {
			if ip := net.ParseIP(cidr); ip != nil {
				n = &net.IPNet{IP: ip, Mask: net.CIDRMask(len(ip)*8, len(ip)*8)}
			} else {
				return nil, fmt.Errorf("wt72b: bad allow-cidr %q", cidr)
			}
		}
		nets = append(nets, n)
	}
	if cfg.CertFile == "" || cfg.KeyFile == "" {
		return nil, errors.New("wt72b: cert and key files required")
	}
	if _, err := LoadServerTLS(cfg.CertFile, cfg.KeyFile); err != nil {
		return nil, fmt.Errorf("wt72b: load cert: %w", err)
	}
	if err := checkLeafFile(cfg.CertFile, cfg.KeyFile); err != nil {
		return nil, err
	}
	s := &Server{cfg: cfg, nets: nets}
	s.queues[0] = make(chan queuedSlot, cfg.QueuePerEye)
	s.queues[1] = make(chan queuedSlot, cfg.QueuePerEye)
	mode, err := resolveSendPath()
	if err != nil {
		return nil, err
	}
	s.sendPath = mode
	armed, err := SchedBundleEnabled()
	if err != nil {
		return nil, err
	}
	s.schedArmed = armed
	if armed && mode != SendPathBaseline {
		return nil, fmt.Errorf("wt72b: Q72_SCHED_BUNDLE=1 requires baseline two-stream path (Q72_DIAGNOSTIC_SEND_PATH unset/baseline), got %q", mode.String())
	}
	pacerOn, err := PacerBundleEnabled()
	if err != nil {
		return nil, err
	}
	if pacerOn {
		if err := pacerBundleSupported(); err != nil {
			return nil, err
		}
		if armed {
			return nil, fmt.Errorf("wt72b: Q72_PACER_BUNDLE=1 requires Q72_SCHED_BUNDLE off (got on)")
		}
		if mode != SendPathBaseline {
			return nil, fmt.Errorf("wt72b: Q72_PACER_BUNDLE=1 requires baseline two-stream path, got %q", mode.String())
		}
		if gcOn, gerr := GCDiagnosticEnabled(); gerr != nil {
			return nil, gerr
		} else if gcOn {
			return nil, fmt.Errorf("wt72b: Q72_PACER_BUNDLE=1 forbids Q72_GC_DIAGNOSTIC=1 (observer-only, never with treatment)")
		}
	}
	s.pacerArmed = pacerOn
	return s, nil
}

// Start binds the explicit IP (port 0 allowed for ephemeral loopback tests),
// begins serving WebTransport, and launches per-eye sender loops.
func (s *Server) Start(parent context.Context) (net.Addr, error) {
	cert, err := LoadServerTLS(s.cfg.CertFile, s.cfg.KeyFile)
	if err != nil {
		return nil, err
	}
	if err := checkLeafLifetime(cert); err != nil {
		return nil, err
	}
	udpAddr, err := net.ResolveUDPAddr("udp", s.cfg.Bind)
	if err != nil {
		return nil, err
	}
	conn, err := net.ListenUDP("udp", udpAddr)
	if err != nil {
		return nil, err
	}
	// Lab-only opt-in (default silent): Q72_DIAGNOSTIC_INTERACTIVE_VIDEO=1
	// marks this existing QUIC UDP socket SO_NET_SERVICE_TYPE=VI(3) on
	// darwin and verifies the readback. Any failure closes the socket and
	// fails Start with no network mutation beyond this socket.
	if marker, derr := applyDiagnosticSocketService(conn); derr != nil {
		_ = conn.Close()
		return nil, derr
	} else if marker != "" {
		fmt.Fprintf(os.Stderr, "wt72b: %s\n", marker)
	}
	// Default-off scheduling bundle: when armed, hold one retained
	// NSProcessInfo UserInitiated|LatencyCritical activity for the Server
	// lifetime. Fail-closed: unsupported/rejected setup closes the socket
	// and fails Start with no silent fallback. Disabled path stays silent.
	if s.schedArmed {
		tok, aerr := beginSchedActivity()
		if aerr != nil {
			_ = conn.Close()
			return nil, aerr
		}
		s.schedActivityToken = tok
		fmt.Fprintf(os.Stderr, "q72-sched bundle=on activity=begin sendPath=%s pairTimeout=%s\n", s.sendPath.String(), s.cfg.pairTimeout().String())
	}
	s.udp = conn
	s.addr = conn.LocalAddr()

	mux := http.NewServeMux()
	mux.HandleFunc(s.cfg.Path, s.handleSession)

	tlsConf := &tls.Config{
		Certificates: []tls.Certificate{cert},
		NextProtos:   []string{"h3"},
	}
	// Generous flow-control windows: at 60 Mbps dual-eye the wire holds
	// ~1 MB in flight; small defaults would stall OpenUniStreamSync and
	// inflate send latency with connection-level backpressure.
	const win = 8 << 20
	s.wt = &webtransport.Server{
		H3: &http3.Server{
			Handler:   mux,
			TLSConfig: tlsConf,
			QUICConfig: &quic.Config{
				EnableDatagrams:                true,
				InitialConnectionReceiveWindow: win,
				MaxConnectionReceiveWindow:     4 * win,
				InitialStreamReceiveWindow:     win,
				MaxStreamReceiveWindow:         2 * win,
				// Opt-in QUIC qlog observer only: when QLOGDIR is set,
				// qlog.DefaultConnectionTracer (pinned quic-go v0.66.0)
				// writes one buffered .sqlog per connection on a separate
				// writer arm; when QLOGDIR is unset it returns nil and the
				// normal app, callbacks, and wire behavior are unchanged.
				Tracer: qlog.DefaultConnectionTracer,
			},
		},
		CheckOrigin: s.checkOrigin,
	}
	s.ctx, s.cancel = context.WithCancel(parent)
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		_ = s.wt.Serve(conn)
	}()
	for eye := 0; eye < 2; eye++ {
		s.wg.Add(1)
		go s.sendLoop(eye)
	}
	return s.addr, nil
}

// Addr returns the bound address (concrete port after Start).
func (s *Server) Addr() net.Addr { return s.addr }

// Stop shuts down the server and drains sender loops.
func (s *Server) Stop() {
	if s.cancel != nil {
		s.cancel()
	}
	if s.wt != nil {
		_ = s.wt.Close()
	}
	if s.udp != nil {
		_ = s.udp.Close()
	}
	s.wg.Wait()
	if s.schedArmed && s.schedActivityToken != 0 {
		endSchedActivity(s.schedActivityToken)
		s.schedActivityToken = 0
		fmt.Fprintf(os.Stderr, "q72-sched bundle=on activity=end\n")
	}
	s.sessMu.Lock()
	s.sess = nil
	s.sessMu.Unlock()
}

func (s *Server) checkOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true // non-browser client (Go loopback bench, native host)
	}
	for _, o := range s.cfg.AllowedOrigins {
		if o == origin {
			return true
		}
	}
	return false
}

func (s *Server) clientAllowed(r *http.Request) bool {
	if len(s.nets) == 0 {
		return true
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	for _, n := range s.nets {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

func (s *Server) currentSession() *webtransport.Session {
	s.sessMu.Lock()
	defer s.sessMu.Unlock()
	return s.sess
}

// Generation returns the real current transport session generation without
// touching Stats (Stats sorts latency rings; this is a single atomic load).
// It starts at 0 and bumps on every newly accepted viewer session. A capture
// owner binds this value at render/encode time and passes it back to
// SendPairGen; UnknownGen means not running (fail closed, never send).
func (s *Server) Generation() uint64 {
	return s.generation.Load()
}

// drainLegacy discards queued diagnostic records (counted as drops) so media
// admitted under an old generation never reaches a new viewer.
func (s *Server) drainLegacy() {
	for eye := 0; eye < 2; eye++ {
		for {
			select {
			case <-s.queues[eye]:
				s.drops[eye].Add(1)
			default:
				goto next
			}
		}
	next:
	}
}

// armRekey demands a new synchronized key epoch and surfaces the IDR request
// to the native host through the next pose read.
func (s *Server) armRekey() {
	s.pairMu.Lock()
	s.rekeyRequired = true
	s.pairMu.Unlock()
	s.needIDR.Store(true)
}

// NeedsRekey reports whether the server currently demands a new synchronized
// key epoch (fresh session or transport failure). Surfaced to the native
// host alongside the BReadPose IDR flag.
func (s *Server) NeedsRekey() bool {
	s.pairMu.Lock()
	r := s.rekeyRequired
	s.pairMu.Unlock()
	return r || s.needIDR.Load()
}

func (s *Server) handleSession(w http.ResponseWriter, r *http.Request) {
	if !s.clientAllowed(r) {
		http.Error(w, "lane72b: client not allowed", http.StatusForbidden)
		return
	}
	// Explicit pre-Upgrade origin check: a rejection inside Upgrade would
	// return without an HTTP status, which the dialer would misread as a
	// bare 200 on the CONNECT. Fail closed here with a real status.
	if !s.checkOrigin(r) {
		s.rejected.Add(1)
		http.Error(w, "lane72b: origin not allowed", http.StatusForbidden)
		return
	}
	if cur := s.currentSession(); cur != nil {
		select {
		case <-cur.Context().Done():
		default:
			// One live viewer at a time: reject the new session, keep the old.
			s.rejected.Add(1)
			http.Error(w, "lane72b: viewer session busy", http.StatusTooManyRequests)
			return
		}
	}
	sess, err := s.wt.Upgrade(w, r)
	if err != nil {
		return
	}
	s.sessMu.Lock()
	s.sess = sess
	s.sessMu.Unlock()
	// Fresh session fence: bump generation, discard any media admitted under
	// the old generation, then demand one synchronized key pair. The host
	// learns this through the pose-read IDR flag and NeedsRekey. Source
	// history clears so a reconnected browser reusing seq 1 is accepted as
	// a new stream; the generation fence (not seq order) drops late old-gen
	// completions.
	s.generation.Add(1)
	s.drainLegacy()
	s.pairMu.Lock()
	s.lastPairSeq = 0
	s.lastPairEpoch = 0
	s.rekeyRequired = true
	s.pairMu.Unlock()
	s.needIDR.Store(true)
	defer func() {
		s.sessMu.Lock()
		if s.sess == sess {
			s.sess = nil
		}
		s.sessMu.Unlock()
		_ = sess.CloseWithError(0, "done")
	}()
	for {
		select {
		case <-s.ctx.Done():
			return
		default:
		}
		dg, err := sess.ReceiveDatagram(s.ctx)
		if err != nil {
			return
		}
		s.onDatagram(sess, dg)
	}
}

// seqIsNewer reports whether a is a newer serial number than b (RFC-1982
// style wraparound-safe comparison for the uint32 pose sequence).
func seqIsNewer(a, b uint32) bool {
	return a != b && (a-b) < (1<<31)
}

func (s *Server) onDatagram(sess *webtransport.Session, dg []byte) {
	// Peer fence: datagrams are only honored from the currently live session.
	// A lingering old session (or a second page racing the handoff) can never
	// overwrite the mailbox or inject RTT noise.
	if sess != s.currentSession() {
		s.rejected.Add(1)
		return
	}
	switch {
	case len(dg) == PoseLen && string(dg[:4]) == MagicQ72P:
		p, err := ParsePose(dg)
		if err != nil {
			s.malformed.Add(1)
			return
		}
		if p.Seq == 0 {
			s.malformed.Add(1)
			return
		}
		s.poseMu.Lock()
		if s.hasPose && !seqIsNewer(p.Seq, s.poseSeq) {
			// Reordered or duplicate delivery: keep the newer sample, count
			// the stale one. The mailbox is monotonic per session.
			s.poseMu.Unlock()
			s.posesStale.Add(1)
			return
		}
		copy(s.pose[:], dg)
		s.hasPose = true
		s.poseSeq = p.Seq
		s.poseMu.Unlock()
		s.posesReceived.Add(1)
	case len(dg) == PingLen && string(dg[:4]) == MagicQ72T:
		if _, _, err := ParsePing(dg); err != nil {
			s.malformed.Add(1)
			return
		}
		s.pings.Add(1)
		// RTT echo only: verbatim, never gates a pose. 16 bytes; the send is
		// bounded by the datagram path and timed out by the client's context.
		echo := append([]byte(nil), dg...)
		_ = sess.SendDatagram(echo)
	default:
		s.malformed.Add(1)
	}
}

// LatestPose copies the latest stored Q72P datagram into out (must hold 280
// bytes) and returns PoseLen. If no pose has arrived it returns 0. When a new
// viewer session started (or a transport failure armed rekey) since the last
// read, the fresh-IDR request flag (bit 0) is OR'd into the flags word and
// the pending signal clears. Rejections re-arm it.
func (s *Server) LatestPose(out []byte) int {
	if len(out) < PoseLen {
		return -1
	}
	s.poseMu.Lock()
	defer s.poseMu.Unlock()
	if !s.hasPose {
		return 0
	}
	copy(out, s.pose[:])
	if s.needIDR.Swap(false) {
		fl := binary.LittleEndian.Uint32(out[16:20]) | PoseFlagsBitIDR
		binary.LittleEndian.PutUint32(out[16:20], fl)
	}
	return PoseLen
}

// SendEye is the legacy diagnostic per-eye path. It validates a complete WIRE
// frame record, copies it, and enqueues it for asynchronous stream egress on
// its eye lane. It never blocks: with no live session the record is dropped
// (counted) immediately; when full, the oldest queued record is dropped
// (counted, re-arming rekey so a silently replaced HEVC reference can never
// be forwarded as continuous) and the loop retries without waiting; if still
// full the incoming record is dropped (counted). Production media must use
// SendPair. Returns the eye index or an error.
func (s *Server) SendEye(rec []byte) (int, error) {
	h, err := ParseFrameHeader(rec)
	if err != nil {
		return -1, err
	}
	eye := int(h.Eye)
	if s.currentSession() == nil {
		s.drops[eye].Add(1)
		return eye, nil
	}
	cp := append([]byte(nil), rec...)
	slot := queuedSlot{gen: s.generation.Load(), rec: cp}
	q := s.queues[eye]
	select {
	case q <- slot:
		return eye, nil
	default:
	}
	// Full: drop the oldest (counted) to preserve latest-frame-wins, and arm
	// rekey because an HEVC dependency may just have been replaced.
	select {
	case <-q:
		s.drops[eye].Add(1)
		s.armRekey()
	default:
	}
	select {
	case q <- slot:
		return eye, nil
	default:
		// Still full under concurrent producers: drop the incoming record
		// (counted) rather than ever blocking the encoder thread.
		s.drops[eye].Add(1)
		s.armRekey()
		return eye, nil
	}
}

// pairMismatch validates that two parsed headers form one atomic stereo pair.
// Epoch stays common for exact pair identity; per-eye reset is implicit in
// that stream's key flag and prev=0. Matched keyness is the default; a single
// small key in an existing epoch is admitted by SendPair (bounded, dependency
// intact), not here.
func pairMismatch(l, r FrameHeader) error {
	if l.PoseSeq == 0 || r.PoseSeq == 0 {
		return fmt.Errorf("%w: zero seq", ErrPairMismatch)
	}
	if l.PoseSeq != r.PoseSeq {
		return fmt.Errorf("%w: seq L=%d R=%d", ErrPairMismatch, l.PoseSeq, r.PoseSeq)
	}
	if l.Epoch != r.Epoch {
		return fmt.Errorf("%w: epoch L=%d R=%d", ErrPairMismatch, l.Epoch, r.Epoch)
	}
	if l.CodedW != r.CodedW || l.CodedH != r.CodedH {
		return fmt.Errorf("%w: raster L=%dx%d R=%dx%d",
			ErrPairMismatch, l.CodedW, l.CodedH, r.CodedW, r.CodedH)
	}
	if l.IsKey() != r.IsKey() {
		return fmt.Errorf("%w: mixed key/delta", ErrPairMismatch)
	}
	return nil
}

// pairCommon validates seq/epoch/raster identity without keyness, so SendPair
// can apply the bounded single-eye exception (existing epoch only) while
// preserving all other invalid-corner rejections.
func pairCommon(l, r FrameHeader) error {
	if l.PoseSeq == 0 || r.PoseSeq == 0 {
		return fmt.Errorf("%w: zero seq", ErrPairMismatch)
	}
	if l.PoseSeq != r.PoseSeq {
		return fmt.Errorf("%w: seq L=%d R=%d", ErrPairMismatch, l.PoseSeq, r.PoseSeq)
	}
	if l.Epoch != r.Epoch {
		return fmt.Errorf("%w: epoch L=%d R=%d", ErrPairMismatch, l.Epoch, r.Epoch)
	}
	if l.CodedW != r.CodedW || l.CodedH != r.CodedH {
		return fmt.Errorf("%w: raster L=%dx%d R=%dx%d",
			ErrPairMismatch, l.CodedW, l.CodedH, r.CodedW, r.CodedH)
	}
	return nil
}

// SendPair admits one atomic stereo pair with the generation observed at
// entry (compat/CLI path). Production capture owners must use SendPairGen
// with the generation bound at render/encode time instead: entry-time
// capture cannot fence a session turnover that happened between render and
// offer. See SendPairGen.
func (s *Server) SendPair(lrec, rrec []byte) error {
	return s.SendPairGen(s.generation.Load(), lrec, rrec)
}

// SendPairGen admits one atomic stereo pair fenced by the caller-bound
// capture generation (the Generation() value observed when the frames were
// rendered/encoded, not at wire entry). UnknownGen or any mismatch with the
// current generation fails closed: the pair is dropped (counted), rekey is
// armed, and no bytes reach the new viewer. All other gates (seq/epoch/
// raster/keyness, single-eye bounds, rekey, stale, busy, open/write fences)
// are identical to the legacy path.
func (s *Server) SendPairGen(gen uint64, lrec, rrec []byte) error {
	return s.sendPairGenInner(gen, lrec, rrec, false)
}

// sendPairGenInner is the shared pair admission + wire path. borrowed=false
// (ordinary callers) defensively copies both records before touching the
// wire; borrowed=true (SendPairBorrowed only, pacer bundle armed) passes the
// immutable caller buffers straight into the synchronous QUIC Write calls,
// which copy into pooled STREAM frames before returning (pinned quic-go
// v0.66.0 send_stream.go getDataForWriting/newPooledStreamFrame). No mutable
// pool or rekey helpers are exposed.
func (s *Server) sendPairGenInner(gen uint64, lrec, rrec []byte, borrowed bool) error {
	if gen == UnknownGen {
		s.pairDrops.Add(1)
		return ErrNoSession
	}
	if gen != s.generation.Load() {
		s.pairDrops.Add(1)
		s.armRekey()
		return ErrStaleGen
	}
	lh, err := ParseFrameHeader(lrec)
	if err != nil {
		return err
	}
	rh, err := ParseFrameHeader(rrec)
	if err != nil {
		return err
	}
	if lh.Eye != EyeLeft || rh.Eye != EyeRight {
		return fmt.Errorf("%w: eyes must be L+R in order", ErrPairMismatch)
	}
	if err := pairCommon(lh, rh); err != nil {
		s.pairDrops.Add(1)
		return err
	}
	bothKey := lh.IsKey() && rh.IsKey()
	bothDelta := !lh.IsKey() && !rh.IsKey()
	mixed := !bothKey && !bothDelta
	s.pairOffered.Add(1)
	seq, epoch := lh.PoseSeq, lh.Epoch

	s.pairMu.Lock()
	if s.rekeyRequired {
		// Fresh session / recovery: both keys required, strictly newer
		// epoch, ordered actual previous references (prev < seq and either
		// reset 0 or actual prior). Single-eye keys never clear recovery.
		if !bothKey || epoch <= s.lastPairEpoch {
			s.pairMu.Unlock()
			s.pairDrops.Add(1)
			s.needIDR.Store(true)
			if mixed {
				return ErrPairMismatch
			}
			return ErrRekeyRequired
		}
		if lh.PrevEncodedSeq >= seq || rh.PrevEncodedSeq >= seq {
			s.pairMu.Unlock()
			s.pairDrops.Add(1)
			s.needIDR.Store(true)
			return ErrRekeyRequired
		}
		if s.lastPairSeq == 0 {
			if lh.PrevEncodedSeq != 0 || rh.PrevEncodedSeq != 0 {
				s.pairMu.Unlock()
				s.pairDrops.Add(1)
				s.needIDR.Store(true)
				return ErrRekeyRequired
			}
		}
		// Ordered actual previous references: prev < seq already checked
		// above; seq-newer-than-last is enforced by the stale gate below.
		// Skipped poses stay legal (prev need not equal last); deltas are
		// still rejected here because both keys are required while rekey.
	}
	if !s.rekeyRequired && mixed {
		// Existing-epoch only: epoch must already be the continuity epoch,
		// key eye bounded with prev=0, delta eye dependency intact.
		if epoch != s.lastPairEpoch || s.lastPairEpoch == 0 || s.lastPairSeq == 0 {
			s.pairMu.Unlock()
			s.pairDrops.Add(1)
			return ErrPairMismatch
		}
		var kh, dh FrameHeader
		if lh.IsKey() {
			kh, dh = lh, rh
		} else {
			kh, dh = rh, lh
		}
		if kh.PrevEncodedSeq != 0 || kh.AULen > SingleEyeKeyMaxAU {
			s.pairMu.Unlock()
			s.pairDrops.Add(1)
			return ErrPairMismatch
		}
		if dh.PrevEncodedSeq != s.lastPairSeq || dh.PrevEncodedSeq >= seq {
			s.pairMu.Unlock()
			s.pairDrops.Add(1)
			return ErrPairMismatch
		}
		if kh.PrevEncodedSeq >= seq {
			s.pairMu.Unlock()
			s.pairDrops.Add(1)
			return ErrPairMismatch
		}
	}
	if s.rekeyRequired {
		// Rekey gate already validated above; fall through to stale check.
	}
	if s.lastPairSeq != 0 && !seqIsNewer(seq, s.lastPairSeq) {
		s.pairMu.Unlock()
		s.pairDrops.Add(1)
		return ErrStalePair
	}
	s.pairMu.Unlock()

	// No waits for busy before media: single live in-flight pair max.
	if !s.pairInFlight.CompareAndSwap(false, true) {
		s.pairDrops.Add(1)
		s.armRekey()
		return ErrBusy
	}
	defer s.pairInFlight.Store(false)

	sess := s.currentSession()
	if sess == nil {
		s.pairDrops.Add(1)
		return ErrNoSession
	}
	// A generation change between admission and wire entry means the viewer
	// session turned over: discard, do not send stale media onward.
	if gen != s.generation.Load() || sess != s.currentSession() {
		s.pairDrops.Add(1)
		s.armRekey()
		return ErrNoSession
	}

	lcp := lrec
	rcp := rrec
	if !borrowed {
		lcp = append([]byte(nil), lrec...)
		rcp = append([]byte(nil), rrec...)
	} else {
		s.borrowedPairs.Add(1)
	}
	timeout := s.cfg.pairTimeout()
	t0 := time.Now()
	deadline := t0.Add(timeout)
	ctx, cancel := context.WithTimeout(s.ctx, timeout)
	defer cancel()

	// Diagnostic pair-stream arm: one uni stream per stereo pair (L record
	// then R record concatenated, no other payload bytes, one Close). All
	// gates above (generation, pair identity, rekey/stale/busy, session)
	// are identical; only packetization changes. Same ctx/deadline/cutoff.
	if s.sendPath == SendPathPairStream {
		sres := s.openPairSingleStream(sess, ctx, t0)
		if sres.err != nil {
			if sres.str != nil {
				sres.str.CancelWrite(1)
			}
			s.pairDrops.Add(1)
			s.armRekey()
			s.recordStage(SendStageSample{Seq: seq, OpenNs: sres.openNs, WriteMaxNs: -1, CloseMaxNs: -1})
			return fmt.Errorf("wt72b: pair open single: %w", sres.err)
		}
		if gen != s.generation.Load() || sess != s.currentSession() {
			sres.str.CancelWrite(1)
			s.pairDrops.Add(1)
			s.armRekey()
			return ErrNoSession
		}
		_ = sres.str.SetWriteDeadline(deadline)
		w0 := time.Now()
		var werr error
		if _, werr = sres.str.Write(lcp); werr == nil {
			_, werr = sres.str.Write(rcp)
		}
		wNs := time.Since(w0).Nanoseconds()
		c0 := time.Now()
		cerr := sres.str.Close()
		cNs := time.Since(c0).Nanoseconds()
		dt := time.Since(t0)
		s.recordStage(SendStageSample{Seq: seq, OpenNs: sres.openNs, WriteMaxNs: wNs, CloseMaxNs: cNs})
		if werr != nil || cerr != nil {
			sres.str.CancelWrite(1)
			s.pairDrops.Add(1)
			s.armRekey()
			if werr != nil {
				return fmt.Errorf("wt72b: pair write single: %w", werr)
			}
			return fmt.Errorf("wt72b: pair close single: %w", cerr)
		}
		if gen != s.generation.Load() || sess != s.currentSession() {
			s.pairDrops.Add(1)
			s.armRekey()
			return ErrNoSession
		}
		s.pairMu.Lock()
		s.lastPairSeq = seq
		s.lastPairEpoch = epoch
		if lh.IsKey() && rh.IsKey() {
			s.rekeyRequired = false
		}
		s.pairMu.Unlock()
		s.pairSent.Add(1)
		s.drainLegacy()
		s.recordPairDur(float64(dt) / float64(time.Millisecond))
		return nil
	}

	ores := s.openPairStreams(sess, ctx, t0)
	type openRes struct {
		str *webtransport.SendStream
		err error
	}
	lr := openRes{ores.lstr, ores.lerr}
	rr := openRes{ores.rstr, ores.rerr}
	openNs, pairDirect := ores.openNs, ores.direct
	if lr.err != nil || rr.err != nil {
		if lr.str != nil {
			lr.str.CancelWrite(1)
		}
		if rr.str != nil {
			rr.str.CancelWrite(1)
		}
		s.pairDrops.Add(1)
		s.armRekey()
		s.recordStage(SendStageSample{Seq: seq, OpenNs: openNs, WriteMaxNs: -1, CloseMaxNs: -1})
		if lr.err != nil {
			return fmt.Errorf("wt72b: pair open L: %w", lr.err)
		}
		return fmt.Errorf("wt72b: pair open R: %w", rr.err)
	}
	// Session may have turned over during open: abort rather than bridging
	// viewer generations on one pair.
	if gen != s.generation.Load() || sess != s.currentSession() {
		lr.str.CancelWrite(1)
		rr.str.CancelWrite(1)
		s.pairDrops.Add(1)
		s.armRekey()
		return ErrNoSession
	}
	_ = lr.str.SetWriteDeadline(deadline)
	_ = rr.str.SetWriteDeadline(deadline)
	type wres struct {
		err      error
		wNs, cNs int64 // host-monotonic Write elapsed, Close elapsed
	}
	lwch := make(chan wres, 1)
	rwch := make(chan wres, 1)
	go func() {
		w0 := time.Now()
		_, werr := lr.str.Write(lcp)
		wNs := time.Since(w0).Nanoseconds()
		c0 := time.Now()
		cerr := lr.str.Close()
		cNs := time.Since(c0).Nanoseconds()
		if werr != nil {
			lwch <- wres{werr, wNs, cNs}
			return
		}
		lwch <- wres{cerr, wNs, cNs}
	}()
	go func() {
		w0 := time.Now()
		_, werr := rr.str.Write(rcp)
		wNs := time.Since(w0).Nanoseconds()
		c0 := time.Now()
		cerr := rr.str.Close()
		cNs := time.Since(c0).Nanoseconds()
		if werr != nil {
			rwch <- wres{werr, wNs, cNs}
			return
		}
		rwch <- wres{cerr, wNs, cNs}
	}()
	lw := <-lwch
	rw := <-rwch
	dt := time.Since(t0)
	s.recordStage(SendStageSample{Seq: seq, OpenNs: openNs, WriteMaxNs: max(lw.wNs, rw.wNs), CloseMaxNs: max(lw.cNs, rw.cNs), Direct: pairDirect})
	if lw.err != nil || rw.err != nil {
		// Abort the stale side explicitly; a half-sent pair must never read
		// as a complete stereo update downstream.
		lr.str.CancelWrite(1)
		rr.str.CancelWrite(1)
		s.pairDrops.Add(1)
		s.armRekey()
		if lw.err != nil {
			return fmt.Errorf("wt72b: pair write L: %w", lw.err)
		}
		return fmt.Errorf("wt72b: pair write R: %w", rw.err)
	}
	// Late generation fence: the pair completed but the session turned over
	// mid-write. Count it as delivered-or-fenced? It reached the old viewer;
	// the new viewer must still start from a fresh key, so arm rekey and do
	// not bless the pair as the continuity point.
	if gen != s.generation.Load() || sess != s.currentSession() {
		s.pairDrops.Add(1)
		s.armRekey()
		return ErrNoSession
	}
	s.pairMu.Lock()
	s.lastPairSeq = seq
	s.lastPairEpoch = epoch
	if lh.IsKey() && rh.IsKey() {
		s.rekeyRequired = false
	}
	s.pairMu.Unlock()
	s.pairSent.Add(1)
	// Production traffic bypasses the legacy diagnostic queues; discard any
	// interleaved diagnostic records so the wire carries pair traffic only.
	s.drainLegacy()
	s.recordPairDur(float64(dt) / float64(time.Millisecond))
	return nil
}

func (s *Server) sendLoop(eye int) {
	defer s.wg.Done()
	q := s.queues[eye]
	for {
		select {
		case <-s.ctx.Done():
			return
		case slot := <-q:
			s.sendOne(eye, slot)
		}
	}
}

// sendOne transmits exactly one legacy diagnostic WIRE record on its own
// unidirectional stream (one data frame + FIN) with a single bounded lifetime
// measured from sendLoop handoff (open and writes share one deadline, not
// split timeouts). Stale generations are discarded before touching the wire;
// any open/write failure arms rekey so one-eye async loss pauses the stereo
// chain instead of drifting mono.
func (s *Server) sendOne(eye int, slot queuedSlot) {
	if slot.gen != s.generation.Load() {
		s.drops[eye].Add(1)
		return
	}
	sess := s.currentSession()
	if sess == nil {
		s.drops[eye].Add(1)
		return
	}
	t0 := time.Now()
	deadline := t0.Add(s.cfg.StreamTimeout)
	ctx, cancel := context.WithTimeout(s.ctx, s.cfg.StreamTimeout)
	defer cancel()
	str, err := sess.OpenUniStreamSync(ctx)
	if err != nil {
		s.drops[eye].Add(1)
		s.armRekey()
		return
	}
	if slot.gen != s.generation.Load() || sess != s.currentSession() {
		str.CancelWrite(1)
		s.drops[eye].Add(1)
		return
	}
	_ = str.SetWriteDeadline(deadline)
	_, werr := str.Write(slot.rec)
	cerr := str.Close()
	dt := time.Since(t0)
	s.recordSendDur(float64(dt) / float64(time.Millisecond))
	if werr != nil || cerr != nil {
		s.drops[eye].Add(1)
		s.armRekey()
		return
	}
	s.sent[eye].Add(1)
}

func (s *Server) recordSendDur(ms float64) {
	s.durMu.Lock()
	if len(s.durMs) < DefaultSendRingCap {
		s.durMs = append(s.durMs, ms)
	}
	s.durMu.Unlock()
}

func (s *Server) recordPairDur(ms float64) {
	s.pairDurMu.Lock()
	if len(s.pairDurMs) < DefaultSendRingCap {
		s.pairDurMs = append(s.pairDurMs, ms)
	}
	s.pairDurMu.Unlock()
}

// Stats snapshots counters and server-side open-to-FIN send latency.
func (s *Server) Stats() Stats {
	durs := func() []float64 {
		s.durMu.Lock()
		defer s.durMu.Unlock()
		return append([]float64(nil), s.durMs...)
	}()
	sort.Float64s(durs)
	pdurs := func() []float64 {
		s.pairDurMu.Lock()
		defer s.pairDurMu.Unlock()
		return append([]float64(nil), s.pairDurMs...)
	}()
	sort.Float64s(pdurs)
	st := Stats{
		SentL:         s.sent[0].Load(),
		SentR:         s.sent[1].Load(),
		DropsL:        s.drops[0].Load(),
		DropsR:        s.drops[1].Load(),
		Rejected:      s.rejected.Load(),
		Malformed:     s.malformed.Load(),
		SendN:         len(durs),
		PosesReceived: s.posesReceived.Load(),
		PosesStale:    s.posesStale.Load(),
		Pings:         s.pings.Load(),
		PairOffered:   s.pairOffered.Load(),
		PairSent:      s.pairSent.Load(),
		PairDrops:     s.pairDrops.Load(),
		PairSendN:     len(pdurs),
		Generation:    s.generation.Load(),

		SendPath:        s.sendPath.String(),
		DirectImmediate: s.directImmediate.Load(),
		DirectFallback:  s.directFallback.Load(),
		BorrowedPairs:   s.borrowedPairs.Load(),
	}
	if len(durs) > 0 {
		st.SendP50Ms = durs[len(durs)/2]
		st.SendP95Ms = durs[int(float64(len(durs))*0.95)]
	}
	if len(pdurs) > 0 {
		st.PairSendP50Ms = pdurs[len(pdurs)/2]
		st.PairSendP95Ms = pdurs[int(float64(len(pdurs))*0.95)]
	}
	s.poseMu.Lock()
	st.HasPose = s.hasPose
	s.poseMu.Unlock()
	st.HasSession = s.currentSession() != nil
	s.pairMu.Lock()
	st.RekeyRequired = s.rekeyRequired || s.needIDR.Load()
	s.pairMu.Unlock()
	return st
}

// Drops returns the bounded per-eye drop counter (0 = left, 1 = right).
func (s *Server) Drops(eye int) uint64 {
	if eye < 0 || eye > 1 {
		return 0
	}
	return s.drops[eye].Load()
}
