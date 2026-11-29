import {
  FrontSide, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, type Object3D,
} from "three";

export type OcularConfig = { eye?: string; lash?: string };

function meshWithMaterial(root: Object3D, name: string) {
  const matches: Mesh<Mesh["geometry"], MeshStandardMaterial>[] = [];
  root.traverse((node) => {
    if (node instanceof Mesh && node.material instanceof MeshStandardMaterial && node.material.name === name) {
      matches.push(node);
    }
  });
  if (matches.length !== 1) throw new Error("Expected one W2 primitive with " + name);
  return matches[0]!;
}

/** Copy a selected standard globe material with the interface IOR from its authoring source. */
export function restoreSourceEyeIor(source: MeshStandardMaterial, ior: number): MeshPhysicalMaterial {
  if (!(source instanceof MeshStandardMaterial) || source instanceof MeshPhysicalMaterial) {
    throw new TypeError("Expected a selected plain standard globe material");
  }
  if (!Number.isFinite(ior) || ior < 1 || ior > 2.333) {
    throw new RangeError("Source IOR is outside the Three physical material range");
  }
  const physical = new MeshPhysicalMaterial();
  const defines = physical.defines;
  MeshStandardMaterial.prototype.copy.call(physical, source);
  physical.defines = defines;
  physical.ior = ior;
  return physical;
}

/** Select the exact W2 globe and retain its layer-equivalent intrinsic textures. */
export function installOcularTreatment(root: Object3D, config: OcularConfig) {
  const receipt: {
    eye?: { name: string; ior: number; f0: number };
    lash?: { name: string; side: number; indirectDiffuseScale?: number };
  } = {};
  if (config.eye && config.eye !== "off") {
    if (config.eye !== "source-ior") throw new Error("Unknown W2 eye option " + config.eye);
    const eye = meshWithMaterial(root, "Human.low-poly W2 portable");
    const source = eye.material;
    if (source instanceof MeshPhysicalMaterial || !source.map || !source.normalMap || !source.roughnessMap) {
      throw new Error("Expected the plain W2 globe and all three intrinsic maps");
    }
    const physical = restoreSourceEyeIor(source, 1.33);
    eye.material = physical;
    receipt.eye = { name: source.name, ior: physical.ior, f0: ((physical.ior - 1) / (physical.ior + 1)) ** 2 };
  }
  if (config.lash && config.lash !== "off") {
    if (!["front-face", "indirect-diffuse"].includes(config.lash)) throw new Error("Unknown W2 lash option " + config.lash);
    const lashes = meshWithMaterial(root, "Eyelashes");
    const source = lashes.material;
    if (source.transparent || source.opacity !== 1 || source.alphaTest !== 0 || source.roughness !== .75) {
      throw new Error("Expected opaque native W2 eyelash fibers");
    }
    if (config.lash === "front-face") source.side = FrontSide;
    if (config.lash === "indirect-diffuse") {
      const previous = source.onBeforeCompile.bind(source);
      const cacheKey = source.customProgramCacheKey();
      source.customProgramCacheKey = () => cacheKey + ":lash-indirect-diffuse";
      source.onBeforeCompile = (shader, renderer) => {
        previous(shader, renderer);
        const anchor = "#include <lights_fragment_end>";
        if (shader.fragmentShader.split(anchor).length !== 2) throw new Error("Unexpected light accumulation chunk");
        shader.fragmentShader = shader.fragmentShader.replace(anchor, anchor + "\nreflectedLight.indirectDiffuse *= 2.0;");
      };
    }
    source.needsUpdate = true;
    receipt.lash = { name: source.name, side: source.side,
      ...(config.lash === "indirect-diffuse" ? { indirectDiffuseScale: 2 } : {}) };
  }
  return receipt;
}
