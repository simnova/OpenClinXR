import json, struct, io, sys
from PIL import Image, ImageDraw
import numpy as np
def glb_images(p):
    b = open(p,'rb').read()
    ln = struct.unpack('<I', b[12:16])[0]
    j = json.loads(b[20:20+ln])
    binstart = 20+ln+8
    out = {}
    for m in j.get('materials', []):
        if 'skin' not in (m.get('name') or '').lower(): continue
        pbr = m.get('pbrMetallicRoughness', {})
        for key, t in (('albedo', pbr.get('baseColorTexture')), ('mr', pbr.get('metallicRoughnessTexture')), ('normal', m.get('normalTexture'))):
            if not t: continue
            img = j['images'][j['textures'][t['index']]['source']]
            bv = j['bufferViews'][img['bufferView']]
            off = bv.get('byteOffset', 0)
            out[key] = Image.open(io.BytesIO(b[binstart+off:binstart+off+bv['byteLength']])).convert('RGB')
    return out
def corr(a, b):
    f = lambda im: np.asarray(im.convert('L').resize((256,256), Image.LANCZOS), dtype=np.float32)
    a = f(a); b = f(b); a -= a.mean(); b -= b.mean()
    return float((a*b).sum() / (np.sqrt((a*a).sum()*(b*b).sum()) + 1e-9))
pairs = [
 ('kevin shipped 4K pack', 'mpfb-peds-nurse-kevin', 'apps/ui-xr/public/generated-humanoids/skin-high/mpfb-peds-nurse-kevin'),
 ('spouse shipped 4K pack', 'mpfb-family-partner-adult', 'apps/ui-xr/public/generated-humanoids/skin-high/mpfb-family-partner-adult'),
 ('robert a39', 'mpfb-gown-ed-robert-hayes', '.openclinxr-local/skin-high-staging/robert'),
 ('physician r5', 'mpfb-clinical-physician-adult', '.openclinxr-local/skin-high-staging/physician'),
 ('parent t25', 'mpfb-peds-parent-aisha', '.openclinxr-local/skin-high-staging/parent'),
 ('street vs robert a39', 'mpfb-street-adult-male', '.openclinxr-local/skin-high-staging/robert'),
 ('nurse vs robert a39', 'mpfb-clinical-nurse-adult', '.openclinxr-local/skin-high-staging/robert'),
 ('ob aisha vs parent t25', 'mpfb-ob-patient-aisha', '.openclinxr-local/skin-high-staging/parent'),
]
T = 384
sheet = Image.new('RGB', (T*4, (T+20)*len(pairs)), 'white')
d = ImageDraw.Draw(sheet)
for i, (label, stem, src) in enumerate(pairs):
    g = glb_images(f'apps/ui-xr/public/generated-humanoids/{stem}.glb')
    y = i*(T+20)
    cols = [g.get('albedo'), Image.open(f'{src}/albedo.webp' if 'pack' in label else f'{src}/albedo.png').convert('RGB'), g.get('normal'), Image.open(f'{src}/normal.png').convert('RGB')]
    for k, im in enumerate(cols):
        if im is not None: sheet.paste(im.resize((T, T)), (k*T, y+20))
    txt = f'{label} | albedo corr {corr(cols[0], cols[1]):.3f} | normal corr {corr(cols[2], cols[3]):.3f}   [shipped albedo | candidate albedo | shipped normal | candidate normal]'
    d.text((4, y+4), txt, fill='black')
    print(txt)
sheet.save('.openclinxr-local/uvsheet.png')
