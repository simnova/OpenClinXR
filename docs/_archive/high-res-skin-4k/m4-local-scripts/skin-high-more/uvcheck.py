import json, struct, io, sys, glob, os
from PIL import Image, ImageChops, ImageStat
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
def small(im, n=256):
    return np.asarray(im.convert('L').resize((n, n), Image.LANCZOS), dtype=np.float32)
def corr(a, b):
    a = a - a.mean(); b = b - b.mean()
    return float((a*b).sum() / (np.sqrt((a*a).sum()*(b*b).sum()) + 1e-9))
stage = {'mpfb-peds-nurse-kevin': None, 'mpfb-family-partner-adult': None}
for stem, src in [('mpfb-peds-nurse-kevin', sys.argv[1]+'/kevin'), ('mpfb-family-partner-adult', sys.argv[1]+'/spouse'), ('mpfb-gown-ed-robert-hayes', '.openclinxr-local/skin-high-staging/robert'), ('mpfb-gown-adult-patient', '.openclinxr-local/skin-high-staging/robert'), ('mpfb-clinical-physician-adult', '.openclinxr-local/skin-high-staging/physician'), ('mpfb-peds-parent-aisha', '.openclinxr-local/skin-high-staging/parent'), ('mpfb-clinical-nurse-adult', '.openclinxr-local/skin-high-staging/robert'), ('mpfb-ob-patient-aisha', '.openclinxr-local/skin-high-staging/parent'), ('mpfb-street-adult-male', '.openclinxr-local/skin-high-staging/robert')]:
    if src is None or not os.path.isdir(src): continue
    g = glb_images(f'apps/ui-xr/public/generated-humanoids/{stem}.glb')
    res = []
    for key, fn in (('albedo','albedo.png'), ('normal','normal.png'), ('mr','roughness.png')):
        if key not in g: continue
        a = small(g[key]); b = small(Image.open(f'{src}/{fn}'))
        res.append(f'{key}:corr={corr(a,b):.3f}')
    print(stem, src, ' '.join(res))
