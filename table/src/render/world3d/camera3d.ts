// The table camera as @pixi/3d takes it for a preset view (E4a): camera/pose.ts's pose,
// aimed at the table center, so a 3D renderer draws every table point on the same pixel
// as 2D. No Pixi and no @pixi/3d here.
//
// Feeding @pixi/3d's Camera3D:
//   - `fov` is vertical, in DEGREES: camera.fov = fovY · 180 / π.
//   - Set `camera.position` first: `lookAt` turns the camera from where it is then.
//   - `lookAt(target, { x: 0, y: 0, z: -1 })`: there is no yaw or roll. This up
//     vector also holds at tilt 0, where the default (0, 1, 0) is degenerate.
//   - `viewOffset.set(viewOffset.x, viewOffset.y)` as is: the same convention.
//   - `near`/`far` are not part of these params. The camera sits 1500 units out,
//     so the default `far` of 1000 would clip the whole table: raise it. Raise
//     `near` from 0.1 along with it: depth precision hangs on `near`, and nothing
//     comes within hundreds of units of the eye.
//   - `viewport`, `zoom` and `mode` stay at their defaults, with the View3D
//     covering the same rect as the 2D viewport.

import type { CameraPreset } from '../../camera/camera';
import { poseOf, type Vec3 } from '../../camera/pose';
import type { Point, Size } from '../../layout/types';
import { WORLD } from '../../layout/world';

export interface Camera3DParams {
  position: Vec3;
  target: Vec3;
  /** Vertical field of view, in radians. */
  fovY: number;
  /** As `CameraPose.viewOffset`; the target lands at (½ + x, ½ + y). */
  viewOffset: Point;
}

export function camera3d(preset: CameraPreset, viewport: Size): Camera3DParams {
  const { eye, fovY, viewOffset } = poseOf(preset, viewport);
  return { position: eye, target: { x: WORLD.w / 2, y: 0, z: WORLD.h / 2 }, fovY, viewOffset };
}

/** A table point, `height` above the felt. A card's 2D `lift` is not a height: it
 *  slides the card toward the far edge in the felt's plane, so match it with
 *  `tableToWorld3d({ x: p.x, y: p.y - lift })`. */
export function tableToWorld3d(p: Point, height = 0): Vec3 {
  return { x: p.x, y: height, z: p.y };
}
