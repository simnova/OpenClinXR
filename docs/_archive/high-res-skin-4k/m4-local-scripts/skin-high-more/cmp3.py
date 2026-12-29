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
def arr(im, n=512): return np.asarray(im.convert('RGB').resize((n,n), Image.LANCZOS), dtype=np.float32)
def corr(a, b):
    a=a-a.mean(); b=b-b.mean(); return float((a*b).sum() / (np.sqrt((a*a).sum()*(b*b).sum()) + 1e-9))
S='/Volumes/files/src/OpenClinXR/.claude/worktrees/minimax-skin-station/.openclinxr-local/minimax-skin-store/minimax-skin-cases'
cands = {
 'robert-a39': S+'/reference_cast/robert_reference/run2/redit/chainbuild-a39/23-uv_pad/albedo.png',
 'physician-r5': S+'/ward_delirium_med_rec_v1/senior_resident_ward_v1/run1/chainbuild-r5/19-uv_pad/albedo.png',
 'parent-t25': S+'/peds_asthma_parent_anxiety_v1/parent_tara_johnson_v1/run6/redit/chainbuild-t25/24-uv_pad/albedo.png',
 'kevin-recipe6': S+'/peds_asthma_parent_anxiety_v1/nurse_kevin_lee_v1/run1/chainbuild-recipe6/19-uv_pad/albedo.png',
 'spouse-r4': S+'/ed_chest_pain/ed_chest_pain_spouse_adult/run3/chainbuild-r4/19-uv_pad/albedo.png',
}
C = {k: arr(Image.open(p)) for k,p in cands.items()}
for s in ['mpfb-peds-nurse-kevin','mpfb-family-partner-adult','mpfb-gown-ed-robert-hayes','mpfb-clinical-physician-adult','mpfb-peds-parent-aisha','mpfb-clinical-nurse-adult','mpfb-ob-patient-aisha','mpfb-street-adult-male']:
    g = arr(glb_images(f'apps/ui-xr/public/generated-humanoids/{s}.glb')['albedo'])
    lum = g.mean(axis=2)
    mask = lum > 40
    row = []
    for k,c in C.items():
        full = corr(g.mean(axis=2), c.mean(axis=2))
        mm = corr(g.mean(axis=2)[mask], c.mean(axis=2)[mask])
        mad = float(np.abs(g[mask]-c[mask]).mean())
        row.append(f"{k}: full={full:.2f} masked={mm:.2f} mad={mad:.1f}")
    print(s, 'mean', g[mask].mean(axis=0).round(0), 'darkfrac', round(float((~mask).mean()),3))
    for r in row: print('   ', r)
