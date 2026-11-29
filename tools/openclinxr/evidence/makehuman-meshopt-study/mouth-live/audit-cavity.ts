import { BackSide, Box3, DoubleSide, Raycaster, SkinnedMesh, Triangle, Vector2, Vector3, type Camera, type Object3D } from "three";

export function auditTaraCavity(root: Object3D, camera: Camera) {
  const targets: SkinnedMesh[] = [];
  root.traverse((node) => {
    if (node instanceof SkinnedMesh && !Array.isArray(node.material)
      && /^mpfb_skin_peds_anxious_parent$|^mat_openclinxr_fitted_(teeth|tongue)_/.test(node.material.name)) {
      targets.push(node);
    }
  });
  if (targets.length !== 3) throw new Error("Missing exact skin and oral meshes");
  const tongue = targets.find((mesh) => /tongue/i.test(mesh.name));
  if (!tongue) throw new Error("Expected Tara's fitted tongue");
  const tongueBounds = new Box3();
  const vertex = new Vector3();
  const tongueVertexCount = tongue.geometry.getAttribute("position").count;
  for (let i = 0; i < tongueVertexCount; i++) {
    tongueBounds.expandByPoint(tongue.getVertexPosition(i, vertex).applyMatrix4(tongue.matrixWorld));
  }
  const triangleSpecs = targets.flatMap((mesh) => {
    const indices = mesh.geometry.index;
    const positions = mesh.geometry.getAttribute("position");
    if (!indices || Array.isArray(mesh.material)) throw new Error("Expected one indexed material");
    const side = mesh.material.side;
    const triangles = [];
    const posed = new Map<number, Vector3>();
    function at(id: number) {
      let point = posed.get(id);
      if (!point) {
        point = mesh.getVertexPosition(id, new Vector3()).applyMatrix4(mesh.matrixWorld);
        posed.set(id, point);
      }
      return point;
    }
    for (let i = 0; i < indices.count; i += 3) {
      const ids = [indices.getX(i), indices.getX(i + 1), indices.getX(i + 2)];
      if (!ids.some((id) => Math.abs(positions.getX(id)) < 0.105
        && positions.getY(id) > 1.390 && positions.getY(id) < 1.555)) continue;
      const a = at(ids[0]!), b = at(ids[1]!), c = at(ids[2]!);
      const normal = Triangle.getNormal(a, b, c, new Vector3()).toArray();
      const shape = side === BackSide ? new Triangle(c, b, a) : new Triangle(a, b, c);
      triangles.push({ mesh: mesh.name, face: i / 3, ids, shape, normal, cull: side !== DoubleSide,
        bind: ids.map((id) => new Vector3().fromBufferAttribute(positions, id).toArray()) });
    }
    return triangles;
  });
  const raycaster = new Raycaster();
  const ndc = new Vector2();
  const trial = new Vector3();
  const point = new Vector3();
  const rows = [];
  const windows = [
    { x0: 195, x1: 315, y0: 320, y1: 380, step: 2 },
    { x0: 228, x1: 270, y0: 389, y1: 430, step: 1 },
  ];
  for (const { x0, x1, y0, y1, step } of windows) {
    for (let y = y0; y <= y1; y += step) {
      for (let x = x0; x <= x1; x += step) {
        raycaster.setFromCamera(ndc.set(2 * (x + 0.5) / 480 - 1, 1 - 2 * (y + 0.5) / 520), camera);
        let nearest: (typeof triangleSpecs)[number] | undefined;
        let distance = Infinity;
        for (const spec of triangleSpecs) {
          const { a, b, c } = spec.shape;
          if (!raycaster.ray.intersectTriangle(a, b, c, spec.cull, trial)) continue;
          const candidate = trial.distanceToSquared(raycaster.ray.origin);
          if (candidate >= distance) continue;
          nearest = spec;
          distance = candidate;
          point.copy(trial);
        }
        if (nearest) {
          const { mesh, face, ids, normal, bind } = nearest;
          rows.push({ x, y, mesh, face, ids, normal, point: point.toArray(), bind });
        }
      }
    }
  }
  return { rows, tongue: { vertices: tongueVertexCount, min: tongueBounds.min.toArray(), max: tongueBounds.max.toArray() } };
}
