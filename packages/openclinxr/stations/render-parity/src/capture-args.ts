/** Camera records for render-parity capture specs (station render-parity). */

export type Vec3 = [number, number, number];

export type CameraRec = {
  name: string;
  resolution: [number, number];
  vfov_deg: number;
  near: number;
  far: number;
  three: { position: Vec3; target: Vec3; up: Vec3; quaternion: [number, number, number, number] };
};

export function loadCameras(camerasJson: string): CameraRec[] {
  const raw = JSON.parse(camerasJson) as {
    cameras: Array<{
      name: string;
      resolution: [number, number];
      vfov_deg: number;
      near: number;
      far: number;
      three: CameraRec["three"];
    }>;
  };
  return raw.cameras.map((c) => ({
    name: c.name,
    resolution: c.resolution,
    vfov_deg: c.vfov_deg,
    near: c.near,
    far: c.far,
    three: c.three,
  }));
}
