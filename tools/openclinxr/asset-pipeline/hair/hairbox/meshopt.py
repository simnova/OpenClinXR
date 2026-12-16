"""Decoder for glTF EXT_meshopt_compression / KHR_meshopt_compression buffer views, in Python.

glTF-Transform and gltfpack write meshopt-compressed GLBs (common for web/XR avatars). This
decodes the three modes and the octahedral, quaternion, exponential and colour filters, following the bitstream of the reference decoder
(zeux/meshoptimizer, MIT: src/vertexcodec.cpp, src/indexcodec.cpp, src/vertexfilter.cpp).
Vertex codec versions 0 and 1 and index codec version 1 are supported.

  decode(data, count, stride, mode, filter) -> bytes (count * stride)
"""
import numpy as np

_BITS_V0 = (0, 2, 4, 8)
_BITS_V1 = (0, 1, 2, 4, 8)          # kBitsV1 + ctrl: ctrl 0 -> (0,1,2,4), ctrl 1 -> (1,2,4,8)


def _unzigzag8(v):
    v = v.astype(np.int16)
    return ((v >> 1) ^ -(v & 1)) & 0xFF


def _decode_group(data, pos, bits, out):
    """One 16-byte group of one byte lane. Returns the new read position."""
    if bits == 0:
        out[:] = 0
        return pos
    if bits == 8:
        out[:] = np.frombuffer(data, np.uint8, 16, pos)
        return pos + 16
    nbytes = bits * 2                                    # 16 values * bits / 8
    packed = data[pos:pos + nbytes]
    var = pos + nbytes
    sentinel = (1 << bits) - 1
    vals = []
    if bits == 1:
        # Two bytes of eight 1-bit values; bit order is reversed from the other widths.
        for byte in packed:
            for i in range(8):
                vals.append((byte >> i) & 1)
    else:
        per = 8 // bits
        for byte in packed:
            for i in range(per):
                vals.append((byte >> (8 - bits * (i + 1))) & sentinel)
    for i, v in enumerate(vals):
        if v == sentinel:
            out[i] = data[var]
            var += 1
        else:
            out[i] = v
    return var


def _decode_bytes(data, pos, n_aligned, bits_table):
    """One byte lane of a block: 2-bit header per group, then the groups."""
    groups = n_aligned // 16
    hsize = (groups + 3) // 4
    header = data[pos:pos + hsize]
    pos += hsize
    out = np.empty(n_aligned, np.uint8)
    for g in range(groups):
        k = (header[g // 4] >> ((g % 4) * 2)) & 3
        pos = _decode_group(data, pos, bits_table[k], out[g * 16:(g + 1) * 16])
    return out, pos


def decode_vertex_buffer(data, count, stride):
    data = bytes(data)
    head = data[0]
    if head & 0xF0 != 0xA0:
        raise ValueError("meshopt: not a vertex stream")
    version = head & 0x0F
    if version > 1:
        raise ValueError(f"meshopt: vertex codec version {version} not supported")
    tail_size = stride + (0 if version == 0 else stride // 4)
    tail = data[len(data) - tail_size:]
    last = np.frombuffer(tail[:stride], np.uint8).copy()
    channels = tail[stride:] if version == 1 else None
    block = min((8192 // stride) & ~15, 256)
    out = np.empty((count, stride), np.uint8)
    pos = 1
    off = 0
    while off < count:
        n = min(block, count - off)
        n_al = (n + 15) & ~15
        if version == 1:
            control = data[pos:pos + stride // 4]
            pos += stride // 4
        for k in range(0, stride, 4):
            lanes = []
            ctrl_byte = control[k // 4] if version == 1 else 0
            for j in range(4):
                if version == 0:
                    lane, pos = _decode_bytes(data, pos, n_al, _BITS_V0)
                else:
                    ctrl = (ctrl_byte >> (j * 2)) & 3
                    if ctrl == 3:
                        lane = np.frombuffer(data, np.uint8, n, pos).copy()
                        pos += n
                    elif ctrl == 2:
                        lane = np.zeros(n, np.uint8)
                    else:
                        lane, pos = _decode_bytes(data, pos, n_al, _BITS_V1[ctrl:ctrl + 4])
                lanes.append(lane[:n])
            ch = 0 if version == 0 else channels[k // 4]
            kind = ch & 3
            if kind == 0:                                   # per-byte zigzag deltas
                for j in range(4):
                    d = _unzigzag8(lanes[j]).astype(np.int64)
                    out[off:off + n, k + j] = (np.cumsum(d) + int(last[k + j])) & 0xFF
            elif kind == 1:                                 # 16-bit zigzag deltas
                for j in range(0, 4, 2):
                    v = lanes[j].astype(np.int64) | (lanes[j + 1].astype(np.int64) << 8)
                    d = (v >> 1) ^ -(v & 1)
                    p = int(last[k + j]) | (int(last[k + j + 1]) << 8)
                    r = (np.cumsum(d) + p) & 0xFFFF
                    out[off:off + n, k + j] = r & 0xFF
                    out[off:off + n, k + j + 1] = r >> 8
            elif kind == 2:                                 # 32-bit xor deltas, rotated
                rot = (32 - (ch >> 4)) & 31
                v = (lanes[0].astype(np.uint64) | (lanes[1].astype(np.uint64) << 8) |
                     (lanes[2].astype(np.uint64) << 16) | (lanes[3].astype(np.uint64) << 24))
                v = ((v << np.uint64(rot)) | (v >> np.uint64((32 - rot) & 31))) & np.uint64(0xFFFFFFFF) \
                    if rot else v
                p = int(last[k]) | (int(last[k + 1]) << 8) | (int(last[k + 2]) << 16) | (int(last[k + 3]) << 24)
                r = np.bitwise_xor.accumulate(np.concatenate([[np.uint64(p)], v]))[1:]
                for j in range(4):
                    out[off:off + n, k + j] = ((r >> np.uint64(8 * j)) & np.uint64(0xFF)).astype(np.uint8)
            else:
                raise ValueError("meshopt: invalid channel")
        last = out[off + n - 1].copy()
        off += n
    return out.tobytes()


def _vbyte(data, pos):
    lead = data[pos]
    pos += 1
    if lead < 128:
        return lead, pos
    result, shift = lead & 127, 7
    for _ in range(4):
        g = data[pos]
        pos += 1
        result |= (g & 127) << shift
        shift += 7
        if g < 128:
            break
    return result, pos


def _dindex(data, pos, last):
    v, pos = _vbyte(data, pos)
    d = (v >> 1) ^ (-(v & 1) & 0xFFFFFFFF)
    return (last + d) & 0xFFFFFFFF, pos


def decode_index_buffer(data, count):
    data = bytes(data)
    if data[0] & 0xF0 != 0xE0:
        raise ValueError("meshopt: not a triangle stream")
    version = data[0] & 0x0F
    fecmax = 13 if version >= 1 else 15
    edge = [[0, 0] for _ in range(16)]
    vfifo = [0] * 16
    eo = vo = 0
    nxt = last = 0
    code = 1
    code_end = 1 + count // 3
    pos = code_end
    aux = data[len(data) - 16:]
    out = []

    def push_v(v, cond=True):
        nonlocal vo
        vfifo[vo] = v
        vo = (vo + (1 if cond else 0)) & 15

    def push_e(a, b):
        nonlocal eo
        edge[eo] = [a, b]
        eo = (eo + 1) & 15

    while code < code_end:
        t = data[code]
        code += 1
        if t < 0xF0:
            fe = t >> 4
            a, b = edge[(eo - 1 - fe) & 15]
            fec = t & 15
            if fec < fecmax:
                c = nxt if fec == 0 else vfifo[(vo - 1 - fec) & 15]
                if fec == 0:
                    nxt += 1
                push_v(c, fec == 0)
            else:
                if fec != 15:
                    c = (last + (fec * 2 - 27)) & 0xFFFFFFFF
                else:
                    c, pos = _dindex(data, pos, last)
                last = c
                push_v(c)
            push_e(c, b)
            push_e(a, c)
            out += (a, b, c)
        elif t < 0xFE:
            ca = aux[t & 15]
            feb, fec = ca >> 4, ca & 15
            a = nxt
            nxt += 1
            b = nxt if feb == 0 else vfifo[(vo - feb) & 15]
            if feb == 0:
                nxt += 1
            c = nxt if fec == 0 else vfifo[(vo - fec) & 15]
            if fec == 0:
                nxt += 1
            out += (a, b, c)
            push_v(a)
            push_v(b, feb == 0)
            push_v(c, fec == 0)
            push_e(b, a)
            push_e(c, b)
            push_e(a, c)
        else:
            ca = data[pos]
            pos += 1
            fea = 0 if t == 0xFE else 15
            feb, fec = ca >> 4, ca & 15
            if ca == 0:
                nxt = 0
            if fea == 0:
                a = nxt
                nxt += 1
            else:
                a = 0
            if feb == 0:
                b = nxt
                nxt += 1
            else:
                b = vfifo[(vo - feb) & 15]
            if fec == 0:
                c = nxt
                nxt += 1
            else:
                c = vfifo[(vo - fec) & 15]
            if fea == 15:
                a, pos = _dindex(data, pos, last)
                last = a
            if feb == 15:
                b, pos = _dindex(data, pos, last)
                last = b
            if fec == 15:
                c, pos = _dindex(data, pos, last)
                last = c
            out += (a, b, c)
            push_v(a)
            push_v(b, feb in (0, 15))
            push_v(c, fec in (0, 15))
            push_e(b, a)
            push_e(c, b)
            push_e(a, c)
    if pos != len(data) - 16:
        raise ValueError("meshopt: triangle stream did not consume its data exactly")
    return np.array(out, np.uint32)


def decode_index_sequence(data, count):
    data = bytes(data)
    if data[0] & 0xF0 != 0xD0:
        raise ValueError("meshopt: not an index sequence")
    pos = 1
    last = [0, 0]
    out = np.empty(count, np.uint32)
    for i in range(count):
        v, pos = _vbyte(data, pos)
        cur = v & 1
        v >>= 1
        d = (v >> 1) ^ (-(v & 1) & 0xFFFFFFFF)
        last[cur] = (last[cur] + d) & 0xFFFFFFFF
        out[i] = last[cur]
    return out


def _filter_oct(raw, count, stride):
    """Matches the WebAssembly SIMD decoder: float32 throughout, z read as signed 8-bit or
    unsigned 15-bit, length x*x + (y*y + z*z), round half to even; w passes through."""
    f32 = np.float32
    T = np.int8 if stride == 4 else np.int16
    d = np.frombuffer(raw, T).reshape(count, 4)
    mx = f32(127 if stride == 4 else 32767)
    x = d[:, 0].astype(f32)
    y = d[:, 1].astype(f32)
    zf = d[:, 2].astype(np.int32) if stride == 4 else (d[:, 2].astype(np.int32) & 0x7FFF)
    z = (zf.astype(f32) - (np.abs(x) + np.abs(y)).astype(f32)).astype(f32)
    t = np.minimum(z, f32(0))
    x = (x + np.where(x >= 0, t, -t)).astype(f32)
    y = (y + np.where(y >= 0, t, -t)).astype(f32)
    ll = (x * x + (y * y + z * z).astype(f32)).astype(f32)
    sc = (mx / np.sqrt(ll).astype(f32)).astype(f32)
    bits = 8 if stride == 4 else 16
    rnd = lambda v: (np.rint((v * sc).astype(f32)).astype(np.int64) & ((1 << bits) - 1)).astype(
        np.uint8 if stride == 4 else np.uint16).view(T)
    o = d.copy()
    o[:, 0], o[:, 1], o[:, 2] = rnd(x), rnd(y), rnd(z)
    return o.tobytes()


def _filter_quat(raw, count):
    """Matches the WebAssembly SIMD decoder (what browsers and engines run): float32 throughout,
    ww = (s*s + s*s) - (x*x + (y*y + z*z)), round half to even."""
    f32 = np.float32
    d = np.frombuffer(raw, np.int16).reshape(count, 4)
    sf = (d[:, 3].astype(np.int32) | 3).astype(f32)
    x, y, z = (d[:, i].astype(f32) for i in range(3))
    ws = (sf * sf).astype(f32)
    ww = ((ws + ws).astype(f32) - (x * x + (y * y + z * z).astype(f32)).astype(f32)).astype(f32)
    w = np.sqrt(np.maximum(ww, f32(0))).astype(f32)
    ss = (f32(32767.0 / np.sqrt(f32(2.0))) / sf).astype(f32)
    rnd = lambda v: (np.rint((v * ss).astype(f32)).astype(np.int64) & 0xFFFF).astype(np.uint16).view(np.int16)
    qc = (d[:, 3] & 3).astype(np.int64)
    o = np.empty_like(d)
    rows = np.arange(count)
    o[rows, (qc + 1) & 3] = rnd(x)
    o[rows, (qc + 2) & 3] = rnd(y)
    o[rows, (qc + 3) & 3] = rnd(z)
    o[rows, qc & 3] = rnd(w)
    return o.tobytes()


def _filter_color(raw, count, stride):
    """YCoCg + alpha-scaled colours (KHR_meshopt_compression COLOR filter)."""
    U, S = (np.uint8, np.int8) if stride == 4 else (np.uint16, np.int16)
    bits = 8 if stride == 4 else 16
    d = np.frombuffer(raw, U).reshape(count, 4)
    a0 = d[:, 3].astype(np.int32)
    as_ = a0 | (a0 >> 1)
    as_ = as_ | (as_ >> 2)
    as_ = as_ | (as_ >> 4)
    as_ = as_ | (as_ >> 8)
    y = d[:, 0].astype(np.int32)
    co = d[:, 1].astype(U).view(S).astype(np.int32)
    cg = d[:, 2].astype(U).view(S).astype(np.int32)
    r, g, b = y + co - cg, y + cg, y - co - cg
    a = ((a0 << 1) & as_) | (a0 & 1)
    ss = (np.float32((1 << bits) - 1) / np.maximum(as_, 1).astype(np.float32)).astype(np.float32)
    rnd = lambda v: np.trunc(v.astype(np.float32) * ss + np.float32(0.5)).astype(np.int64)
    o = np.stack([rnd(r), rnd(g), rnd(b), rnd(a)], axis=1)
    return (o & ((1 << bits) - 1)).astype(U).tobytes()


def _filter_exp(raw):
    v = np.frombuffer(raw, np.uint32)
    m = (v.astype(np.int64) << 40 >> 40).astype(np.float64)        # sign-extend 24-bit mantissa
    e = (v.astype(np.int64) << 32 >> 56)                            # sign-extend top 8 bits
    return (m * np.exp2(e)).astype(np.float32).tobytes()


def decode(data, count, stride, mode, filt="NONE"):
    if mode == "ATTRIBUTES":
        raw = decode_vertex_buffer(data, count, stride)
        if filt == "OCTAHEDRAL":
            raw = _filter_oct(raw, count, stride)
        elif filt == "QUATERNION":
            raw = _filter_quat(raw, count)
        elif filt == "EXPONENTIAL":
            raw = _filter_exp(raw)
        elif filt == "COLOR":
            raw = _filter_color(raw, count, stride)
        elif filt not in ("NONE", None):
            raise ValueError(f"meshopt: filter {filt} not supported")
        return raw
    if mode == "TRIANGLES":
        idx = decode_index_buffer(data, count)
    elif mode == "INDICES":
        idx = decode_index_sequence(data, count)
    else:
        raise ValueError(f"meshopt: mode {mode} not supported")
    return idx.astype("<u2" if stride == 2 else "<u4").tobytes()
