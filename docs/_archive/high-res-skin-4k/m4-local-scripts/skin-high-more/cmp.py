import json, struct, io, glob, os
from PIL import Image
import numpy as np
def glb_images(p):
    b = open(p,'rb').read()
    ln = struct.unpack('<I', b[12:16])[0]
    j = json.loads(b[20:20+ln]); binstart = 20+ln+8; out = {}
    for m in j.get('materials', []):
        if 'skin' not in (m.get('name') or '').lower(): continue
        pbr = m.get('pbrMetallicRoughness', {})
        for key, t in (('albedo', pbr.get('baseColorTexture')), ('mr', pbr.get('metallicRoughnessTexture')), ('normal', m.get('normalTexture'))):
            if not t: continue
            img = j['images'][j['textures'][t['index']]['source']]; bv = j['bufferViews'][img['bufferView']]; off = bv.get('byteOffset', 0)
            out[key] = Image.open(io.BytesIO(b[binstart+off:binstart+off+bv['byteLength']])).convert('RGB')
    return out
def f(im):
    a = np.asarray(im.convert('L').resize((256,256), Image.LANCZOS), dtype=np.float32); return a - a.mean()
def corr(a, b):
    a=f(a); b=f(b); return float((a*b).sum() / (np.sqrt((a*a).sum()*(b*b).sum()) + 1e-9))
S='/Volumes/files/src/OpenClinXR/.claude/worktrees/minimax-skin-station/.openclinxr-local/minimax-skin-store/minimax-skin-cases'
sp = Image.open('apps/ui-xr/public/generated-humanoids/skin-high/mpfb-family-partner-adult/normal.png')
robert_dirs = sorted(glob.glob(S+'/reference_cast/robert_reference/**/normal.png', recursive=True))
spouse_dirs = sorted(glob.glob(S+'/ed_chest_pain/ed_chest_pain_spouse_adult/**/normal.png', recursive=True))
best=[]
for d in robert_dirs + spouse_dirs:
    try: im = Image.open(d)
    except Exception: continue
    if im.size != (4096,4096): continue
    best.append((corr(sp, im), d.replace(S+'/','')))
best.sort(reverse=True)
print('spouse pack normal vs candidates top6'); [print(f'{a:.3f} {d}') for a,d in best[:6]]
g = glb_images('apps/ui-xr/public/generated-humanoids/mpfb-gown-ed-robert-hayes.glb')
rb = []
for d in robert_dirs:
    try: im = Image.open(d)
    except Exception: continue
    alb = os.path.join(os.path.dirname(d),'albedo.png')
    rb.append((corr(g['normal'], im), corr(g['albedo'], Image.open(alb)) if os.path.exists(alb) else None, d.replace(S+'/',''), im.size))
rb.sort(reverse=True)
print('shipped robert normal vs robert candidates top8'); [print(f'n={a:.3f} alb={b} {s} {d}') for a,b,d,s in rb[:8]]
gs = glb_images('apps/ui-xr/public/generated-humanoids/mpfb-family-partner-adult.glb')
print('shipped spouse normal vs spouse pack normal', round(corr(gs['normal'], sp),3))
