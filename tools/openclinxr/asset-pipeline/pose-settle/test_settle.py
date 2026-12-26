# pytest tests for pose-settle. Run with the pose-settle venv python (mujoco/numpy; pytest installed
# into that venv because the brief requires pytest tests and the venv shipped without it).
import json, os, struct, sys
import numpy as np
import pytest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import settle as S

def box_tris(c=(0, 0.45, 0), h=(0.9, 0.05, 0.45)):
    x0, x1, y0, y1, z0, z1 = c[0]-h[0], c[0]+h[0], c[1]-h[1], c[1]+h[1], c[2]-h[2], c[2]+h[2]
    v = [(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0), (x0, y0, z1), (x1, y0, z1), (x1, y1, z1), (x0, y1, z1)]
    f = [(0, 1, 2, 3), (5, 4, 7, 6), (4, 0, 3, 7), (1, 5, 6, 2), (3, 2, 6, 7), (4, 5, 1, 0)]
    return np.array([[v[a], v[b], v[c]] for a, b, c, d in f for b, c in ((b, c), (c, d))], float)

def grid_tris(hfn):
    xs = np.arange(-0.8, 0.91, 0.05); zs = np.arange(-0.4, 0.41, 0.05); out = []
    H = [[hfn(x, z) for x in xs] for z in zs]
    for i in range(len(zs)-1):
        for j in range(len(xs)-1):
            a = (xs[j], H[i][j], zs[i]); b = (xs[j+1], H[i][j+1], zs[i]); c = (xs[j+1], H[i+1][j+1], zs[i+1]); d = (xs[j], H[i+1][j], zs[i+1])
            out += [(a, b, c), (a, c, d)]
    return np.array(out, float)

F = np.array([[0., 0, -1], [0, 1, 0], [1, 0, 0]])  # hinge frame: flex=lat(z), abd=up(y), twist=-x
def seg(name, parent, origin, geoms, limits, stiff, jkind="hinge", frame=None):
    return dict(name=name, parent=parent, origin=np.array(origin, float), frame=F if frame is None else frame,
                jkind=jkind, limits=limits, stiff=stiff, damp=[max(0.5, 1.2*s) for s in stiff], geoms=geoms, side=0, mass=1.0)
def cap2(origin, rel, r, mass):
    pb = np.array(origin, float)+np.array(rel, float)
    return dict(kind="capsule", p0l=[0.0, 0.0, 0.0], p1l=(F.T @ np.array(rel, float)).tolist(), r=r, mass=mass)
def body_plan(shin_limits=([-20., 20.],)):
    segs = [
        seg("pelvis", None, (0, 0.63, 0), [dict(kind="box", centerl=[0., 0, 0], half=[0.16, 0.09, 0.13], mass=12.0)], [], [], "free", np.eye(3)),
        seg("spine", "pelvis", (0.16, 0.63, 0), [cap2((0.16, 0.63, 0), (0.30, 0, 0), 0.07, 8.0)], [[-50., 50.]], [80.]),
        seg("neckhead", "spine", (0.46, 0.63, 0), [cap2((0.46, 0.63, 0), (0.22, 0, 0), 0.075, 4.0)], [[-50., 50.]], [6.]),
        seg("thighL", "pelvis", (-0.02, 0.63, 0.10), [cap2((-0.02, 0.63, 0.10), (-0.38, 0, 0), 0.08, 8.0)], [[-50., 50.]], [30.]),
        seg("shinL", "thighL", (-0.40, 0.63, 0.10), [cap2((-0.40, 0.63, 0.10), (-0.34, 0, 0), 0.06, 4.0)], [list(shin_limits[0])], [20.]),
    ]
    return dict(segs=segs, byname={s["name"]: s for s in segs}, root_pos=np.array([0., 0.63, 0]), lat=np.array([0., 0, 1]), left_axis=np.array([0., 0, 1]), posture="supine")

def bottoms(sim):
    out = {}
    for s in sim["segs"]:
        if s["kind"] == "capsule": out[s["name"]] = min(s["p0"][1], s["p1"][1])-s["radius"]
        elif s["kind"] == "box":
            cen = np.array(s["center"]); ax = np.array(s["axes"]); sz = np.array(s["size"])/2
            out[s["name"]] = min((cen + ax[0]*sx*sz[0] + ax[1]*sy*sz[1] + ax[2]*sz2*sz[2])[1]
                                 for sx in (-1, 1) for sy in (-1, 1) for sz2 in (-1, 1))
    return out

def test_flat_box_settles_with_gap_under_1cm():
    sim = S.simulate(body_plan(), S.Support(box_tris(), "bed"))
    assert bottoms(sim)["pelvis"] > 0.5-0.01  # pelvis box rests on the 0.50 top (gap < 1 cm, sink < 3 cm)
    assert bottoms(sim)["pelvis"] < 0.5+0.03

def raised(plan, dy):
    segs = [dict(s, origin=s["origin"]+np.array([0., dy, 0])) for s in plan["segs"]]
    return dict(plan, segs=segs, byname={s["name"]: s for s in segs}, root_pos=plan["root_pos"]+np.array([0., dy, 0]))

def test_pillow_bump_lifts_head_only():
    flat = S.Support(grid_tris(lambda x, z: 0.5), "bed")
    bump = S.Support(grid_tris(lambda x, z: 0.5+0.09*np.exp(-(((x-0.62)**2+z**2)/0.03))), "bed")
    sf = bottoms(S.simulate(body_plan(), flat)); sb = bottoms(S.simulate(raised(body_plan(), 0.05), bump))
    lift = sb["neckhead"]-sf["neckhead"]
    assert lift > 0.025  # bump lifts the head capsule
    assert abs(sb["pelvis"]-sf["pelvis"]) < 0.008 and abs(sb["spine"]-sf["spine"]) < lift*0.6  # flat-region pelvis stays put
    assert sf["neckhead"] < 0.515 and sb["neckhead"] > 0.54  # flat plane: head rests at the plane, so the bump-lift assertion would fail there

def test_narrow_support_is_refused():
    with pytest.raises(S.Refusal, match="too narrow"):
        S.check_width(0.24, 0.34)
    S.check_width(0.60, 0.34)

def test_two_runs_same_bytes():
    a = S.simulate(body_plan(), S.Support(box_tris(), "bed"))
    b = S.simulate(body_plan(), S.Support(box_tris(), "bed"))
    da = json.dumps(S.clean(a["segs"]), sort_keys=True).encode()
    assert da == json.dumps(S.clean(b["segs"]), sort_keys=True).encode() and a["steps"] == b["steps"]

def test_limits_hold():
    sim = S.simulate(body_plan(), S.Support(box_tris(), "bed"))
    assert sim["margin"] > -0.5
    jid = S.mujoco.mj_name2id(sim["model"], S.mujoco.mjtObj.mjOBJ_JOINT, "j_shinL")
    q = float(np.degrees(sim["data"].qpos[sim["model"].jnt_qposadr[jid]]))
    assert -20.5 <= q <= 20.5

def test_glb_parser_tiny(tmp_path):
    pos = struct.pack("<9f", 0, 0, 0, 1, 0, 0, 0, 1, 0); idx = struct.pack("<3H", 0, 1, 2)
    js = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
          "nodes": [{"name": "tri", "mesh": 0}],
          "meshes": [{"primitives": [{"attributes": {"POSITION": 0}, "indices": 1}]}],
          "buffers": [{"byteLength": len(pos)+len(idx)}],
          "bufferViews": [{"buffer": 0, "byteOffset": 0, "byteLength": len(pos)}, {"buffer": 0, "byteOffset": len(pos), "byteLength": len(idx)}],
          "accessors": [{"bufferView": 0, "componentType": 5126, "count": 3, "type": "VEC3"},
                          {"bufferView": 1, "componentType": 5123, "count": 3, "type": "SCALAR"}]}
    jsb = json.dumps(js).encode(); jsb += b" " * ((4-len(jsb) % 4) % 4)
    binb = pos+idx; binb += b"\0" * ((4-len(binb) % 4) % 4)
    data = b"glTF" + struct.pack("<II", 2, 0) + struct.pack("<I", len(jsb)) + b"JSON" + jsb + struct.pack("<I", len(binb)) + b"BIN\0" + binb
    p = tmp_path/"tiny.glb"; p.write_bytes(data)
    tris = S.GLB(str(p)).static_tris()
    assert tris.shape == (1, 3, 3) and np.allclose(tris[0, 1], [1, 0, 0])
