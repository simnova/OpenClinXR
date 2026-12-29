"""Item 18z91: rebuild an undecimated body primitive from the 0f1d0b9c6^ triangle pool for a per-polygon label,
run the #695 simplify on it (simp.mjs), compare with a decimated revision's primitive row for row.
  python3 redit/p18z91/recon.py control   (from the station dir)"""
import subprocess
import sys
import tempfile
from pathlib import Path

import numpy as np

import glbio
import polymap

HERE = Path(__file__).parent
POOL_REV = "0f1d0b9c6^"
ORDER = "num_n_u_v"   # exporter row order: numeric (blender vertex index, NORMAL, TEXCOORD_0)


class Pool:
    def __init__(self):
        polys, vt = glbio.base_polys()
        polys_v = glbio.base_polys_v()
        self.polys = polys
        prims = glbio.body_prims(glbio.git_glb(POOL_REV))
        self.names = [p["name"] for p in prims]
        self.rec_id, self.recs, self.pos, self.nrm, self.uv, self.vi = {}, [], [], [], [], {}
        self.rows = []                            # per source primitive: record id per row, file order
        self.tris = [[] for _ in polys]          # per polygon: list of (record ids) triangles, export order
        self.label = np.full(len(polys), -1)
        uvk = lambda a: (round(float(a[0]), 4), round(float(a[1]), 4))
        for k, (p, (ids, _)) in enumerate(zip(prims, polymap.tri_polys(prims, polys, vt))):
            recs = glbio.records(p)
            cols = dict(p["cols"])
            rid = []
            for r, xyz, n, uv in zip(recs, cols["POSITION"], cols["NORMAL"], cols["TEXCOORD_0"]):
                if r not in self.rec_id:
                    self.rec_id[r] = len(self.recs)
                    self.recs.append(r)
                    self.pos.append(xyz)
                    self.nrm.append(n)
                    self.uv.append(uv)
                rid.append(self.rec_id[r])
            self.rows.append(rid)
            for t, pi in zip(p["idx"], ids):
                self.tris[pi].append(tuple(rid[i] for i in t))
                self.label[pi] = k
                for i in t:
                    v = [cv for cv, cvt in polys_v[pi] if uvk(vt[cvt]) == uvk(cols["TEXCOORD_0"][i])]
                    assert len(set(v)) == 1, (pi, v)
                    assert self.vi.setdefault(rid[i], v[0]) == v[0]
        self.pos = np.array(self.pos, np.float32)
        self.nrm = np.array(self.nrm, np.float32)
        self.uv = np.array(self.uv, np.float32)

    def key(self, variant):
        le = lambda v: np.uint32(self.vi[v]).tobytes()
        flip = np.stack([self.uv[:, 0], np.float32(1) - self.uv[:, 1]], 1)
        return {
            "vi_n_uv": lambda v: le(v) + self.nrm[v].tobytes() + self.uv[v].tobytes(),
            "vi_n_uvflip": lambda v: le(v) + self.nrm[v].tobytes() + flip[v].tobytes(),
            "vi_uv_n": lambda v: le(v) + self.uv[v].tobytes() + self.nrm[v].tobytes(),
            "vi_uvflip_n": lambda v: le(v) + flip[v].tobytes() + self.nrm[v].tobytes(),
            "vi_uvflip": lambda v: le(v) + flip[v].tobytes(),
            "num_n_u_vflip": lambda v: (self.vi[v], *self.nrm[v].tolist(), float(flip[v, 0]), float(flip[v, 1])),
            "num_n_u_v": lambda v: (self.vi[v], *self.nrm[v].tolist(), float(self.uv[v, 0]), float(self.uv[v, 1])),
            "num_u_vflip": lambda v: (self.vi[v], float(flip[v, 0]), float(flip[v, 1])),
        }[variant]

    def build(self, labels, k, order=None):
        """Triangles of polygons labelled k in polygon order; vertex rows in first-appearance order of the
        source primitive unless order (record id -> sort key) is given."""
        tris = [t for pi in np.flatnonzero(labels == k) for t in self.tris[pi]]
        used = sorted({v for t in tris for v in t}, key=order) if order else list(dict.fromkeys(v for t in tris for v in t))
        local = {v: i for i, v in enumerate(used)}
        return np.array(used), np.array([[local[v] for v in t] for t in tris], np.uint32)


def simplify(pos, idx):
    with tempfile.TemporaryDirectory() as d:
        a, b = Path(d) / "in.bin", Path(d) / "out.bin"
        a.write_bytes(np.array([len(pos), idx.size], np.uint32).tobytes() + pos.astype(np.float32).tobytes()
                      + idx.astype(np.uint32).tobytes())
        subprocess.run(["node", str(HERE / "simp.mjs"), str(a), str(b)], check=True)
        r = np.frombuffer(b.read_bytes(), np.uint32)
    nv, ni = r[0], r[1]
    return r[2:2 + nv], r[2 + nv:2 + nv + ni].reshape(-1, 3)


def compare(pool, used, src, idx, prim):
    """Decimated primitive vs simplify output: row records and indices."""
    got = [pool.recs[used[s]] for s in src]
    want = glbio.records(prim)
    rows = sum(a == b for a, b in zip(got, want))
    same_idx = idx.shape == prim["idx"].shape and bool(np.array_equal(idx, prim["idx"]))
    first = next((i for i, (a, b) in enumerate(zip(got, want)) if a != b), min(len(got), len(want)))
    extra = [pool.vi[pool.rec_id[r]] for r in set(got) - set(want)]
    missing = [pool.vi.get(pool.rec_id.get(r), -1) for r in set(want) - set(got)]
    return len(got), len(want), rows, same_idx, first, sorted(extra), sorted(missing)


def run(pool, labels, k, prim, order=None):
    used, tris = pool.build(labels, k, order)
    src, idx = simplify(pool.pos[used], tris)
    return compare(pool, used, src, idx, prim)


if __name__ == "__main__":
    pool = Pool()
    print("pool records", len(pool.recs), "labels", np.bincount(pool.label).tolist())
    if sys.argv[1] == "order":
        for variant in ("num_n_u_vflip", "num_n_u_v", "num_u_vflip"):
            kf = pool.key(variant)
            res = []
            for rid in pool.rows:
                ks = [kf(v) for v in rid]
                res.append(sum(a < b for a, b in zip(ks, ks[1:])) == len(ks) - 1)
            print(variant, "sorted per primitive", res)
        vis = {pool.vi[v] for v in pool.vi}
        print("blender verts used", len(vis), "max vi", max(vis))
        seq = [pool.vi[v] for v in pool.rows[0]]
        print("prim 0 vi head", seq[:40])
        d = np.diff(seq)
        print("numeric ascending steps", int((d > 0).sum()), "equal", int((d == 0).sum()), "of", len(d))
        br = np.flatnonzero(d < 0)
        print("descending breaks", len(br), "first at rows", br[:10].tolist())
        for b in br[:3]:
            print("  around", b, seq[b - 3:b + 5])
        for b in np.flatnonzero(d == 0)[:3]:
            v0, v1 = pool.rows[0][b], pool.rows[0][b + 1]
            print("  equal vi", seq[b], "nrm", pool.nrm[v0], pool.nrm[v1], "uv", pool.uv[v0], pool.uv[v1])
        # first-use order of the index buffer?
        idx = [v for pi in np.flatnonzero(pool.label == 0) for t in pool.tris[pi] for v in t]
        fu = list(dict.fromkeys(idx))
        print("rows == first use of polygon-ordered triangles", fu == pool.rows[0],
              "prefix agree", next((i for i, (a, b) in enumerate(zip(fu, pool.rows[0])) if a != b), len(fu)))
    if sys.argv[1] == "control":
        dec = glbio.body_prims(glbio.git_glb("0f1d0b9c6"))
        kf = pool.key(ORDER)
        for k in range(len(dec)):
            print(f"prim {k} (rows got, rows want, rows equal, indices equal):", run(pool, pool.label, k, dec[k], kf))
