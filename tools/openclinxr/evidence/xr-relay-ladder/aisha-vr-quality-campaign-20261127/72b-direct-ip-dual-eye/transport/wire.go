// Package wt72b implements the Lane 72B direct-IP dual-eye WebTransport
// transport exactly as specified in ../WIRE.md (lane 72B wire contract v1).
//
// All multi-byte values are little-endian. Matrices are 16 float32 in WebXR
// column-major order. Sequence identifiers start at 1 and stay in uint32.
package wt72b

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"
)

const (
	// MagicQ72P prefixes an uplink pose datagram (Quest -> Mac).
	MagicQ72P = "Q72P"
	// MagicQ72T prefixes an RTT ping datagram (echoed verbatim).
	MagicQ72T = "Q72T"
	// MagicQ72F prefixes a per-eye downstream frame header.
	MagicQ72F = "Q72F"
	// CodecHVC1 is the required fourCC for the coded stream.
	CodecHVC1 = "hvc1"

	// PoseLen is the total size of a Q72P datagram:
	// 4 magic + 4 seq + 8 sampleMs + 4 flags + 4 reserved + 4*64 matrices.
	PoseLen = 280
	// PoseMatricesOff is the byte offset of the four 64-byte matrices.
	PoseMatricesOff = 24
	// PoseFlagsBitIDR requests a fresh IDR (bit 0 of the flags word at 16).
	PoseFlagsBitIDR uint32 = 1 << 0
	// PoseFlagsBitBench marks bench/fixture mode (bit 1).
	PoseFlagsBitBench uint32 = 1 << 1

	// PingLen is the total size of a Q72T datagram: 4 magic + 4 nonce + 8 ts.
	PingLen = 16

	// FrameHeaderLen is the fixed 176-byte Q72F header size.
	FrameHeaderLen = 176
	// MaxHvcc caps HEVCDecoderConfigurationRecord bytes at 16 KiB.
	MaxHvcc = 16384
	// MaxAU caps a coded access-unit payload at 2 MiB.
	MaxAU = 2097152

	// CodecEpochStart is the first codec epoch value.
	CodecEpochStart = 1
)

// Eye identifiers.
const (
	EyeLeft  = 0
	EyeRight = 1
)

// FrameFlagsBitKey marks the record as a key (independent) frame.
const FrameFlagsBitKey = 0x01

var (
	ErrShort        = errors.New("wt72b: record too short")
	ErrMagic        = errors.New("wt72b: bad magic")
	ErrReserved     = errors.New("wt72b: reserved field must be zero")
	ErrEye          = errors.New("wt72b: eye must be 0 (L) or 1 (R)")
	ErrCodec        = errors.New("wt72b: fourCC must be hvc1")
	ErrKeyNoHvcc    = errors.New("wt72b: key frame requires hvcC bytes")
	ErrDeltaHasHvcc = errors.New("wt72b: delta frame must omit hvcC bytes")
	ErrHvccCap      = errors.New("wt72b: hvcC exceeds 16384 bytes")
	ErrAUCap        = errors.New("wt72b: AU exceeds 2097152 bytes")
	ErrTrailing     = errors.New("wt72b: trailing bytes after AU")
)

// Pose is a decoded Q72P uplink datagram.
type Pose struct {
	Seq      uint32
	SampleMs float64
	Flags    uint32
	LeftCW   [16]float32
	LeftProj [16]float32
	RightCW  [16]float32
	RightPrj [16]float32
}

// MarshalPose encodes p into a 280-byte Q72P datagram.
func MarshalPose(p *Pose) []byte {
	b := make([]byte, PoseLen)
	copy(b[0:4], MagicQ72P)
	binary.LittleEndian.PutUint32(b[4:8], p.Seq)
	binary.LittleEndian.PutUint64(b[8:16], math.Float64bits(p.SampleMs))
	binary.LittleEndian.PutUint32(b[16:20], p.Flags)
	// b[20:24] reserved zero.
	mats := [][16]float32{p.LeftCW, p.LeftProj, p.RightCW, p.RightPrj}
	for i, m := range mats {
		off := PoseMatricesOff + i*64
		for j, v := range m {
			binary.LittleEndian.PutUint32(b[off+j*4:], math.Float32bits(v))
		}
	}
	return b
}

// ParsePose decodes and validates a Q72P datagram. The input must be exactly
// 280 bytes; pose datagrams have no ACK and are never gated.
func ParsePose(b []byte) (Pose, error) {
	var p Pose
	if len(b) != PoseLen {
		return p, fmt.Errorf("%w: pose len %d != %d", ErrShort, len(b), PoseLen)
	}
	if string(b[0:4]) != MagicQ72P {
		return p, ErrMagic
	}
	if binary.LittleEndian.Uint32(b[20:24]) != 0 {
		return p, ErrReserved
	}
	p.Seq = binary.LittleEndian.Uint32(b[4:8])
	p.SampleMs = math.Float64frombits(binary.LittleEndian.Uint64(b[8:16]))
	p.Flags = binary.LittleEndian.Uint32(b[16:20])
	dst := [][16]float32{ /* alias trick below */ }
	_ = dst
	ptrs := []*[16]float32{&p.LeftCW, &p.LeftProj, &p.RightCW, &p.RightPrj}
	for i, m := range ptrs {
		off := PoseMatricesOff + i*64
		for j := range m {
			(*m)[j] = math.Float32frombits(binary.LittleEndian.Uint32(b[off+j*4 : off+j*4+4]))
		}
	}
	return p, nil
}

// MarshalPing encodes a Q72T datagram (nonce + performance.now-style ms).
func MarshalPing(nonce uint32, tsMs float64) []byte {
	b := make([]byte, PingLen)
	copy(b[0:4], MagicQ72T)
	binary.LittleEndian.PutUint32(b[4:8], nonce)
	binary.LittleEndian.PutUint64(b[8:16], math.Float64bits(tsMs))
	return b
}

// ParsePing validates a Q72T datagram. The echo path returns the input bytes
// verbatim without re-encoding; this only validates shape.
func ParsePing(b []byte) (nonce uint32, tsMs float64, err error) {
	if len(b) != PingLen {
		return 0, 0, fmt.Errorf("%w: ping len %d != %d", ErrShort, len(b), PingLen)
	}
	if string(b[0:4]) != MagicQ72T {
		return 0, 0, ErrMagic
	}
	return binary.LittleEndian.Uint32(b[4:8]),
		math.Float64frombits(binary.LittleEndian.Uint64(b[8:16])), nil
}

// FrameHeader is a decoded Q72F 176-byte downstream header.
type FrameHeader struct {
	PoseSeq        uint32
	PrevEncodedSeq uint32
	Eye            uint8
	Flags          uint8
	SampleMs       float64
	CodedW, CodedH uint16
	HvccLen        uint32
	AULen          uint32
	Epoch          uint32
	CameraToWorld  [16]float32
	Projection     [16]float32
}

// IsKey reports whether the record is an independent (key) frame.
func (h *FrameHeader) IsKey() bool { return h.Flags&FrameFlagsBitKey != 0 }

// MarshalFrameHeader encodes a 176-byte Q72F header. hvcc and au payloads are
// appended by MarshalFrame.
func MarshalFrameHeader(h *FrameHeader) []byte {
	b := make([]byte, FrameHeaderLen)
	copy(b[0:4], MagicQ72F)
	binary.LittleEndian.PutUint32(b[4:8], h.PoseSeq)
	binary.LittleEndian.PutUint32(b[8:12], h.PrevEncodedSeq)
	b[12] = h.Eye
	b[13] = h.Flags
	// b[14:16] reserved zero.
	binary.LittleEndian.PutUint64(b[16:24], math.Float64bits(h.SampleMs))
	binary.LittleEndian.PutUint16(b[24:26], h.CodedW)
	binary.LittleEndian.PutUint16(b[26:28], h.CodedH)
	binary.LittleEndian.PutUint32(b[28:32], h.HvccLen)
	binary.LittleEndian.PutUint32(b[32:36], h.AULen)
	binary.LittleEndian.PutUint32(b[36:40], h.Epoch)
	copy(b[40:44], CodecHVC1)
	// b[44:48] reserved zero.
	for j, v := range h.CameraToWorld {
		binary.LittleEndian.PutUint32(b[48+j*4:], math.Float32bits(v))
	}
	for j, v := range h.Projection {
		binary.LittleEndian.PutUint32(b[112+j*4:], math.Float32bits(v))
	}
	return b
}

// ParseFrameHeader decodes and validates a complete WIRE frame record
// (176-byte header + hvcC + AU, no trailing bytes). Exactly one such record
// travels per unidirectional QUIC stream, terminated by FIN.
func ParseFrameHeader(rec []byte) (FrameHeader, error) {
	var h FrameHeader
	if len(rec) < FrameHeaderLen {
		return h, fmt.Errorf("%w: frame len %d < %d", ErrShort, len(rec), FrameHeaderLen)
	}
	if string(rec[0:4]) != MagicQ72F {
		return h, ErrMagic
	}
	if binary.LittleEndian.Uint16(rec[14:16]) != 0 || binary.LittleEndian.Uint32(rec[44:48]) != 0 {
		return h, ErrReserved
	}
	if string(rec[40:44]) != CodecHVC1 {
		return h, ErrCodec
	}
	eye := rec[12]
	if eye != EyeLeft && eye != EyeRight {
		return h, ErrEye
	}
	h.PoseSeq = binary.LittleEndian.Uint32(rec[4:8])
	h.PrevEncodedSeq = binary.LittleEndian.Uint32(rec[8:12])
	h.Eye = eye
	h.Flags = rec[13]
	h.SampleMs = math.Float64frombits(binary.LittleEndian.Uint64(rec[16:24]))
	h.CodedW = binary.LittleEndian.Uint16(rec[24:26])
	h.CodedH = binary.LittleEndian.Uint16(rec[26:28])
	h.HvccLen = binary.LittleEndian.Uint32(rec[28:32])
	h.AULen = binary.LittleEndian.Uint32(rec[32:36])
	h.Epoch = binary.LittleEndian.Uint32(rec[36:40])
	for j := range h.CameraToWorld {
		h.CameraToWorld[j] = math.Float32frombits(binary.LittleEndian.Uint32(rec[48+j*4 : 48+j*4+4]))
	}
	for j := range h.Projection {
		h.Projection[j] = math.Float32frombits(binary.LittleEndian.Uint32(rec[112+j*4 : 112+j*4+4]))
	}
	if h.HvccLen > MaxHvcc {
		return h, ErrHvccCap
	}
	if h.AULen > MaxAU {
		return h, ErrAUCap
	}
	if h.IsKey() && h.HvccLen == 0 {
		return h, ErrKeyNoHvcc
	}
	if !h.IsKey() && h.HvccLen != 0 {
		return h, ErrDeltaHasHvcc
	}
	want := int64(FrameHeaderLen) + int64(h.HvccLen) + int64(h.AULen)
	if int64(len(rec)) != want {
		if int64(len(rec)) < want {
			return h, fmt.Errorf("%w: frame truncated %d < %d", ErrShort, len(rec), want)
		}
		return h, fmt.Errorf("%w: %d extra bytes", ErrTrailing, len(rec)-int(want))
	}
	return h, nil
}

// MarshalFrame builds a complete transmittable WIRE record.
func MarshalFrame(h *FrameHeader, hvcc, au []byte) ([]byte, error) {
	h.HvccLen = uint32(len(hvcc))
	h.AULen = uint32(len(au))
	hdr := MarshalFrameHeader(h)
	rec := make([]byte, 0, len(hdr)+len(hvcc)+len(au))
	rec = append(rec, hdr...)
	rec = append(rec, hvcc...)
	rec = append(rec, au...)
	if _, err := ParseFrameHeader(rec); err != nil {
		return nil, err
	}
	return rec, nil
}
