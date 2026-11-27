// Item 18z91: gltf-transform simplifyPrimitive (ratio 0.4, error 0.001, lockBorder false) on one primitive.
// node simp.mjs <in.bin> <out.bin>; in = u32 nv, u32 ni, f32 pos[nv*3], u32 idx[ni];
// out = u32 nv', u32 ni', u32 src[nv'] (source vertex per output row, first-use order), u32 idx[ni'].
import { MeshoptSimplifier } from "meshoptimizer";
import { readFileSync, writeFileSync } from "node:fs";

await MeshoptSimplifier.ready;
const buf = readFileSync(process.argv[2]);
const [nv, ni] = new Uint32Array(buf.buffer, buf.byteOffset, 2);
const pos = new Float32Array(buf.buffer.slice(buf.byteOffset + 8, buf.byteOffset + 8 + nv * 12));
const idx = new Uint32Array(buf.buffer.slice(buf.byteOffset + 8 + nv * 12, buf.byteOffset + 8 + nv * 12 + ni * 4));
if (ni < nv / 2) throw new Error("pre-compact branch not replicated");
const target = Math.floor((0.4 * ni) / 3) * 3;
const [dst] = MeshoptSimplifier.simplify(idx, pos, 3, target, 0.001, []);
const remap = new Int32Array(nv).fill(-1);
const src = [];
const out = new Uint32Array(dst.length);
for (let i = 0; i < dst.length; i++) {
  if (remap[dst[i]] < 0) {
    remap[dst[i]] = src.length;
    src.push(dst[i]);
  }
  out[i] = remap[dst[i]];
}
const res = new Uint32Array(2 + src.length + out.length);
res[0] = src.length;
res[1] = out.length;
res.set(src, 2);
res.set(out, 2 + src.length);
writeFileSync(process.argv[3], Buffer.from(res.buffer));
