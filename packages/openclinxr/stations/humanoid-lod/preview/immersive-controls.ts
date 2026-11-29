import {
  CanvasTexture, Color, type Group, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, Raycaster, type Scene, SRGBColorSpace, Vector3,
} from "three";
import { snapTurnAtEye } from "./walking.js";

const snapAngle = Math.PI / 6;
type ExitMethod = "ray" | "b-button";

export function createImmersiveControls(scene: Scene, rig: Group, onError: (error: unknown) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = 512;
  canvas.height = 208;
  const context = canvas.getContext("2d")!;
  context.lineWidth = 8;
  context.fillStyle = "#17282d";
  context.strokeStyle = "#87d1c2";
  context.beginPath();
  context.roundRect(10, 10, 492, 188, 34);
  context.fill();
  context.stroke();
  context.textAlign = "center";
  context.fillStyle = "#f2faf8";
  context.font = "700 65px system-ui";
  context.fillText("Exit VR", 256, 92);
  context.fillStyle = "#b9d7d4";
  context.font = "37px system-ui";
  context.fillText("Right trigger or B", 256, 153);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  const material = new MeshBasicMaterial({ map: texture, color: new Color(0xd1e3e0),
    transparent: true, depthTest: false, depthWrite: false, toneMapped: false });
  const panel = new Mesh(new PlaneGeometry(.38, .154), material);
  panel.name = "Exit VR";
  panel.renderOrder = 100;
  panel.visible = false;
  scene.add(panel);

  const ray = new Raycaster();
  let session: XRSession | undefined;
  let referenceSpace: XRReferenceSpace | undefined;
  let ending = false;
  let turnArmed = false;
  let bPressed: boolean | undefined;
  let leftTurns = 0;
  let rightTurns = 0;
  let lastExit: ExitMethod | undefined;
  let exitHovered = false;

  async function exit(method: ExitMethod) {
    if (!session || ending) return;
    ending = true;
    lastExit = method;
    try { await session.end(); }
    catch (error) { ending = false; onError(error); }
  }

  function hitsExit(frame: XRFrame, input: XRInputSource) {
    if (!referenceSpace || !panel.visible || input.handedness !== "right") return false;
    const pointer = frame.getPose(input.targetRaySpace, referenceSpace)?.transform;
    if (!pointer) return false;
    const origin = rig.localToWorld(new Vector3(pointer.position.x, pointer.position.y, pointer.position.z));
    const q = new Quaternion(pointer.orientation.x, pointer.orientation.y, pointer.orientation.z, pointer.orientation.w);
    const direction = new Vector3(0, 0, -1).applyQuaternion(q).applyQuaternion(rig.quaternion);
    ray.set(origin, direction);
    return ray.intersectObject(panel, false).length > 0;
  }

  function select(event: XRInputSourceEvent) {
    if (hitsExit(event.frame, event.inputSource)) void exit("ray");
  }

  return {
    begin(value: XRSession) {
      session = value;
      ending = false;
      turnArmed = false;
      bPressed = undefined;
      value.addEventListener("select", select);
    },
    update(frame: XRFrame, space: XRReferenceSpace, pose: XRViewerPose) {
      referenceSpace = space;
      const right = [...(session?.inputSources ?? [])].find(source => source.handedness === "right" && source.gamepad);
      const pad = right?.gamepad;
      if (pad?.mapping === "xr-standard") {
        const x = pad.axes[2] ?? 0;
        const y = pad.axes[3] ?? 0;
        if (Math.abs(x) < .25) turnArmed = true;
        if (turnArmed && Math.abs(x) > .72 && Math.abs(x) > Math.abs(y)) {
          snapTurnAtEye(rig, pose, Math.sign(-x) * snapAngle);
          if (x > 0) rightTurns++; else leftTurns++;
          turnArmed = false;
        }
        const held = pad.buttons[5]?.pressed ?? false;
        const rising = bPressed === false && held;
        bPressed = held;
        if (rising) void exit("b-button");
      } else {
        bPressed = undefined;
        turnArmed = false;
      }
      const { position, orientation } = pose.transform;
      const eye = rig.localToWorld(new Vector3(position.x, position.y, position.z));
      panel.quaternion.copy(rig.quaternion)
        .multiply(new Quaternion(orientation.x, orientation.y, orientation.z, orientation.w));
      panel.position.set(.52, .29, -1.24).applyQuaternion(panel.quaternion).add(eye);
      panel.visible = !ending;
      panel.updateMatrixWorld(true);
      exitHovered = Boolean(right && hitsExit(frame, right));
      material.color.setHex(exitHovered ? 0xffffff : 0xd1e3e0);
    },
    stop() {
      session?.removeEventListener("select", select);
      session = undefined;
      referenceSpace = undefined;
      panel.visible = false;
      exitHovered = false;
    },
    receipt() {
      return { leftTurns, rightTurns, lastExit, exitVisible: panel.visible, exitHovered,
        exitTargetLocal: panel.visible ? rig.worldToLocal(panel.position.clone()).toArray() : undefined };
    },
  };
}
