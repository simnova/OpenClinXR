#!/usr/bin/env python3
"""Measure recumbent-gown groin visibility and hem/lap poke-through before/after.

The stored pose matrices are actor-local.  The product's MPFB supine root maps local
head +Y to world -X, so foot cameras are sampled on actor-local -Y.  The strict groin
region is below the pelvis joint, between the thighs (|x| < 0.16 m), and above the
hip/knee midpoint.  "visible" is body-first within 20 mm and no earlier gown hit.
"poke" is the union of visible vertices from centre and +/- oblique foot cameras.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path

import numpy as np
import trimesh

from glb_index_io import decode, read_glb

GOWN_TOKEN = "openclinxr_real_garment_hospital_gown_mesh"
FOOT_CAMERAS = np.asarray([[0.0, -2.5, 1.0], [-1.5, -3.5, 1.1], [1.5, -3.5, 1.1]])
PRIMARY_CAMERA = FOOT_CAMERAS[0]


def mesh_data(doc: dict, blob: bytes, mesh: dict, visible_body: bool = False):
    positions, faces, joints, weights = [], [], [], []
    offset = 0
    for primitive in mesh["primitives"]:
        if visible_body:
            material = doc["materials"][primitive["material"]].get("name", "")
            if "_hidden_" in material or "hidden_foot" in material:
                continue
        p = decode(doc, blob, primitive["attributes"]["POSITION"]).astype(float)
        positions.append(p)
        faces.append(decode(doc, blob, primitive["indices"]).reshape(-1, 3).astype(np.int64) + offset)
        offset += len(p)
        joints.append(decode(doc, blob, primitive["attributes"]["JOINTS_0"]).astype(np.int64))
        w = decode(doc, blob, primitive["attributes"]["WEIGHTS_0"]).astype(float)
        weights.append(w / np.maximum(w.sum(1, keepdims=True), 1e-12))
    return np.concatenate(positions), np.concatenate(faces), np.concatenate(joints), np.concatenate(weights)


def pose(vertices: np.ndarray, joints: np.ndarray, weights: np.ndarray, matrices: np.ndarray) -> np.ndarray:
    blended = np.einsum("ij,ijkl->ikl", weights, matrices[joints])
    return np.einsum("ikl,il->ik", blended, np.c_[vertices, np.ones(len(vertices))])[:, :3]


def first_distance(mesh: trimesh.Trimesh, origins: np.ndarray, directions: np.ndarray) -> np.ndarray:
    locations, rays, _ = trimesh.ray.ray_pyembree.RayMeshIntersector(mesh).intersects_location(
        origins, directions, multiple_hits=False,
    )
    out = np.full(len(origins), np.inf)
    out[rays] = np.linalg.norm(locations - origins[rays], axis=1)
    return out


def actor_poses(path: Path, actor_name: str):
    rows = [row for row in json.loads(path.read_text()) if str(row["p"]).endswith("/" + actor_name)]
    rows.sort(key=lambda row: int(row["k"]))
    for row in rows:
        matrices = np.asarray(row["M"], dtype=float).reshape(-1, 4, 4).transpose(0, 2, 1)
        yield str(row["sc"]), int(row["k"]), matrices


def load_actor(path: Path):
    doc, blob = read_glb(str(path))
    body = next(mesh for mesh in doc["meshes"] if mesh.get("name", "").endswith("_body"))
    gown = next(mesh for mesh in doc["meshes"] if mesh.get("name") == GOWN_TOKEN)
    return doc, blob, mesh_data(doc, blob, body, True), mesh_data(doc, blob, gown)


def visible_mask(body_points, body_faces, gown_points, gown_faces, targets, camera):
    destinations = body_points[targets]
    directions = destinations - camera
    target_distance = np.linalg.norm(directions, axis=1)
    directions /= target_distance[:, None]
    origins = np.repeat(camera[None, :], len(targets), axis=0)
    body_distance = first_distance(trimesh.Trimesh(body_points, body_faces, process=False), origins, directions)
    gown_distance = first_distance(trimesh.Trimesh(gown_points, gown_faces, process=False), origins, directions)
    return ((target_distance - body_distance) < 0.020) & (gown_distance >= body_distance - 0.001)


def hem(path: Path) -> tuple[float, float]:
    doc, blob = read_glb(str(path))
    gown = next(mesh for mesh in doc["meshes"] if mesh.get("name") == GOWN_TOKEN)
    p = decode(doc, blob, gown["primitives"][0]["attributes"]["POSITION"]).astype(float)
    low = p[p[:, 1] <= p[:, 1].min() + 1e-5]
    return float(low[:, 1].min()), float(low[np.argmax(low[:, 2]), 1])


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--before", required=True, type=Path)
    parser.add_argument("--after", required=True, type=Path)
    parser.add_argument("--poses", required=True, type=Path)
    args = parser.parse_args()
    before = load_actor(args.before)
    after = load_actor(args.after)
    body_vertices, _, _, _ = before[2]
    # MPFB bind joints: pelvis y=0.9634; hip/knee midpoint=(0.9447+0.5274)/2=0.73605.
    selected = np.flatnonzero(
        (np.abs(body_vertices[:, 0]) < 0.16)
        & (body_vertices[:, 1] < 0.9634)
        & (body_vertices[:, 1] > 0.73605)
        & (body_vertices[:, 2] > -0.12)
    )
    _, unique = np.unique(body_vertices[selected].round(5), axis=0, return_index=True)
    selected = selected[np.sort(unique)]
    print(f"REGION vertices={len(selected)} camera_local={PRIMARY_CAMERA.tolist()} rootBasis=head+Y->world-X")
    poses = list(actor_poses(args.poses, args.before.name))
    for scenario, sample, matrices in poses:
        values = []
        for actor in (before, after):
            _, _, (body_v, body_f, body_j, body_w), (gown_v, gown_f, gown_j, gown_w) = actor
            posed_body = pose(body_v, body_j, body_w, matrices)
            posed_gown = pose(gown_v, gown_j, gown_w, matrices)
            primary = visible_mask(posed_body, body_f, posed_gown, gown_f, selected, PRIMARY_CAMERA)
            union = np.zeros(len(selected), dtype=bool)
            for camera in FOOT_CAMERAS:
                union |= visible_mask(posed_body, body_f, posed_gown, gown_f, selected, camera)
            values.append((int(primary.sum()), int(union.sum())))
        print(
            f"POSE scenario={scenario} sample={sample} "
            f"groin_visible={values[0][0]}->{values[1][0]} lap_poke={values[0][1]}->{values[1][1]}"
        )
    before_hem, before_front = hem(args.before)
    after_hem, after_front = hem(args.after)
    print(
        f"HEM lowest_y={before_hem:.6f}->{after_hem:.6f} "
        f"front_y={before_front:.6f}->{after_front:.6f}"
    )


if __name__ == "__main__":
    main()
