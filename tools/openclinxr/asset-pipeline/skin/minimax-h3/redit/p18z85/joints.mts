// 18z85: list mesh nodes, skins and joint names of a GLB (pick the face-lock joints).
import { NodeIO } from "@gltf-transform/core";
import { ALL_EXTENSIONS } from "@gltf-transform/extensions";

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc = await io.read(process.argv[2]!);
for (const n of doc.getRoot().listNodes()) {
  const m = n.getMesh();
  const s = n.getSkin();
  if (m)
    console.log(
      "node", n.getName(), "mesh", m.getName(), "skin", s ? s.listJoints().length : 0,
      JSON.stringify(m.listPrimitives().map((p) => [p.getAttribute("POSITION")!.getCount(), (p.getIndices()?.getCount() ?? 0) / 3])),
    );
}
for (const s of doc.getRoot().listSkins())
  console.log(s.listJoints().map((j, i) => `${i}:${j.getName()}`).join(" "));
