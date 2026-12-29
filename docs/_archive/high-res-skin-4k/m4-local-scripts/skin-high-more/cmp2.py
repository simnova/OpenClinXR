import json, struct, io, os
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
def feat(im, n=512):
    a = np.asarray(im.convert('RGB').resize((n,n), Image.LANCZOS), dtype=np.float32)/255*2-1
    # tilt magnitude
    return np.sqrt(a[...,0]**2 + a[...,1]**2)
def corr(a, b):
    a=a-a.mean(); b=b-b.mean(); return float((a*b).sum() / (np.sqrt((a*a).sum()*(b*b).sum()) + 1e-9))
S='/Volumes/files/src/OpenClinXR/.claude/worktrees/minimax-skin-station/.openclinxr-local/minimax-skin-store/minimax-skin-cases'
cands = {
 'robert-a39': S+'/reference_cast/robert_reference/run2/redit/chainbuild-a39/23-uv_pad/normal.png',
 'physician-r5': S+'/ward_delirium_med_rec_v1/senior_resident_ward_v1/run1/chainbuild-r5/19-uv_pad/normal.png',
 'parent-t25': S+'/peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/run6/redit/chainbuild-t25/24-uv_pad/normal.png',
 'kevin-recipe6': S+'/peds_asthma_parent_anxiety_v1/nurse_kevin_lee_v1/run1/chainbuild-recipe6/19-uv_pad/normal.png',
 'spouse-r4': S+'/ed_chest_pain/ed_chest_pain_spouse_adult/run3/chainbuild-r4/19-uv_pad/normal.png',
}
stems = ['mpfb-peds-nurse-kevin','mpfb-family-partner-adult','mpfb-gown-ed-robert-hayes','mpfb-gown-adult-patient','mpfb-clinical-physician-adult','mpfb-peds-parent-aisha','mpfb-clinical-nurse-adult','mpfb-ob-patient-aisha','mpfb-street-adult-male','mpfb-peds-patient-child']
G = {}
for s in stems:
    g = glb_images(f'apps/ui-xr/public/generated-humanoids/{s}.glb')
    if 'normal' in g:
        n = np.asarray(g['normal'].resize((512,512)), dtype=np.float32)
        G[s] = g
        print(s, 'shipped normal mean RGB', n.mean(axis=(0,1)).round(1), 'std', n.std(axis=(0,1)).round(1))
    else:
        print(s, 'no normal')
print()
for s,g in G.items():
    row = []
    for c,p in cands.items():
        im = Image.open(p)
        row.append(f"{c}={corr(feat(g['normal']), feat(im)):.2f}")
        # flipped V check
        row.append(f"flipV={corr(feat(g['normal']), feat(im.transpose(Image.FLIP_TOP_BOTTOM))):.2f}")
    print(s, ' | '.join(row))
