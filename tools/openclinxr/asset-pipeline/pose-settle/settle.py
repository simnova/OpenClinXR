#!/usr/bin/env python3
"""Settle a person GLB onto a support GLB with MuJoCo and write a fixed pose (test tool, not wired in).
Mass fractions: Dempster (1955) segment fractions (head+neck .08, trunk .50, upper arm .028, forearm .016,
hand .006, thigh .100, shank .047, foot .015). Joint limits: passive adult ranges from the same sources.
MuJoCo 4.2.0 names verified: spec springref/stiffness/damping; compiled qpos_spring; sleep off via
tree_sleep_policy=mjSLEEP_NEVER; speculative contacts enableflag 128; hfield via model.hfield_data."""
import argparse, hashlib, json, os, sys
import numpy as np
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mujoco
from glb import GLB, q_to_mat, mat_to_q, qmul, qinv, rot_between
MMAP = np.array([[-1., 0, 0], [0, 0, 1], [0, 1, 0]])  # support GLB (x,y,z) -> MuJoCo (-x,z,y), det +1
UP = np.array([0., 1, 0])
def unit(v):
    v = np.asarray(v, float); n = np.linalg.norm(v)
    return v/n if n > 1e-12 else v
def qw(q): return [float(q[3]), float(q[0]), float(q[1]), float(q[2])]  # xyzw -> MuJoCo wxyz
def sha(p): return hashlib.sha256(open(p, 'rb').read()).hexdigest()
class Refusal(Exception): pass
def check_width(support_width, hip_width):
    if support_width < 0.85*hip_width: raise Refusal("The support is too narrow for this person onto it.")
def seated_leg_targets(thigh_len, shin_len, hip_y, ankle_h, ground):
    """Thigh angle below horizontal (deg) so a vertical shin puts the ankle ankle_h above the floor."""
    drop = hip_y-(ground+ankle_h+shin_len)
    down = float(np.degrees(np.arcsin(np.clip(drop/max(thigh_len, 1e-6), -0.35, 0.75))))
    reachable = bool(drop <= thigh_len*np.sin(np.radians(42.0))+0.02)
    return (min(down, 42.0), 0.0, 0.0 if reachable else 0.10, reachable)
def clean(o):
    if isinstance(o, float): return round(float(o), 6)
    if isinstance(o, dict): return {k: clean(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)): return [clean(v) for v in o]
    if isinstance(o, np.integer): return int(o)
    return o
def dump(path, obj):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, 'w') as f: f.write(json.dumps(clean(obj), sort_keys=True, indent=1) + "\n")
def seg_defs():
    d = [("pelvis", "root", "spine03", None, "box", 0.160, "free", 0), ("spine", "spine03", "spine01", "pelvis", "box", 0.170, "3hinge", 0),
         ("chest", "spine01", "neck01", "spine", "box", 0.170, "3hinge", 0), ("neckhead", "neck01", None, "chest", "neckhead", 0.078, "3hinge", 0)]
    for s, sgn in (("L", 1), ("R", -1)):
        d += [(f"upperarm{s}", f"shoulder01.{s}", f"lowerarm01.{s}", "chest", "capsule", 0.028, "3hinge", sgn), (f"forearm{s}", f"lowerarm01.{s}", f"wrist.{s}", f"upperarm{s}", "capsule", 0.016, "hinge", sgn),
              (f"hand{s}", f"wrist.{s}", None, f"forearm{s}", "box", 0.006, "3hinge", sgn), (f"thigh{s}", f"pelvis.{s}", f"lowerleg01.{s}", "pelvis", "capsule", 0.100, "3hinge", sgn),
              (f"shin{s}", f"lowerleg01.{s}", f"foot.{s}", f"thigh{s}", "capsule", 0.0465, "hinge", sgn), (f"foot{s}", f"foot.{s}", None, f"shin{s}", "box", 0.0145, "3hinge", sgn)]
    return d
JOINTS = {  # flex/abd ranges deg (anat_min, anat_max), twist +-deg, stiffness Nm/rad, ref dir mode, flex motion, abd positive mode
    "spine": dict(flex=(-25, 40), abd=(-20, 20), twist=15, k=6, ref="along", pos="front", abdmode="side", key="lumbar"), "chest": dict(flex=(-25, 35), abd=(-25, 25), twist=20, k=5, ref="along", pos="front", abdmode="side", key="thoracic"),
    "neckhead": dict(flex=(-45, 50), abd=(-45, 45), twist=50, k=5, ref="along", pos="front", abdmode="side", key="neck"), "upperarmL": dict(flex=(-60, 170), abd=(-30, 150), twist=90, k=28, ref="neg", pos="front", abdmode="out", key="shoulder"),
    "upperarmR": dict(flex=(-60, 170), abd=(-30, 150), twist=90, k=28, ref="neg", pos="front", abdmode="out", key="shoulder"), "forearmL": dict(flex=(0, 145), k=14, pos="front", key="elbow"),
    "forearmR": dict(flex=(0, 145), k=14, pos="front", key="elbow"), "handL": dict(flex=(-70, 70), abd=(-25, 25), twist=45, k=8, ref="along", pos="front", abdmode="side", key="wrist"),
    "handR": dict(flex=(-70, 70), abd=(-25, 25), twist=45, k=8, ref="along", pos="front", abdmode="side", key="wrist"), "thighL": dict(flex=(-30, 120), abd=(-20, 45), twist=45, k=40, ref="neg", pos="front", abdmode="out", key="hip"),
    "thighR": dict(flex=(-30, 120), abd=(-20, 45), twist=45, k=40, ref="neg", pos="front", abdmode="out", key="hip"), "shinL": dict(flex=(-5, 135), k=12, pos="back", key="knee"),
    "shinR": dict(flex=(-5, 135), k=12, pos="back", key="knee"), "footL": dict(flex=(-35, 50), abd=(-25, 25), twist=20, k=12, ref="foot", pos="parent", abdmode="side", key="ankle"),
    "footR": dict(flex=(-35, 50), abd=(-25, 25), twist=20, k=12, ref="foot", pos="parent", abdmode="side", key="ankle"),
}
SUPPORTS = {  # head axis in support GLB frame (factory-stations room_layout/coordinates.ts), chair: backrest end
    "bed": dict(head=np.array([1., 0, 0]), head_name="+x", solref=[0.025, 1]), "stretcher": dict(head=np.array([0., 0, -1]), head_name="-z", solref=[0.010, 1]),
    "exam_table": dict(head=np.array([-1., 0, 0]), head_name="-x", solref=[0.015, 1]), "chair": dict(head=np.array([0., 0, -1]), head_name="-z", solref=[0.006, 1])}
SOLIMP = [0.9, 0.95, 0.005, 0.5, 2.0]
class Support:
    def __init__(self, tris, kind):
        self.kind = kind; self.tris = tris; V = tris.reshape(-1, 3)
        self.min = V.min(0); self.max = V.max(0); self.ground = float(self.min[1])
        pitch = 0.02; x0, x1 = self.min[0]-pitch, self.max[0]+pitch; z0, z1 = self.min[2]-pitch, self.max[2]+pitch
        self.xs = np.arange(x0, x1+pitch*0.5, pitch); self.zs = np.arange(z0, z1+pitch*0.5, pitch)
        H = np.full((len(self.zs), len(self.xs)), np.nan)
        for t in tris:
            den = (t[1,0]-t[0,0])*(t[2,2]-t[0,2]) - (t[2,0]-t[0,0])*(t[1,2]-t[0,2])
            if abs(den) < 1e-10: continue
            ix = np.where((self.xs >= t[:,0].min()) & (self.xs <= t[:,0].max()))[0]
            iz = np.where((self.zs >= t[:,2].min()) & (self.zs <= t[:,2].max()))[0]
            if len(ix) == 0 or len(iz) == 0: continue
            X, Z = np.meshgrid(self.xs[ix], self.zs[iz]); dx, dz = X-t[0,0], Z-t[0,2]
            u = (dx*(t[2,2]-t[0,2]) - (t[2,0]-t[0,0])*dz)/den; v = ((t[1,0]-t[0,0])*dz - dx*(t[1,2]-t[0,2]))/den
            inside = (u >= -1e-9) & (v >= -1e-9) & (u+v <= 1+1e-9)
            if not inside.any(): continue
            Y = t[0,1] + u*(t[1,1]-t[0,1]) + v*(t[2,1]-t[0,1])
            sub = H[np.ix_(iz, ix)]; m = inside & (np.isnan(sub) | (Y > sub)); sub[m] = Y[m]; H[np.ix_(iz, ix)] = sub
        self.H = H; self.covered = ~np.isnan(H)
        vals = H[self.covered]; self.deck = float(np.median(vals)); hmin = float(vals.min())
        Hf = np.where(self.covered, H, hmin)
        pad = np.pad(Hf, 1, mode='edge')
        med = np.median(np.stack([pad[i:i+Hf.shape[0], j:j+Hf.shape[1]] for i in range(3) for j in range(3)]), axis=0)
        self.H = np.where(self.covered & (np.abs(H-med) > 0.04), med, Hf)  # drop thin rail/headboard spikes only
        self._buckets(); self._lying()
    def _buckets(self):
        self.pitch_b = 0.06; self.buckets = {}; lo = self.min[[0, 2]]
        for i, t in enumerate(self.tris):
            a = np.floor((t[:, [0, 2]].min(0)-lo)/self.pitch_b).astype(int); b = np.floor((t[:, [0, 2]].max(0)-lo)/self.pitch_b).astype(int)
            for ix in range(a[0], b[0]+1):
                for iz in range(a[1], b[1]+1): self.buckets.setdefault((ix, iz), []).append(i)
        self.blo = lo
    def surface_y(self, pts):
        pts = np.asarray(pts, float); out = np.full(len(pts), np.nan)
        cells = np.floor((pts[:, [0, 2]]-self.blo)/self.pitch_b).astype(int)
        for c in np.unique(cells, axis=0):
            sel = np.where((cells == c).all(1))[0]; tids = self.buckets.get(tuple(c), [])
            if not tids: continue
            T = self.tris[tids]; a, b, cc = T[:, 0], T[:, 1], T[:, 2]
            den = (b[:,0]-a[:,0])*(cc[:,2]-a[:,2]) - (cc[:,0]-a[:,0])*(b[:,2]-a[:,2])
            ok_t = np.abs(den) > 1e-10; T, a, b, cc, den = T[ok_t], a[ok_t], b[ok_t], cc[ok_t], den[ok_t]
            if len(T) == 0: continue
            dx = pts[sel][:, 0:1] - a[None, :, 0]; dz = pts[sel][:, 2:3] - a[None, :, 2]  # (n, tri)
            u = (dx*(cc[:,2]-a[:,2])[None, :] - (cc[:,0]-a[:,0])[None, :]*dz) / den[None, :]
            v = ((b[:,0]-a[:,0])[None, :]*dz - dx*(b[:,2]-a[:,2])[None, :]) / den[None, :]
            inside = (u >= -1e-9) & (v >= -1e-9) & (u+v <= 1+1e-9)
            Y = a[None, :, 1] + u*(b[:,1]-a[:,1])[None, :] + v*(cc[:,1]-a[:,1])[None, :]
            Y = np.where(inside, Y, -np.inf); mx = Y.max(1); good = np.isfinite(mx)
            out[sel[good]] = mx[good]
        return out
    def sample(self, x, z):
        fx = (x-self.xs[0])/(self.xs[1]-self.xs[0]); fz = (z-self.zs[0])/(self.zs[1]-self.zs[0])
        ix = int(np.clip(np.floor(fx), 0, len(self.xs)-2)); iz = int(np.clip(np.floor(fz), 0, len(self.zs)-2))
        if not self.covered[iz, ix] and not self.covered[iz+1, ix+1]: return self.ground
        tx = float(np.clip(fx-ix, 0, 1)); tz = float(np.clip(fz-iz, 0, 1)); H = self.H
        return float((H[iz, ix]*(1-tx)+H[iz, ix+1]*tx)*(1-tz) + (H[iz+1, ix]*(1-tx)+H[iz+1, ix+1]*tx)*tz)
    def _lying(self):
        H = self.H; mask = self.covered & (H >= self.deck-0.06) & (H <= self.deck+0.35)
        zz, xx = np.where(mask); pts = np.stack([self.xs[xx], np.zeros(len(xx)), self.zs[zz]], 1); self.lying_mask = mask; self.lying_pts = pts
        self.rect_xz = (float(np.percentile(self.xs[xx], 1)), float(np.percentile(self.xs[xx], 99)),
                        float(np.percentile(self.zs[zz], 1)), float(np.percentile(self.zs[zz], 99))) if len(xx) else (self.xs[0], self.xs[-1], self.zs[0], self.zs[-1])
        self.flat_top = float(np.percentile(H[mask], 12)) if mask.any() else self.deck
        self.pillow_centre = None; self.obstacles = []
    def lenlat_rect(self, hl, lat):
        c = self.lying_pts; L = c @ hl; W = c @ lat; return (float(np.percentile(L, 2)), float(np.percentile(L, 98)), float(np.percentile(W, 2)), float(np.percentile(W, 98)))
    def pillow(self, hl, lat):
        L = self.lying_pts @ hl; W = self.lying_pts @ lat
        l0, l1, w0, w1 = self.lenlat_rect(hl, lat); wc = (w0+w1)/2
        m = (self.H[self.lying_mask] > self.flat_top+0.035) & (L > l0+0.55*(l1-l0)) & (np.abs(W-wc) < 0.35*(w1-w0))
        return float(np.median(L[m])) if m.sum() >= 20 else None
    def pillow_edge(self, hl, lat):
        L = self.lying_pts @ hl; W = self.lying_pts @ lat
        l0, l1, w0, w1 = self.lenlat_rect(hl, lat); wc = (w0+w1)/2
        m = (self.H[self.lying_mask] > self.flat_top+0.012) & (L > l0+0.45*(l1-l0)) & (np.abs(W-wc) < 0.35*(w1-w0))
        return float(np.percentile(L[m], 3)) if m.sum() >= 20 else None
    def backrest_face(self, hl, lat):
        ctr = self.tris.mean(1); l0 = self.lenlat_rect(hl, lat)[0]; L = ctr @ hl
        nrm = np.cross(self.tris[:, 1]-self.tris[:, 0], self.tris[:, 2]-self.tris[:, 0]); nl = np.maximum(np.linalg.norm(nrm, axis=1), 1e-12)
        m = (np.abs(nrm[:, 1]/nl) < 0.7) & ((nrm @ hl)/nl > 0.5) & (ctr[:, 1] > self.deck+0.1) & (L < l0+0.1)
        return float(np.percentile((self.tris[m].reshape(-1, 3) @ hl), 95)) if m.sum() >= 3 else l0
    def finish_obstacles(self, hl, lat):
        # Real rails/boards above the height field (pillow/mattress/raised section match the field, so they stay out).
        ctr = self.tris.mean(1)
        ix = np.clip(np.searchsorted(self.xs, ctr[:, 0])-1, 0, len(self.xs)-2); iz = np.clip(np.searchsorted(self.zs, ctr[:, 2])-1, 0, len(self.zs)-2)
        hg = self.H[iz, ix]
        nrm = np.cross(self.tris[:, 1]-self.tris[:, 0], self.tris[:, 2]-self.tris[:, 0]); nl = np.maximum(np.linalg.norm(nrm, axis=1), 1e-12)
        ny = np.abs(nrm[:, 1]/nl); above = ctr[:, 1]-hg
        in_rect = (ctr[:, 0] >= self.rect_xz[0]-0.02) & (ctr[:, 0] <= self.rect_xz[1]+0.02) & (ctr[:, 2] >= self.rect_xz[2]-0.02) & (ctr[:, 2] <= self.rect_xz[3]+0.02)
        # horizontal: only well above the (median-filtered) field, so pillow/mattress/raised-section tops stay out
        # vertical: keep unless it is the side face of a surface already in the field inside the lying rect (pillow sides)
        cand = np.where((ctr[:, 1] > self.deck+0.045) & (((ny >= 0.6) & (above > 0.05)) | ((ny < 0.6) & ((above > -0.02) | ~in_rect))))[0]
        self.obstacles = []
        if len(cand) == 0: return
        pts = []
        for t in self.tris[cand]:
            e = max(float(np.linalg.norm(t[1]-t[0])), float(np.linalg.norm(t[2]-t[0])), float(np.linalg.norm(t[2]-t[1])))
            n = int(np.clip(np.ceil(e/0.04), 1, 24))
            for i in range(n+1):
                for j in range(n+1-i): pts.append(t[0] + (i/n)*(t[1]-t[0]) + (j/n)*(t[2]-t[0]))
        P = np.array(pts); LLU = np.stack([P @ hl, P @ lat, P[:, 1]], 1)
        pe = self.pillow_edge(hl, lat)
        if pe is not None:
            l0p, l1p, w0p, w1p = self.lenlat_rect(hl, lat); wcp = (w0p+w1p)/2
            keep = ~((LLU[:, 0] > pe-0.03) & (LLU[:, 0] < pe+0.5) & (np.abs(LLU[:, 1]-wcp) < 0.38*(w1p-w0p)) & (LLU[:, 2] < self.flat_top+0.14) & (LLU[:, 2] > self.deck-0.02))
            P, LLU = P[keep], LLU[keep]
            if len(P) == 0: return
        leaves = []
        def split(idx):
            Q = LLU[idx]; ext = Q.max(0)-Q.min(0)
            if ext.max() <= 0.11: leaves.append(idx); return
            ax = int(ext.argmax()); mid = 0.5*(Q[:, ax].min()+Q[:, ax].max()); a, b = idx[Q[:, ax] < mid], idx[Q[:, ax] >= mid]
            if len(a) < 4 or len(b) < 4: leaves.append(idx); return
            split(a); split(b)
        split(np.arange(len(P)))
        axes = [hl, lat, UP]
        for idx in leaves:
            Q = LLU[idx]; lo, hi = Q.min(0), Q.max(0); ext, c = hi-lo, (lo+hi)/2
            cen = hl*c[0] + lat*c[1] + UP*c[2]; srt = np.sort(ext)
            if len(idx) >= 20 and ext.max() > 2.0*srt[1] and srt[1] < 0.06:
                axv = axes[int(ext.argmax())]; rel = P[idx]-cen; d = rel - np.outer(rel @ axv, axv)
                r = float(np.clip(np.percentile(np.linalg.norm(d, axis=1), 97), 0.008, 0.04))
                hl2 = max(ext.max()/2-r*0.6, 0.01)
                self.obstacles.append(dict(kind="capsule", p0=(cen-axv*hl2), p1=(cen+axv*hl2), radius=r))
            else:
                half = np.abs(hl)*max(ext[0]/2, 0.008) + np.abs(lat)*max(ext[1]/2, 0.008) + np.abs(UP)*max(ext[2]/2, 0.008)
                self.obstacles.append(dict(kind="box", center=cen, half=half))
class Person:
    def __init__(self, path):
        self.glb = GLB(path); g = self.glb
        (pos, idx, jw, w, nrm), mname = g.body_prim()
        self.mesh_name = mname; self.pos_rest = pos; self.idx = idx; self.joints = jw; self.weights = w; self.normals_rest = nrm
        self.dom = jw[np.arange(len(jw)), np.argmax(w, axis=1)]
        defs = seg_defs(); self.defs = defs
        prox2seg = {d[1]: k for k, d in enumerate(defs)}
        seg_of_node = {}
        def seg_for(node):
            if node in seg_of_node: return seg_of_node[node]
            nm = g.nodes[node].get('name')
            v = prox2seg.get(nm, seg_for(g.parent[node]) if g.parent[node] >= 0 else -1)
            seg_of_node[node] = v; return v
        self.seg_of_joint = {j: seg_for(g.joint_nodes[j]) for j in range(len(g.joint_nodes))}
        self.seg_id = np.array([self.seg_of_joint[j] for j in self.dom]); head_node = g.name2node.get('head')
        cp, cj, cw, cs = [], [], [], []
        for nm2, (pos2, idx2, jw2, w2, nr2) in g.export_meshes():
            if jw2 is None or nm2 == self.mesh_name: continue
            dom2 = jw2[np.arange(len(jw2)), np.argmax(w2, axis=1)]
            cp.append(pos2); cj.append(jw2); cw.append(w2); cs.append(np.array([self.seg_of_joint.get(int(j), -1) for j in dom2]))
        self.cloth_pos = np.vstack(cp) if cp else None
        self.cloth_joints = np.concatenate(cj) if cj else None; self.cloth_weights = np.concatenate(cw) if cw else None; self.cloth_seg = np.concatenate(cs) if cs else None
        def in_subtree(node, anc):
            while node >= 0 and node != anc: node = g.parent[node]
            return node == anc
        neck_node = g.name2node['neck01']; self.is_head = np.array([in_subtree(g.joint_nodes[j], head_node) for j in self.dom])
        self.is_neck = np.array([in_subtree(g.joint_nodes[j], neck_node) and not h for j, h in zip(self.dom, self.is_head)])
        vol = abs(g.body_volume()) * 1060.0
        self.weight = float(np.clip(vol, 40, 120)) if 35 <= vol <= 130 else 70.0
        self.weight_source = "skin volume x 1060 kg/m3" if 35 <= vol <= 130 else "fallback 70 kg (skin volume implausible)"
        self.front_local = {}; self.side_local = {}; self.up_local = {}
        for ni in g.joint_nodes:
            R = g.world_rest[ni][:3, :3]; self.front_local[ni] = R.T @ np.array([0., 0, 1]); self.side_local[ni] = R.T @ np.array([1., 0, 0]); self.up_local[ni] = R.T @ np.array([0., 1, 0])
    def target_locals(self, posture, arm=None, seat=None):
        g = self.glb; q = {i: g.rest_q[i].copy() for i in range(len(g.nodes))}
        def align(bone, target_dir, end):
            W, info = g.fk_quats_pos(q); bn = g.name2node[bone]; en = g.name2node[end]
            cur = unit(info[en][1]-info[bn][1]); Rd = rot_between(cur, unit(target_dir)); neww = mat_to_q(Rd @ q_to_mat(info[bn][0])); par = g.parent[bn]
            pw = info[par][0] if par >= 0 else np.array([0., 0, 0, 1]); q[bn] = qmul(qinv(pw), neww)
        d = np.radians; arm = arm or {}; seat = seat or {}
        if posture == "seated":
            lean = float(seat.get("spine_lean", 3.0)); ext = float(seat.get("neck_ext", 6.0))
            align("spine03", np.array([0., np.cos(d(lean)), -np.sin(d(lean))]), "spine01")
            align("spine01", np.array([0., np.cos(d(lean)), -np.sin(d(lean))]), "neck01")
            align("neck01", np.array([0., np.cos(d(ext)), -np.sin(d(ext))]), "head")
        for s, sgn in (("L", 1), ("R", -1)):
            if posture == "supine":
                out = float(arm.get("out", 0.20))
                align(f"shoulder01.{s}", np.array([sgn*out, -0.97, -0.08]), f"lowerarm01.{s}")
                if arm.get("belly"):
                    align(f"lowerarm01.{s}", np.array([-sgn*0.65, -0.30, 0.70]), f"wrist.{s}")
                else:
                    align(f"lowerarm01.{s}", np.array([-sgn*float(arm.get("fore_in", 0.03)), -0.98, 0.18]), f"wrist.{s}")
            else:
                down = float(seat.get("thigh_down_deg", -4.0)); sb = float(seat.get("shin_back_deg", 0.0))
                shin_b = np.radians(sb)
                align(f"pelvis.{s}", np.array([sgn*0.17, -np.sin(d(down)), np.cos(d(down))]), f"lowerleg01.{s}")
                align(f"lowerleg01.{s}", np.array([0., -np.cos(shin_b), -np.sin(shin_b)]), f"foot.{s}")
                uf = float(seat.get("upper_fwd_deg", 10.0)); fd = float(seat.get("fore_down_deg", 10.0))
                align(f"shoulder01.{s}", np.array([sgn*np.sin(d(8)), -np.cos(d(uf))*np.cos(d(8)), np.sin(d(uf))*np.cos(d(8))]), f"lowerarm01.{s}")
                align(f"lowerarm01.{s}", np.array([-sgn*np.sin(d(10)), -np.sin(d(fd)), np.cos(d(fd))]), f"wrist.{s}")
                align(f"wrist.{s}", np.array([-sgn*0.10, -np.sin(d(down)), np.cos(d(down))]), f"finger3-1.{s}")
                align(f"foot.{s}", np.array([0., -0.45, 1.0]), f"toe1-1.{s}")
        return q
def signed_angle(ref, dvec, axis): return float(np.arctan2(np.cross(ref, dvec) @ axis, ref @ dvec))
def widen(lo, hi):
    lo, hi = max(lo, -170.0), min(hi, 170.0)
    return [float(-2.0 if lo > -1.0 else lo), float(2.0 if hi < 1.0 else hi)]
def build_plan(person, support, kind, posture):
    g = person.glb; spec_sup = SUPPORTS[kind]
    if posture == "supine":
        hl = spec_sup["head"]; front_img = UP.copy(); lat = unit(np.cross(hl, UP)); P = np.column_stack([unit(np.cross(hl, front_img)), hl, front_img])
    else:
        hl = np.array([0., 0, 1]); front_img = hl.copy(); lat = unit(np.cross(hl, UP)); P = np.column_stack([unit(np.cross(UP, front_img)), UP, front_img])
    support.finish_obstacles(hl, lat)
    l0p, l1p, w0p, w1p = support.lenlat_rect(hl, lat)
    def Rpos(n): return g.world_rest[g.name2node[n]][:3, 3].copy()
    arm = None; seat = None; hands_belly = False; seat_slide = 0.0; seat_reachable = True
    if posture == "supine":
        sh_lat = abs(float(Rpos("shoulder01.L")[0])); up_len = float(np.linalg.norm(Rpos("lowerarm01.L")-Rpos("shoulder01.L"))); fo_len = float(np.linalg.norm(Rpos("wrist.L")-Rpos("lowerarm01.L")))
        ci = [d[0] for d in person.defs].index("chest"); torso_half = float(np.ptp(person.pos_rest[person.seg_id == ci][:, 0])/2) if (person.seg_id == ci).any() else 0.20
        rail_lat = None; wc0 = (w0p+w1p)/2
        for ob in support.obstacles:
            if ob.get("kind") == "capsule":
                cen = (np.asarray(ob["p0"])+np.asarray(ob["p1"]))/2; dv = np.asarray(ob["p1"])-np.asarray(ob["p0"])
                if abs(float(dv @ hl)) > 0.12 and abs(float(dv @ lat)) < 0.03: rail_lat = abs(float(cen @ lat)-wc0)
        rect_half = (w1p-w0p)/2; allow = rect_half-0.075
        if rail_lat is not None: allow = min(allow, rail_lat-0.055)
        if rect_half-torso_half < 0.085: arm = {"out": 0.10, "belly": True}; hands_belly = True
        else: arm = {"out": float(np.clip((allow-sh_lat+fo_len*0.03)/up_len, 0.02, 0.20))}
    else:
        thigh_len = float(np.linalg.norm(Rpos("lowerleg01.L")-Rpos("pelvis.L"))); shin_len = float(np.linalg.norm(Rpos("foot.L")-Rpos("lowerleg01.L")))
        pelv = person.pos_rest[person.seg_id == 0]; pelv_b = pelv[pelv[:, 2] < np.percentile(pelv[:, 2], 25)] if len(pelv) else pelv
        pelvis_drop = float(Rpos("root")[1]-pelv_b[:, 1].min()) if len(pelv_b) else 0.10
        fi = [d[0] for d in person.defs].index("footL"); ankle_h = float(Rpos("foot.L")[1]-person.pos_rest[person.seg_id == fi][:, 1].min())
        down, sb, seat_slide, seat_reachable = seated_leg_targets(thigh_len, shin_len, support.flat_top+pelvis_drop, ankle_h, support.ground)
        down = float(min(down+3.0, 42.0))
        seat = {"thigh_down_deg": down, "shin_back_deg": sb, "upper_fwd_deg": 22.0, "fore_down_deg": 48.0, "spine_lean": 0.0, "neck_ext": -4.0, "_down": down}
    locals_person = person.target_locals(posture, arm=arm, seat=seat)
    Wp, infop = g.fk_quats_pos(locals_person)
    def Ppos(name): return infop[g.name2node[name]][1]
    root_p = Ppos("root")
    def off(p): return P @ (p-root_p)
    l0, l1, w0, w1 = support.lenlat_rect(hl, lat)
    if posture == "supine":
        pc = support.pillow(hl, lat); edge = support.pillow_edge(hl, lat)
        head_off = off(Ppos("head")) @ hl
        shoulder_off = (off(Ppos("shoulder01.L")) @ hl + off(Ppos("shoulder01.R")) @ hl)/2
        toe_off = min(off(Ppos("toe1-1.L")) @ hl, off(Ppos("toe1-1.R")) @ hl)
        top_off = head_off + 0.20
        if edge is not None: root_len = edge - shoulder_off + 0.03
        elif pc is not None: root_len = pc - head_off
        else: root_len = (l0+l1)/2 - (top_off+toe_off)/2
        toe_min = l0+0.01
        for ob in support.obstacles:
            if ob.get("kind") == "capsule":
                cen = (np.asarray(ob["p0"], float)+np.asarray(ob["p1"], float))/2; extL = max(float(np.asarray(ob["p0"]) @ hl), float(np.asarray(ob["p1"]) @ hl))+float(ob["radius"])
            else:
                cen = np.asarray(ob["center"], float); extL = float(cen @ hl+np.sum(np.abs(hl)*np.asarray(ob["half"], float)))
            if float(cen @ hl) < l0+0.10: toe_min = max(toe_min, extL+0.03)
        root_len = float(np.clip(root_len, toe_min-toe_off, l1-top_off)) if (top_off-toe_off) < (l1-l0) else (l0+l1)/2-(top_off+toe_off)/2
    else:
        root_len = (l0+l1)/2
    root_lat = (w0+w1)/2; root_prov = hl*root_len + lat*root_lat; root_node = g.name2node["root"]
    qsup = dict(locals_person); qsup[root_node] = mat_to_q(P @ g.world_rest[root_node][:3, :3])
    Wsup, infosup = g.fk_quats_pos(qsup, {root_node: root_prov})
    def Spos(name): return infosup[g.name2node[name]][1]
    def Squat(name): return infosup[g.name2node[name]][0]
    verts_sup = g.pose_verts(person.pos_rest, person.joints, person.weights, Wsup)
    defs = person.defs
    if posture == "seated":
        m = person.seg_id == 0
        back_off = float(np.min((verts_sup[m]-root_prov) @ hl)) if m.any() else -0.1
        root_len = support.backrest_face(hl, lat) - back_off + 0.008 + seat_slide
        if (seat or {}).get("_down", 0.0) > 2.0: root_len += float(np.clip((l1+0.02)-root_len, 0.0, 0.10))
        root_prov = hl*root_len + lat*root_lat
        Wsup, infosup = g.fk_quats_pos(qsup, {root_node: root_prov})
        verts_sup = g.pose_verts(person.pos_rest, person.joints, person.weights, Wsup)
    hipw = 0.0; mi = person.seg_id == 0
    if mi.any(): hipw = float(np.ptp(verts_sup[mi] @ lat))
    check_width(w1-w0, hipw)
    segs = []; byname = {}
    for k, (name, prox, distal, parent, gkind, frac, jkind, side) in enumerate(defs):
        P0 = Spos(prox)
        if distal: P1raw = Spos(distal)
        elif name == "neckhead": P1raw = Spos("head")
        elif name.startswith("hand"): P1raw = P0 + unit(Spos(prox)-Spos(defs[[i for i, x in enumerate(defs) if x[0] == "forearm"+name[-1]][0]][1]))*0.17
        elif name.startswith("foot"): P1raw = Spos(f"toe1-1.{name[-1]}")
        else: P1raw = P0
        seg = dict(name=name, prox=prox, distal=distal, parent=parent, gkind=gkind, frac=frac, jkind=jkind, side=side,
                   origin=P0.copy(), P1raw=P1raw, mass=frac*person.weight, idx=k)
        segs.append(seg); byname[name] = seg
    for seg in segs:
        seg["d_dir"] = unit(seg["P1raw"]-seg["origin"]) if np.linalg.norm(seg["P1raw"]-seg["origin"]) > 1e-6 else UP.copy()
    for seg in segs:
        name = seg["name"]
        if name == "pelvis":
            seg["frame"] = q_to_mat(Squat("root")); seg["limits"] = []; seg["stiff"] = []; continue
        par = byname[seg["parent"]]; p_dir = par["d_dir"]; dvec = seg["d_dir"]
        pnode = g.name2node[par["prox"]]
        front_p = q_to_mat(Squat(par["prox"])) @ person.front_local[pnode]; side_p = q_to_mat(Squat(par["prox"])) @ person.side_local[pnode]; js = JOINTS[name]
        up_p = q_to_mat(Squat(par["prox"])) @ person.up_local[pnode]
        if js.get("ref") == "foot": ref = unit(front_p-p_dir*(front_p @ p_dir))
        elif seg["jkind"] == "hinge" or name.startswith("hand"): ref = p_dir if js.get("ref") != "neg" else -p_dir
        elif js.get("ref") == "neg": ref = -up_p
        else: ref = up_p
        posref = {"front": front_p, "back": -front_p, "parent": p_dir}[js.get("pos", "front")]
        crd = np.cross(ref, dvec)
        if np.linalg.norm(crd) > 0.25:  # bent joint: positive flexion axis follows ref->d rotation
            fx = side_p if (crd @ side_p) >= 0 else -side_p
        else:  # straight joint: flexion moves the segment toward the anatomical front/back
            fx = side_p if (np.cross(side_p, dvec) @ posref) > 0 else -side_p
        fx = unit(fx-dvec*(fx @ dvec)) if abs(fx @ dvec) < 0.999 else fx
        fy = unit(np.cross(dvec, fx)); seg["frame"] = np.column_stack([fx, fy, dvec]); tflex = np.degrees(signed_angle(ref, dvec, fx))
        lims = [widen(js["flex"][0]-tflex, js["flex"][1]-tflex)]; stiffs = [js["k"]]
        if seg["jkind"] == "3hinge":
            outward = unit((seg["side"]*side_p) if js.get("abdmode") == "out" else side_p)
            tabd = float(np.degrees(np.arctan2(dvec @ outward, np.sqrt(max(1e-9, 1-(dvec @ outward)**2)))))
            apos = unit(np.cross(dvec, outward)) if np.linalg.norm(np.cross(dvec, outward)) > 1e-6 else fy
            if (fy @ apos) >= 0: lims.append(widen(js["abd"][0]-tabd, js["abd"][1]-tabd))
            else: lims.append(widen(-(js["abd"][1]-tabd), -(js["abd"][0]-tabd)))
            lims.append([-float(js["twist"]), float(js["twist"])]); stiffs += [js["k"]*0.8, js["k"]*0.5]
        if posture == "seated":  # trunk must balance upright on the seat: stiffer passive springs than supine sag
            mul = {"spine": 10, "chest": 10, "neckhead": 10}.get(name, 2 if name.startswith("thigh") else 1)
            stiffs = [k*mul for k in stiffs]
        seg["limits"] = lims; seg["stiff"] = stiffs; seg["jspec"] = js
    children = {}
    for seg in segs: children.setdefault(seg["parent"], []).append(seg["name"])
    def desc_mass(nm):
        s = byname[nm]; return s["mass"] + sum(desc_mass(c) for c in children.get(nm, []))
    for seg in segs:
        if not seg["stiff"]: seg["damp"] = []; continue
        dm = desc_mass(seg["name"]); L = float(np.linalg.norm(seg["P1raw"]-seg["origin"])) or 0.2
        Ifl = dm*(0.35*L*L+0.004); Itw = dm*0.006; Is = [Itw if i == 2 else Ifl for i in range(len(seg["stiff"]))]
        seg["damp"] = [float(2*np.sqrt(k*I)*1.15) for k, I in zip(seg["stiff"], Is)]
    for seg in segs:
        m = person.seg_id == seg["idx"]; vv = verts_sup[m]; F = seg["frame"]; P0 = seg["origin"]
        fax = unit(q_to_mat(Squat(seg["prox"])) @ person.front_local[g.name2node[seg["prox"]]]); seg["front_half"] = float(np.percentile(np.abs((vv-P0) @ fax), 99)) if len(vv) else 0.05
        seg["geoms"] = []
        def capsule(Pa, Pb, mask_local, trange=(0.2, 0.8)):
            L = float(np.linalg.norm(Pb-Pa)); ax = unit(Pb-Pa); src = vv if mask_local is None else mask_local; t = (src-Pa) @ ax; fc = (src-Pa) @ fax
            sel = (t > trange[0]*L) & (t < trange[1]*L)
            if sel.sum() < 20: sel = (t > 0) & (t < L)
            back = sel & (fc < 0); use = back if back.sum() >= 20 else sel
            r = float(np.percentile(np.linalg.norm((src[use]-Pa) - np.outer(t[use], ax), axis=1), 97)) if use.any() else 0.03
            r = float(np.clip(r, 0.012, 0.17))
            return dict(kind="capsule", p0l=(F.T @ (Pa-P0)).tolist(), p1l=(F.T @ (Pb-P0)).tolist(), r=r, Pa=Pa, Pb=Pb)
        if seg["gkind"] == "capsule":
            Pa = Spos(f"upperleg01.{seg['name'][-1]}") if seg["name"].startswith("thigh") else (Spos(f"upperarm01.{seg['name'][-1]}") if seg["name"].startswith("upperarm") else P0)
            if seg["name"].startswith(("thigh", "shin")):  # tapered leg: two capsules, proximal/distal radii
                Pm = (Pa+seg["P1raw"])/2
                g1 = capsule(Pa, Pm, None, (0.25, 0.60)); g2 = capsule(Pm, seg["P1raw"], None, (0.45, 0.92))
                g1["mass"] = g2["mass"] = seg["mass"]/2; seg["geoms"] = [g1, g2]
            else:
                gg = capsule(Pa, seg["P1raw"], None); gg["mass"] = seg["mass"]; seg["geoms"] = [gg]
        elif seg["gkind"] == "box" and seg["name"] in ("pelvis", "spine", "chest"):
            C = (vv-P0) @ F; med = float(np.median(C[:, 0])) if len(C) else 0.0; seg["geoms"] = []
            for side_m in (C[:, 0] <= med, C[:, 0] > med):
                Cs = C[side_m]
                if len(Cs) < 20: continue
                lo = np.percentile(Cs, 0.7, axis=0); hi = np.percentile(Cs, 99.3, axis=0)
                seg["geoms"].append(dict(kind="ellipsoid", centerl=((lo+hi)/2).tolist(), half=np.maximum((hi-lo)/2, 0.008).tolist(), mass=seg["mass"]/2))
            if not seg["geoms"]:
                lo = np.percentile(C, 0.7, axis=0); hi = np.percentile(C, 99.3, axis=0)
                seg["geoms"] = [dict(kind="ellipsoid", centerl=((lo+hi)/2).tolist(), half=np.maximum((hi-lo)/2, 0.008).tolist(), mass=seg["mass"])]
        elif seg["gkind"] == "box":
            C = (vv-P0) @ F; lo = np.percentile(C, 0.7, axis=0); hi = np.percentile(C, 99.3, axis=0)
            seg["geoms"] = [dict(kind="box", centerl=((lo+hi)/2).tolist(), half=np.maximum((hi-lo)/2, 0.008).tolist(), mass=seg["mass"])]
        elif seg["gkind"] == "neckhead":
            Ph = Spos("head"); dh = unit(Ph-P0); hv = verts_sup[person.is_head]; top_off = float(np.percentile((hv-Ph) @ dh, 99.5))*0.99 if len(hv) else 0.15
            Ptop = Ph+dh*max(top_off, 0.05); nv = verts_sup[person.is_neck]
            g1 = capsule(P0, Ph, nv)
            Ch = Ph+dh*(max(top_off, 0.05)*0.45); hvb = hv[(hv-Ch) @ dh < 0] if len(hv) else hv
            rh = float(np.clip(np.percentile(np.linalg.norm(hvb-Ch, axis=1), 97), 0.06, 0.12)) if len(hvb) else 0.09
            g2 = dict(kind="sphere", centerl=(F.T @ (Ch-P0)).tolist(), r=rh, Pa=Ch, Pb=Ch)
            L1, L2 = np.linalg.norm(Ph-P0), np.linalg.norm(Ptop-Ph); tot = L1+L2; g1["mass"] = seg["mass"]*L1/tot; g2["mass"] = seg["mass"]*L2/tot
            g1["sub"] = "neck"; g2["sub"] = "head"; seg["geoms"] = [g1, g2]; seg["Ptop"] = Ptop
    clear = []
    for seg in segs:
        if posture == "seated" and not (seg["name"] == "pelvis" or seg["name"].startswith(("thigh", "shin", "foot"))): continue
        for gg in seg["geoms"]:
            if gg["kind"] in ("capsule", "sphere"):
                for tt in (0.0, 0.5, 1.0):
                    p = gg["Pa"]*(1-tt)+gg["Pb"]*tt; clear.append(p[1]-gg["r"]-support.sample(p[0], p[2]))
            else:
                cen = seg["origin"] + seg["frame"] @ np.array(gg["centerl"]); half = np.array(gg["half"])
                for ax in range(3):
                    for sgn in (-1, 1):
                        for u in (-1., 0., 1.):
                            for v in (-1., 0., 1.):
                                off = np.zeros(3); off[ax] = sgn*half[ax]
                                others = [i for i in range(3) if i != ax]; off[others[0]] = u*half[others[0]]; off[others[1]] = v*half[others[1]]
                                p = cen + seg["frame"] @ off; clear.append(p[1]-support.sample(p[0], p[2]))
    shift = 0.02-min(clear) if clear else 0.0; root_start = root_prov + UP*shift
    for seg in segs:
        seg["origin"] = seg["origin"] + UP*shift; seg["P1raw"] = seg["P1raw"] + UP*shift
        if "Ptop" in seg: seg["Ptop"] = seg["Ptop"] + UP*shift
        for gg in seg["geoms"]:
            if "Pa" in gg: gg["Pa"] = gg["Pa"] + UP*shift; gg["Pb"] = gg["Pb"] + UP*shift
    plan = dict(segs=segs, byname=byname, root_pos=root_start, root_prov=root_prov, P=P, hl=hl, lat=lat, left_axis=P[:, 0].copy(),
                qsup=qsup, locals_person=locals_person, verts_prov=verts_sup, root_node=root_node,
                kind=kind, posture=posture, support=support, person=person, hands_belly=hands_belly, seat_reachable=seat_reachable)
    return plan
def build_model(plan, support):
    spec = mujoco.MjSpec(); o = spec.option
    o.timestep = 0.002; o.integrator = mujoco.mjtIntegrator.mjINT_DISCRETE; o.solver = mujoco.mjtSolver.mjSOL_NEWTON; o.iterations = 100; o.tolerance = 1e-8
    o.cone = mujoco.mjtCone.mjCONE_ELLIPTIC; o.impratio = 10.0; o.gravity = [0, 0, -9.81]
    H = support.H; base = float(H[support.covered].min())-0.05; scale = max(0.1, float(H[support.covered].max()-H[support.covered].min())+0.1)
    nx, nz = H.shape[1], H.shape[0]; data_hf = np.where(support.covered, np.clip((H-base)/scale, 0, None), 0.0); rx0, rx1, rz0, rz1 = support.rect_xz
    XX, ZZ = np.meshgrid(support.xs, support.zs)
    data_hf[(XX < rx0-0.05) | (XX > rx1+0.05) | (ZZ < rz0-0.05) | (ZZ > rz1+0.05)] = 0.0  # boards/rails stay obstacles, not hfield
    data_hf = data_hf[:, ::-1].flatten()  # MJ cols: MJ-X ascending = support-X descending; rows: support-Z ascending
    spec.add_hfield(name="support_hf", size=[(support.xs[-1]-support.xs[0])/2, (support.zs[-1]-support.zs[0])/2, scale, 0.02], nrow=nz, ncol=nx, userdata=[0.0]*(nx*nz))
    cx = (support.xs[0]+support.xs[-1])/2; cz = (support.zs[0]+support.zs[-1])/2; pos_mj = MMAP @ np.array([cx, base, cz])
    ss = SUPPORTS[support.kind]
    spec.worldbody.add_geom(name="support_hf", type=mujoco.mjtGeom.mjGEOM_HFIELD, hfieldname="support_hf", pos=pos_mj.tolist(), solref=ss["solref"], solimp=SOLIMP, condim=3, friction=[1.0, 0.005, 0.0001], priority=1)
    spec.worldbody.add_geom(name="ground", type=mujoco.mjtGeom.mjGEOM_PLANE, size=[4, 4, 0.1], pos=[0, 0, support.ground], solref=[0.005, 1], solimp=SOLIMP, condim=3, friction=[1.0, 0.005, 0.0001], priority=1)
    for i, ob in enumerate(support.obstacles):
        kw = dict(name=f"obstacle{i}", solref=[0.005, 1], solimp=SOLIMP, condim=3, friction=[1.0, 0.005, 0.0001], priority=1)
        if ob.get("kind") == "capsule":
            ft = (MMAP @ np.asarray(ob["p0"], float)).tolist() + (MMAP @ np.asarray(ob["p1"], float)).tolist()
            spec.worldbody.add_geom(type=mujoco.mjtGeom.mjGEOM_CAPSULE, fromto=ft, size=[float(ob["radius"])], **kw)
        else:
            c, h = np.asarray(ob["center"], float), np.asarray(ob["half"], float)
            spec.worldbody.add_geom(type=mujoco.mjtGeom.mjGEOM_BOX, pos=(MMAP @ c).tolist(), size=[float(h[0]), float(h[2]), float(h[1])], **kw)
    term = {}
    for seg in plan["segs"]:
        nm = seg["name"]
        if seg["parent"] is None:
            body = spec.worldbody.add_body(name="b_"+nm, pos=(MMAP @ plan["root_pos"]).tolist(), quat=qw(mat_to_q(MMAP @ seg["frame"])))
            body.add_joint(name="root_free", type=mujoco.mjtJoint.mjJNT_FREE)
        else:
            par = plan["byname"][seg["parent"]]; pb = term[seg["parent"]]
            rel = par["frame"].T @ (seg["origin"]-par["origin"]); Frel = par["frame"].T @ seg["frame"]
            if seg["jkind"] == "hinge":
                body = pb.add_body(name="b_"+nm, pos=rel.tolist(), quat=qw(mat_to_q(Frel)))
                j = body.add_joint(name="j_"+nm, type=mujoco.mjtJoint.mjJNT_HINGE, axis=[1, 0, 0], limited=True,
                                   range=seg["limits"][0], stiffness=[seg["stiff"][0], 0, 0], springref=0.0, damping=[seg["damp"][0], 0, 0])
            else:
                b1 = pb.add_body(name="b_"+nm+"_1", pos=rel.tolist(), quat=qw(mat_to_q(Frel)))
                b1.mass = 1e-7; b1.inertia = [1e-9, 1e-9, 1e-9]; b1.ipos = [0, 0, 0]; b1.explicitinertial = True
                b1.add_joint(name="j_"+nm+"_x", type=mujoco.mjtJoint.mjJNT_HINGE, axis=[1, 0, 0], limited=True,
                             range=seg["limits"][0], stiffness=[seg["stiff"][0], 0, 0], springref=0.0, damping=[seg["damp"][0], 0, 0])
                b2 = b1.add_body(name="b_"+nm+"_2", pos=[0, 0, 0], quat=[1, 0, 0, 0])
                b2.mass = 1e-7; b2.inertia = [1e-9, 1e-9, 1e-9]; b2.ipos = [0, 0, 0]; b2.explicitinertial = True
                b2.add_joint(name="j_"+nm+"_y", type=mujoco.mjtJoint.mjJNT_HINGE, axis=[0, 1, 0], limited=True,
                             range=seg["limits"][1], stiffness=[seg["stiff"][1], 0, 0], springref=0.0, damping=[seg["damp"][1], 0, 0])
                body = b2.add_body(name="b_"+nm, pos=[0, 0, 0], quat=[1, 0, 0, 0])
                body.add_joint(name="j_"+nm+"_z", type=mujoco.mjtJoint.mjJNT_HINGE, axis=[0, 0, 1], limited=True,
                               range=seg["limits"][2], stiffness=[seg["stiff"][2], 0, 0], springref=0.0, damping=[seg["damp"][2], 0, 0])
        for gi, gg in enumerate(seg["geoms"]):
            ctype = 3 if nm.startswith(("hand", "forearm")) else 1; caff = 2 if nm.startswith("thigh") else 0
            kw = dict(name=f"g_{nm}_{gi}", condim=3, friction=[1.0, 0.005, 0.0001], solref=[0.006, 1], solimp=SOLIMP, priority=0, mass=float(gg["mass"]), contype=ctype, conaffinity=caff)
            if gg["kind"] == "capsule": body.add_geom(type=mujoco.mjtGeom.mjGEOM_CAPSULE, fromto=gg["p0l"]+gg["p1l"], size=[gg["r"]], **kw)
            elif gg["kind"] == "sphere": body.add_geom(type=mujoco.mjtGeom.mjGEOM_SPHERE, pos=gg["centerl"], size=[gg["r"]], **kw)
            elif gg["kind"] == "ellipsoid": body.add_geom(type=mujoco.mjtGeom.mjGEOM_ELLIPSOID, pos=gg["centerl"], size=gg["half"], **kw)
            else: body.add_geom(type=mujoco.mjtGeom.mjGEOM_BOX, pos=gg["centerl"], size=gg["half"], **kw)
        term[nm] = body
    model = spec.compile()
    model.hfield_data[:] = data_hf
    try: model.tree_sleep_policy[:] = int(mujoco.mjtSleepPolicy.mjSLEEP_NEVER)
    except Exception: pass
    model.opt.enableflags |= int(mujoco.mjtEnableBit.mjENBL_SPECULATIVE)
    for seg in plan["segs"]:
        names = [] if seg["parent"] is None else ([f"j_{seg['name']}"] if seg["jkind"] == "hinge" else [f"j_{seg['name']}_x", f"j_{seg['name']}_y", f"j_{seg['name']}_z"])
        for jn, lim, kk, dd in zip(names, seg["limits"], seg["stiff"], seg["damp"]):
            jid = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_JOINT, jn); model.jnt_range[jid] = np.radians(lim); model.jnt_stiffness[jid] = kk
            model.dof_damping[model.jnt_dofadr[jid]] = dd; model.qpos_spring[model.jnt_qposadr[jid]] = 0.0
    return model, term
def mj_to_sup_mat(xmat_mj): return MMAP @ np.asarray(xmat_mj).reshape(3, 3)
def extract(model, data, plan):
    """Final segment geoms (support coords) + terminal frames per segment."""
    segs_out = []; frames = {}
    for seg in plan["segs"]:
        bid = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_BODY, "b_"+seg["name"])
        Fsup = mj_to_sup_mat(data.xmat[bid]); frames[seg["name"]] = Fsup
        for gi, gg in enumerate(seg["geoms"]):
            gid = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_GEOM, f"g_{seg['name']}_{gi}")
            def topoints(local):
                pm = data.xpos[bid] + data.xmat[bid].reshape(3, 3) @ np.array(local, float); return MMAP @ pm
            if gg["kind"] == "capsule": segs_out.append(dict(name=seg["name"]+(("_"+gg["sub"]) if "sub" in gg else ""), kind="capsule", p0=topoints(gg["p0l"]).tolist(), p1=topoints(gg["p1l"]).tolist(), radius=gg["r"], mass_kg=gg["mass"]))
            elif gg["kind"] == "sphere": segs_out.append(dict(name=seg["name"]+(("_"+gg["sub"]) if "sub" in gg else ""), kind="sphere", center=topoints(gg["centerl"]).tolist(), radius=gg["r"], mass_kg=gg["mass"]))
            elif gg["kind"] == "ellipsoid": segs_out.append(dict(name=seg["name"], kind="ellipsoid", center=topoints(gg["centerl"]).tolist(), axes=Fsup.T.tolist(), size=(2*np.array(gg["half"])).tolist(), mass_kg=gg["mass"]))
            else: segs_out.append(dict(name=seg["name"], kind="box", center=topoints(gg["centerl"]).tolist(), axes=Fsup.T.tolist(), size=(2*np.array(gg["half"])).tolist(), mass_kg=gg["mass"]))
    return segs_out, frames
def simulate(plan, support, max_seconds=40.0):
    model, term = build_model(plan, support)
    data = mujoco.MjData(model); mujoco.mj_forward(model, data)
    start_root = data.qpos[:3].copy()
    bad = [float(data.contact[i].dist) for i in range(data.ncon) if data.contact[i].dist < -0.02 and (model.geom_priority[data.contact[i].geom1] >= 1 or model.geom_priority[data.contact[i].geom2] >= 1)]
    if bad: raise Refusal("The starting pose overlaps the support, so no settle was run.")
    still = 0; steps = 0; maxsteps = int(max_seconds/0.002)
    for steps in range(1, maxsteps+1):
        mujoco.mj_step(model, data)
        if steps % 50 == 0:
            if not np.all(np.isfinite(data.qpos)): raise Refusal("The settle became unstable, so no pose was written.")
            dx = data.qpos[0]-start_root[0]; dy = data.qpos[1]-start_root[1]
            if dx*dx+dy*dy > 0.35**2: raise Refusal("The body slides off the support during the settle, so no pose was written.")
            if float(np.max(np.abs(data.qvel))) < 0.003: still += 50  # rest threshold (m/s, rad/s), sustained 0.5 s
            else: still = 0
            if still >= 250:
                for _ in range(100): mujoco.mj_step(model, data); steps += 1
                break
    else:
        raise Refusal("The body does not come to rest within 40 seconds of simulated time, so no pose was written.")
    segs_out, frames = extract(model, data, plan)
    margins = []
    for seg in plan["segs"]:
        names = [] if seg["parent"] is None else ([f"j_{seg['name']}"] if seg["jkind"] == "hinge" else [f"j_{seg['name']}_x", f"j_{seg['name']}_y", f"j_{seg['name']}_z"])
        for jn, lim in zip(names, seg["limits"]):
            jid = mujoco.mj_name2id(model, mujoco.mjtObj.mjOBJ_JOINT, jn); q = float(data.qpos[model.jnt_qposadr[jid]]); margins.append(np.degrees(min(q-np.radians(lim[0]), np.radians(lim[1])-q)))
    margin = float(min(margins)) if margins else 0.0
    if margin < -0.5: raise Refusal("The settle breaks a joint limit, so no pose was written.")
    sup_geoms = {i for i in range(model.ngeom) if model.geom_priority[i] >= 1}
    root_sup = MMAP @ data.qpos[:3]
    forces = [0.0, 0.0]; f = np.empty(6)
    for i in range(data.ncon):
        c = data.contact[i]
        if c.geom1 in sup_geoms or c.geom2 in sup_geoms:
            mujoco.mj_contactForce(model, data, i, f)
            if f[0] > 0:
                lat = float((MMAP @ c.pos - root_sup) @ plan.get("left_axis", plan["lat"])); forces[0 if lat >= 0 else 1] += float(f[0])
    tot = sum(forces)
    return dict(model=model, data=data, segs=segs_out, frames=frames, steps=int(steps), margin=margin, final_speed=float(np.max(np.abs(data.qvel))) if len(data.qvel) else 0.0, force_share=(forces[0]/tot if tot > 0 else None), settle_seconds=float(steps*0.002))
def posed_from_bone_worlds(person, plan, bone_world_R, root_pos_sup):
    g = person.glb; locals_q = {}; world_q = {}
    des_q = {n: mat_to_q(R) for n, R in bone_world_R.items()}
    def rec(node, parent_wq):
        wq = des_q[node] if node in des_q else qmul(parent_wq, g.rest_q[node])
        world_q[node] = wq; locals_q[node] = qmul(qinv(parent_wq), wq)
        for c in g.children[node]: rec(c, wq)
    for r in g.roots: rec(r, np.array([0., 0, 0, 1]))
    W = g.fk_mats(locals_q, {plan["root_node"]: np.asarray(root_pos_sup, float)})
    return locals_q, W, world_q
def measure(person, support, plan, world_mats, frames_world_bones):
    g = person.glb
    verts = g.pose_verts(person.pos_rest, person.joints, person.weights, world_mats)
    norms = g.pose_normals(person.normals_rest, person.joints, person.weights, g.world_rest, world_mats)
    surf = support.surface_y(verts); fallback = np.isnan(surf) & (verts[:, 1] < support.deck); surf = np.where(fallback, support.ground, surf)
    Wq_pos = {}
    for ni in range(len(g.nodes)): Wq_pos[ni] = (world_mats[ni][:3, 3], world_mats[ni][:3, :3])
    seginfo = {}
    for seg in plan["segs"]:
        bn = g.name2node[seg["prox"]]; pos, R = Wq_pos[bn]
        front = R @ person.front_local[bn]; side = R @ person.side_local[bn]
        if seg["distal"]: dpos = Wq_pos[g.name2node[seg["distal"]]][0]
        elif seg["name"].startswith("foot"): dpos = Wq_pos[g.name2node[f"toe1-1.{seg['name'][-1]}"]][0]
        elif seg["name"] == "neckhead": dpos = Wq_pos[g.name2node["head"]][0]
        else: dpos = pos + seg["d_dir"]*0.1
        seginfo[seg["name"]] = dict(pos=pos, front=front, side=side, dpos=dpos, seg=seg)
    rel_front = np.zeros(len(verts)); along = np.zeros(len(verts))
    for nm, si in seginfo.items():
        m = person.seg_id == si["seg"]["idx"]
        if not m.any(): continue
        dvec = unit(si["dpos"]-si["pos"]) if np.linalg.norm(si["dpos"]-si["pos"]) > 1e-6 else si["seg"]["d_dir"]; rel_front[m] = (verts[m]-si["pos"]) @ si["front"]; along[m] = (verts[m]-si["pos"]) @ dvec
    names = {d[0]: k for k, d in enumerate(person.defs)}
    def fh(nm): return plan["byname"][nm].get("front_half", 0.05)
    fhv = np.array([fh(person.defs[i][0]) for i in person.seg_id])
    def region(mask):
        m = mask & np.isfinite(surf)
        if m.sum() == 0: return dict(gap_mm=None, sink_mm=None, gap_largest_mm=None, verts=int(mask.sum()))
        gaps = verts[m, 1]-surf[m]; low = int(np.argmin(verts[m, 1]))
        return dict(gap_mm=float(gaps[low]*1000), sink_mm=float(max(0.0, -gaps.min())*1000),
                    gap_largest_mm=float(gaps.max()*1000), verts=int(m.sum()))
    ny = norms[:, 1] if norms is not None else np.zeros(len(verts)); S = lambda nm: person.seg_id == names[nm]; under = ny < -0.25
    R = {}
    R["head"] = region(S("neckhead") & person.is_head & (rel_front < 0) & (ny < -0.3))
    R["upper_back"] = region((S("chest") | S("spine")) & (rel_front < -0.45*fhv) & under)
    thi = [k for k, d in enumerate(person.defs) if d[0].startswith("thigh")]; butt = S("pelvis") | (np.isin(person.seg_id, thi) & (along < 0.09))
    R["buttocks"] = region(butt & (rel_front < -0.45*fhv) & under)
    feet = [k for k, d in enumerate(person.defs) if d[0].startswith("foot")]; R["thighs_calves"] = region(np.isin(person.seg_id, thi+[k for k, d in enumerate(person.defs) if d[0].startswith("shin")]) & (rel_front < -0.3*fhv) & under)
    R["heels"] = region(np.isin(person.seg_id, feet) & (along < 0.10) & (ny < -0.35))
    R["overall_sinking_mm"] = float(max(0.0, -(verts[:, 1]-np.where(np.isfinite(surf), surf, verts[:, 1])).min())*1000) if np.isfinite(surf).any() else None
    chest_len = float(np.linalg.norm(plan["byname"]["chest"]["P1raw"]-plan["byname"]["chest"]["origin"]))
    R["shoulder_blades"] = region(S("chest") & (along > 0.5*chest_len) & (rel_front < 0) & under)
    R["lower_back"] = region(S("spine") & (rel_front < 0) & under)
    hands_idx = [k for k, d in enumerate(person.defs) if d[0].startswith("hand")]
    R["hands"] = region(np.isin(person.seg_id, hands_idx) & (ny < -0.25))
    R["rail_crossing_mm"] = None; R["hand_to_trunk_mm"] = None; R["hand_to_thigh_mm"] = None; R["hand_to_rail_mm"] = None; R["trunk_pitch_deg"] = None
    R["head_pitch_deg"] = None; R["foot_heel_mm"] = None; R["foot_ball_mm"] = None
    def mindist_pts(A, B):
        if len(A) == 0 or len(B) == 0: return None
        best = 1e18
        for i in range(0, len(A), 512): best = min(best, float(np.linalg.norm(A[i:i+512, None, :]-B[None, :, :], axis=2).min()))
        return best*1000
    hand_mask = np.isin(person.seg_id, hands_idx)
    if plan.get("hands_belly"): R["hand_to_trunk_mm"] = mindist_pts(verts[hand_mask], verts[np.isin(person.seg_id, [0, 1, 2])][::2])
    R["backrest_gap_mm"] = None
    if plan.get("posture") == "seated":
        if getattr(person, "cloth_pos", None) is not None:
            cverts = g.pose_verts(person.cloth_pos, person.cloth_joints, person.cloth_weights, world_mats)
            R["hand_to_thigh_mm"] = mindist_pts(verts[hand_mask], cverts[np.isin(person.cloth_seg, thi)])
        else: R["hand_to_thigh_mm"] = mindist_pts(verts[hand_mask], verts[np.isin(person.seg_id, thi)])
        R["foot_heel_mm"] = region(np.isin(person.seg_id, feet) & (along < 0.10) & (ny < -0.35))["gap_mm"]
        R["foot_ball_mm"] = region(np.isin(person.seg_id, feet) & (along >= 0.10) & (ny < -0.35))["gap_mm"]
        hn = g.name2node["head"]; hf = world_mats[hn][:3, :3] @ person.front_local[hn]
        R["head_pitch_deg"] = float(np.degrees(np.arcsin(np.clip(-hf[1], -1, 1))))
        si = seginfo["spine"]; dvv = unit(si["dpos"]-si["pos"]) if np.linalg.norm(si["dpos"]-si["pos"]) > 1e-6 else si["seg"]["d_dir"]
        R["trunk_pitch_deg"] = float(np.degrees(np.arcsin(np.clip(-float(dvv @ plan["hl"]), -1, 1))))
        hl = plan["hl"]; l0s = support.lenlat_rect(hl, plan["lat"])[0]; faces = []
        for ob in support.obstacles:
            if ob.get("kind") == "box" and float(np.asarray(ob["center"]) @ hl) < l0s+0.05 and float(np.asarray(ob["center"])[1]) > support.deck:
                faces.append(float(np.asarray(ob["center"]) @ hl + np.sum(np.abs(hl)*np.asarray(ob["half"]))))
        bm = (S("chest") | S("spine")) & (rel_front < -0.45*fhv) & (verts[:, 1] > support.deck-0.05) & (verts[:, 1] < support.deck+0.45)
        if faces and bm.any(): R["backrest_gap_mm"] = float((np.min(verts[bm] @ hl)-max(faces))*1000)
    if plan.get("posture") == "supine":
        rel_idx = [k for k, d in enumerate(person.defs) if d[0].startswith(("upperarm", "forearm", "hand", "foot")) or d[0] == "neckhead"]
        P = verts[np.isin(person.seg_id, rel_idx)]; deepest = 0.0
        for ob in support.obstacles:
            if ob.get("kind") == "capsule":
                a, b, r = np.asarray(ob["p0"], float), np.asarray(ob["p1"], float), float(ob["radius"]); ab = b-a
                t = np.clip(((P-a) @ ab)/max(float(ab @ ab), 1e-12), 0, 1); d = np.linalg.norm(P-(a+np.outer(t, ab)), axis=1)
                deepest = max(deepest, float(np.max(r-d)) if len(d) else 0.0)
            else:
                c, h = np.asarray(ob["center"], float), np.asarray(ob["half"], float); loc = np.abs(P-c); inside = np.all(loc <= h, axis=1)
                if inside.any(): deepest = max(deepest, float(np.max(np.min(h-loc[inside], axis=1))))
        R["rail_crossing_mm"] = float(deepest*1000)
        Hv = verts[hand_mask]; closest = 1e18
        for ob in support.obstacles:
            if ob.get("kind") == "capsule":
                a, b, r = np.asarray(ob["p0"], float), np.asarray(ob["p1"], float), float(ob["radius"]); ab = b-a
                t = np.clip(((Hv-a) @ ab)/max(float(ab @ ab), 1e-12), 0, 1); d = np.linalg.norm(Hv-(a+np.outer(t, ab)), axis=1)-r
            else:
                c, h = np.asarray(ob["center"], float), np.asarray(ob["half"], float); d = np.linalg.norm(np.maximum(np.abs(Hv-c)-h, 0), axis=1)
            if len(d): closest = min(closest, float(d.min()))
        R["hand_to_rail_mm"] = float(closest*1000) if closest < 1e17 else None
    return R, verts
def pose_checks(meas, kind, posture, plan):
    acc, fail = [], []
    def add(name, val, lim, ge=False):
        if val is None: return
        (acc if (val >= lim if ge else val <= lim) else fail).append(name)
    sink_lim = 30.0 if kind == "bed" else 10.0
    add("head_gap_le_10mm", meas["head"]["gap_mm"], 10)
    add("head_sink_ok", meas["head"]["sink_mm"], 60.0 if kind == "bed" else 10.0)
    add("shoulder_blades_gap_le_10mm", meas["shoulder_blades"]["gap_mm"], 10)
    add("shoulder_blades_sink_ok", meas["shoulder_blades"]["sink_mm"], sink_lim)
    add("buttocks_gap_le_10mm", meas["buttocks"]["gap_mm"], 10)
    add("buttocks_sink_ok", meas["buttocks"]["sink_mm"], sink_lim)
    if posture == "supine":
        add("rail_crossing_le_2mm", meas.get("rail_crossing_mm"), 2)
        if plan.get("hands_belly"): add("hand_on_belly_le_10mm", meas.get("hand_to_trunk_mm"), 10)
        else:
            hg = meas["hands"]["gap_mm"]; hr = meas.get("hand_to_rail_mm")
            add("hands_on_support_le_10mm", min([v for v in (hg, hr) if v is not None], default=None), 10)
    else:
        add("heel_on_floor_le_10mm", meas.get("foot_heel_mm"), 10)
        add("ball_on_floor_le_10mm", meas.get("foot_ball_mm"), 10)
        add("hand_on_thigh_le_10mm", meas.get("hand_to_thigh_mm"), 10)
        if meas.get("head_pitch_deg") is not None: add("head_pitch_le_10deg", abs(meas["head_pitch_deg"]), 10)
        bg = meas.get("backrest_gap_mm"); tp = meas.get("trunk_pitch_deg")
        if bg is not None or tp is not None:
            (acc if ((bg is not None and bg <= 30) or (tp is not None and abs(tp) <= 12)) else fail).append("back_upright_or_light_on_backrest")
    if meas.get("joint_limit_margin_deg") is not None: add("joint_limits_ok", meas["joint_limit_margin_deg"], -0.5, ge=True)
    return acc, fail
def bone_worlds_from_frames(person, plan, frames):
    return {person.glb.name2node[s["prox"]]: frames[s["name"]] @ s["Cmat"].T for s in plan["segs"]}
def write_obj(dirpath, person, world_mats):
    os.makedirs(dirpath, exist_ok=True); g = person.glb
    for name, (pos, idx, jw, w, nrm) in g.export_meshes():
        if jw is None: continue
        v = g.pose_verts(pos, jw, w, world_mats)
        safe = "".join(c if c.isalnum() or c in "-_" else "_" for c in name)
        with open(os.path.join(dirpath, safe+".obj"), "w") as f:
            for p in v: f.write(f"v {p[0]:.5f} {p[1]:.5f} {p[2]:.5f}\n")
            for t in idx.reshape(-1, 3): f.write(f"f {t[0]+1} {t[1]+1} {t[2]+1}\n")
def run_case(person_path, support_path, kind, posture, out, baseline_out=None, obj_dir=None, baseline_only=False):
    support_glb = GLB(support_path); tris = support_glb.static_tris()
    if len(tris) == 0: raise Refusal("The support has no triangles to settle onto.")
    support = Support(tris, kind)
    person = Person(person_path)
    plan = build_plan(person, support, kind, posture)
    g = person.glb
    _, infosup = g.fk_quats_pos(plan["qsup"], {plan["root_node"]: plan["root_prov"]})
    for seg in plan["segs"]:
        bn = g.name2node[seg["prox"]]; seg["Cmat"] = q_to_mat(infosup[bn][0]).T @ seg["frame"]
    results = {}
    if not baseline_only:
        sim = simulate(plan, support)
        root_sup = MMAP @ sim["data"].qpos[:3]
        bw = bone_worlds_from_frames(person, plan, sim["frames"])
        locals_q, W, _ = posed_from_bone_worlds(person, plan, bw, root_sup)
        meas, _ = measure(person, support, plan, W, bw)
        meas.update(dict(joint_limit_margin_deg=sim["margin"], left_force_share=sim["force_share"],
                         final_speed=sim["final_speed"], settle_seconds_sim=sim["settle_seconds"], steps=sim["steps"]))
        if posture == "seated" and not plan.get("seat_reachable", True):
            meas["feet_note"] = "Legs are too short to reach the floor flat even at the seat edge with thighs angled down."
        results["settled"] = dict(locals=locals_q, W=W, meas=meas, segs=sim["segs"], root=root_sup, checks=pose_checks(meas, kind, posture, plan),
                                  engine=dict(name="MuJoCo", version=mujoco.__version__, timestep=0.002, integrator="discrete"))
    if baseline_out or baseline_only or obj_dir:
        W0 = g.fk_mats(plan["qsup"], {plan["root_node"]: plan["root_prov"]})
        v0 = g.pose_verts(person.pos_rest, person.joints, person.weights, W0)
        surf0 = support.surface_y(v0); fb = np.isnan(surf0) & (v0[:, 1] < support.deck); surf0 = np.where(fb, support.ground, surf0)
        gaps = v0[:, 1]-surf0; shift = -float(np.nanmin(gaps)) if np.isfinite(gaps).any() else 0.0; root_base = plan["root_prov"] + UP*(shift)
        Wb = g.fk_mats(plan["qsup"], {plan["root_node"]: root_base}); model_b, _ = build_model(plan, support); db = mujoco.MjData(model_b); db.qpos[:3] = MMAP @ root_base; mujoco.mj_forward(model_b, db)
        segs_b, frames_b = extract(model_b, db, plan)
        bw_b = bone_worlds_from_frames(person, plan, frames_b)
        locals_b, Wbb, _ = posed_from_bone_worlds(person, plan, bw_b, root_base)
        meas_b, _ = measure(person, support, plan, Wbb, bw_b)
        meas_b.update(dict(joint_limit_margin_deg=None, left_force_share=None, final_speed=None, settle_seconds_sim=0.0, steps=0))
        results["baseline"] = dict(locals=locals_b, W=Wbb, meas=meas_b, segs=segs_b, root=root_base, checks=pose_checks(meas_b, kind, posture, plan),
                                   engine=dict(name="none", version="baseline-lowering", timestep=0.002, integrator="none"))
    def pose_obj(res, rkind):
        bones = {person.glb.nodes[ni].get("name"): res["locals"][ni].tolist() for ni in person.glb.joint_nodes}
        acc, fail = res.get("checks", ([], []))
        ok = "ok" if not fail else "Failed checks: " + ", ".join(fail) + "."
        return dict(schema="openclinxr.settled-pose.v1", mode=rkind, posture=posture, support_kind=kind,
                    support_head_axis=SUPPORTS[kind]["head_name"], person_sha256=sha(person_path), support_sha256=sha(support_path),
                    engine=res["engine"], root_position_support_frame=np.asarray(res["root"]).tolist(), bones=bones,
                    segments=res["segs"], measurements=res["meas"], mass_kg=person.weight, weight_source=person.weight_source,
                    accepted_checks=acc, failed_checks=fail, ok=ok,
                    person_mesh=person.mesh_name)
    if not baseline_only: dump(out, pose_obj(results["settled"], "settled"))
    if baseline_out and "baseline" in results: dump(baseline_out, pose_obj(results["baseline"], "baseline"))
    if obj_dir and "settled" in results: write_obj(os.path.join(obj_dir, "settled"), person, results["settled"]["W"])
    if obj_dir and "baseline" in results: write_obj(os.path.join(obj_dir, "baseline"), person, results["baseline"]["W"])
    return results
def main(argv=None):
    ap = argparse.ArgumentParser(description="Settle a person onto a support with MuJoCo (offline test tool).")
    ap.add_argument("--person", required=True); ap.add_argument("--support", required=True)
    ap.add_argument("--support-kind", required=True, choices=sorted(SUPPORTS.keys()))
    ap.add_argument("--posture", required=True, choices=["supine", "seated"]); ap.add_argument("--out", required=True); ap.add_argument("--baseline-out", default=None); ap.add_argument("--obj-dir", default=None); ap.add_argument("--baseline-only", action="store_true")
    a = ap.parse_args(argv)
    try:
        run_case(a.person, a.support, a.support_kind, a.posture, a.out, a.baseline_out, a.obj_dir, a.baseline_only)
    except Refusal as e:
        print(str(e), file=sys.stderr); return 2
    print("wrote " + a.out)
    return 0
if __name__ == "__main__":
    raise SystemExit(main())
