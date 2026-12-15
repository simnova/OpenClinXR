import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { Button, Space, Spin, Typography } from "antd";

type RecipeGlbCanvasProps = {
  /** File-route URL serving the .glb bytes (GET /api/recipe/file?path=...). */
  src: string;
};

type LoadState =
  | { status: "loading" }
  | { status: "ready"; triangles: number; bytes: number; clipCount: number }
  | { status: "error"; httpStatus: number; message: string };

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Dispose a loaded object subtree: geometries, materials and their textures. */
function disposeObject(root: THREE.Object3D): void {
  root.traverse((child: THREE.Object3D) => {
    const mesh = child as THREE.Mesh;
    const geometry = mesh.geometry as THREE.BufferGeometry | undefined;
    if (geometry !== undefined) {
      geometry.dispose();
    }
    const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
    if (material === undefined) {
      return;
    }
    const materials = Array.isArray(material) ? material : [material];
    for (const entry of materials) {
      for (const value of Object.values(entry)) {
        const texture = value as THREE.Texture | null | undefined;
        if (texture !== null && texture !== undefined && (texture as THREE.Texture).isTexture === true) {
          (texture as THREE.Texture).dispose();
        }
      }
      entry.dispose();
    }
  });
}

/**
 * Lazy-loaded 3D viewer for GLB model outputs. Kept in its own module so the
 * three.js runtime never enters the admin entry chunk or the recipe page chunk
 * until the artifact viewer opens the 3D tab.
 */
function RecipeGlbCanvas({ src }: RecipeGlbCanvasProps): React.ReactElement {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const playingRef = useRef(true);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [playing, setPlaying] = useState(true);
  const [attempt, setAttempt] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt rebuilds the scene on Retry
  useEffect(() => {
    const mount = mountRef.current;
    if (mount === null) {
      return;
    }
    let disposed = false;
    let frameId = 0;
    let renderer: THREE.WebGLRenderer | null = null;
    let controls: OrbitControls | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let scene: THREE.Scene | null = null;
    let camera: THREE.PerspectiveCamera | null = null;

    const width = mount.clientWidth > 0 ? mount.clientWidth : 640;
    const height = mount.clientHeight > 0 ? mount.clientHeight : 480;
    renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio ?? 1, 2));
    renderer.setSize(width, height);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    mount.appendChild(renderer.domElement);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf2f3f5);

    camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 100);
    camera.position.set(2.4, 1.6, 2.4);

    // Neutral studio lighting: soft hemisphere base, warm key with shadows,
    // cool fill from the opposite side.
    const hemisphere = new THREE.HemisphereLight(0xffffff, 0x8a8f98, 0.9);
    scene.add(hemisphere);
    const key = new THREE.DirectionalLight(0xfff4e6, 1.6);
    key.position.set(3, 6, 4);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xdfe8ff, 0.5);
    fill.position.set(-4, 2, -3);
    scene.add(fill);

    // Ground: soft shadow catcher plus a reference grid.
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(6, 48),
      new THREE.ShadowMaterial({ opacity: 0.18 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
    const grid = new THREE.GridHelper(10, 20, 0x9aa0aa, 0xc9ccd2);
    scene.add(grid);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;

    const clock = new THREE.Clock();
    const tick = (): void => {
      frameId = requestAnimationFrame(tick);
      const delta = Math.min(clock.getDelta(), 0.1);
      if (playingRef.current && mixer !== null) {
        mixer.update(delta);
      }
      controls?.update();
      if (renderer !== null && scene !== null && camera !== null) {
        renderer.render(scene, camera);
      }
    };
    tick();

    const resizeObserver = new ResizeObserver(() => {
      if (renderer === null || camera === null || mount.clientWidth === 0 || mount.clientHeight === 0) {
        return;
      }
      camera.aspect = mount.clientWidth / mount.clientHeight;
      camera.updateProjectionMatrix();
      renderer.setSize(mount.clientWidth, mount.clientHeight);
    });
    resizeObserver.observe(mount);

    const fail = (httpStatus: number, message: string): void => {
      if (!disposed) {
        setState({ status: "error", httpStatus, message });
      }
    };

    const load = async (): Promise<void> => {
      let response: Response;
      try {
        response = await fetch(src);
      } catch (err: unknown) {
        fail(0, err instanceof Error ? err.message : String(err));
        return;
      }
      if (!response.ok) {
        let detail = "";
        try {
          detail = await response.text();
        } catch {
          detail = "";
        }
        fail(response.status, detail === "" ? `${response.status} ${response.statusText}` : detail.slice(0, 500));
        return;
      }
      let buffer: ArrayBuffer;
      try {
        buffer = await response.arrayBuffer();
      } catch (err: unknown) {
        fail(response.status, err instanceof Error ? err.message : String(err));
        return;
      }
      if (disposed || scene === null || camera === null || controls === null) {
        return;
      }
      const loader = new GLTFLoader();
      let gltf: Awaited<ReturnType<GLTFLoader["parseAsync"]>>;
      try {
        gltf = await loader.parseAsync(buffer, "");
      } catch (err: unknown) {
        fail(response.status, err instanceof Error ? `GLB parse failed: ${err.message}` : String(err));
        return;
      }
      if (disposed || scene === null || camera === null || controls === null) {
        disposeObject(gltf.scene);
        return;
      }
      const model = gltf.scene;
      model.traverse((child: THREE.Object3D) => {
        const mesh = child as THREE.Mesh;
        if ((mesh as THREE.Mesh).isMesh === true) {
          mesh.castShadow = true;
          mesh.receiveShadow = false;
        }
      });
      scene.add(model);

      // Auto-frame the bounding box and rest the grid under the model.
      const box = new THREE.Box3().setFromObject(model);
      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const maxDim = Math.max(size.x, size.y, size.z, 0.001);
      grid.position.y = box.min.y - 0.001;
      ground.position.y = box.min.y - 0.002;
      controls.target.copy(center);
      const direction = new THREE.Vector3(1, 0.6, 1).normalize();
      camera.position.copy(center).addScaledVector(direction, maxDim * 2.2);
      camera.near = maxDim / 100;
      camera.far = maxDim * 20;
      camera.updateProjectionMatrix();
      controls.update();

      let triangles = 0;
      model.traverse((child: THREE.Object3D) => {
        const mesh = child as THREE.Mesh;
        const geometry = (mesh as THREE.Mesh).isMesh === true ? (mesh.geometry as THREE.BufferGeometry) : undefined;
        if (geometry === undefined) {
          return;
        }
        const positionCount = geometry.getAttribute("position")?.count ?? 0;
        const indexCount = geometry.getIndex()?.count ?? 0;
        triangles += Math.round((indexCount > 0 ? indexCount : positionCount) / 3);
      });

      const clipCount = gltf.animations.length;
      const firstClip = gltf.animations[0];
      if (firstClip !== undefined) {
        mixer = new THREE.AnimationMixer(model);
        mixer.clipAction(firstClip).play();
      }
      setState({ status: "ready", triangles, bytes: buffer.byteLength, clipCount });
    };

    void load();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      resizeObserver.disconnect();
      controls?.dispose();
      if (mixer !== null) {
        mixer.stopAllAction();
      }
      if (scene !== null) {
        disposeObject(scene);
      }
      renderer?.dispose();
      renderer?.domElement.remove();
    };
  }, [src, attempt]);

  const togglePlaying = (): void => {
    playingRef.current = !playingRef.current;
    setPlaying(playingRef.current);
  };

  return (
    <div>
      <div
        ref={mountRef}
        data-testid="glb-canvas-mount"
        style={{ width: "100%", height: 480, position: "relative", background: "#f2f3f5", borderRadius: 8, overflow: "hidden" }}
      >
        {state.status === "loading" && (
          <div style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Spin aria-label="loading 3D model" />
          </div>
        )}
        {state.status === "error" && (
          <div
            role="alert"
            style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column", gap: 8, alignItems: "center", justifyContent: "center", padding: 24, textAlign: "center" }}
          >
            <Typography.Text strong>3D model failed to load (HTTP {state.httpStatus})</Typography.Text>
            <Typography.Text type="secondary">{state.message}</Typography.Text>
            <Button
              size="small"
              onClick={() => {
                setState({ status: "loading" });
                setAttempt((count) => count + 1);
              }}
            >
              Retry
            </Button>
          </div>
        )}
      </div>
      <div style={{ marginTop: 8 }}>
        <Space wrap>
          {state.status === "ready" ? (
            <Typography.Text type="secondary" data-testid="glb-canvas-stats">
              {state.triangles.toLocaleString()} triangles · {formatBytes(state.bytes)}
              {state.clipCount > 0 ? ` · ${state.clipCount} animation${state.clipCount === 1 ? "" : "s"}` : " · no animations"}
            </Typography.Text>
          ) : (
            <Typography.Text type="secondary">Drag to orbit · scroll to zoom · right-drag to pan</Typography.Text>
          )}
          {state.status === "ready" && state.clipCount > 0 && (
            <Button size="small" aria-label={playing ? "Pause animation" : "Play animation"} onClick={togglePlaying}>
              {playing ? "Pause" : "Play"}
            </Button>
          )}
        </Space>
      </div>
    </div>
  );
}

export default RecipeGlbCanvas;
