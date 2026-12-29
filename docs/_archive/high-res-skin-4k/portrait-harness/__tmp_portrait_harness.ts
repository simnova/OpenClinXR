
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createSkinShadeGLTFLoader } from '@openclinxr/xr-scene/skin-shade-loader';
import { upgradeHumanoidSkinToHighTier } from '/Volumes/files/src/ocl-skin-high-more/packages/openclinxr/xr-asset-loading/src/skin-high-tier.ts';

(window as any).__runPortraitCapture = async ({ stem, tier }: { stem: string; tier: 'standard' | 'high' }) => {
  document.body.innerHTML = '<canvas id="c" style="width:800px;height:800px;display:block"></canvas>';
  document.body.style.margin = '0';
  document.body.style.background = '#202830';

  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
  renderer.setSize(800, 800, false);
  renderer.setPixelRatio(1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x202830);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

  const key = new THREE.DirectionalLight(0xfff5e8, 2.2);
  key.position.set(1.2, 1.8, 2.2);
  scene.add(key);
  const fill = new THREE.DirectionalLight(0xdce8ff, 0.8);
  fill.position.set(-1.8, 1.2, 1.5);
  scene.add(fill);
  const rim = new THREE.DirectionalLight(0xffffff, 0.5);
  rim.position.set(0.0, 2.0, -2.0);
  scene.add(rim);

  const loader = createSkinShadeGLTFLoader();
  const assetPath = `/generated-humanoids/${stem}.glb`;
  const gltf = await loader.loadAsync(assetPath);
  const root = gltf.scene;
  scene.add(root);

  const upgrade = await upgradeHumanoidSkinToHighTier({
    humanoid: root,
    assetPath,
    actorId: stem,
    tier,
    maxAnisotropy: Math.min(8, renderer.capabilities.getMaxAnisotropy()),
  });

  root.updateMatrixWorld(true);
  let headCenter: THREE.Vector3 | null = null;
  root.traverse((o: any) => {
    if (!headCenter && o.isBone && /^head$/i.test(o.name)) {
      headCenter = new THREE.Vector3();
      o.getWorldPosition(headCenter);
      headCenter.y += 0.06;
    }
  });
  if (!headCenter) {
    const box = new THREE.Box3().setFromObject(root);
    headCenter = new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y - 0.13, (box.min.z + box.max.z) / 2);
  }

  const camera = new THREE.PerspectiveCamera(28, 1, 0.05, 20);
  camera.position.set(headCenter.x, headCenter.y + 0.01, headCenter.z + 0.62);
  camera.lookAt(headCenter);

  renderer.render(scene, camera);
  const frontData = canvas.toDataURL('image/png');

  const memInfo = renderer.info.memory;
  const times: number[] = [];
  let prev = performance.now();
  for (let i = 0; i < 30; i++) {
    renderer.render(scene, camera);
    await new Promise(r => requestAnimationFrame(r));
    const now = performance.now();
    times.push(now - prev);
    prev = now;
  }
  times.sort((a, b) => a - b);

  const angle = Math.PI * 0.19;
  camera.position.set(
    headCenter.x + Math.sin(angle) * 0.64,
    headCenter.y + 0.01,
    headCenter.z + Math.cos(angle) * 0.64,
  );
  camera.lookAt(headCenter);
  renderer.render(scene, camera);
  const threeQData = canvas.toDataURL('image/png');

  const skinInfo: any[] = [];
  root.traverse((o: any) => {
    if (o.isMesh && o.material) {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (/skin/i.test(m.name) && !/hidden/i.test(m.name)) {
          skinInfo.push({
            name: m.name,
            map: m.map?.image ? `${m.map.image.width}x${m.map.image.height}` : null,
            normal: m.normalMap?.image ? `${m.normalMap.image.width}x${m.normalMap.image.height}` : null,
            roughness: m.roughnessMap?.image ? `${m.roughnessMap.image.width}x${m.roughnessMap.image.height}` : null,
            roughnessFactor: m.roughness,
            envMapIntensity: m.envMapIntensity,
          });
        }
      }
    }
  });

  renderer.dispose();
  return {
    upgrade,
    skinInfo,
    texturesInGpu: memInfo.textures,
    rafP50: +times[Math.floor(times.length * 0.5)].toFixed(2),
    rafP95: +times[Math.floor(times.length * 0.95)].toFixed(2),
    frontData,
    threeQData,
  };
};

