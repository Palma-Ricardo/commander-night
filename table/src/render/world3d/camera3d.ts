// The table camera as a real pinhole camera (E4a). `camera/camera.ts` leans the
// felt with a hand-built perspective divide; this is the 3D camera that divide
// describes, so a 3D renderer draws every table point on the same pixel as 2D.
// No Pixi and no @pixi/3d here: the equality is tested in node.
//
// Axes (right-handed, y up, one unit = one table px):
//   x3 = table x   → screen right
//   y3 = height    → up, out of the felt (the felt is the plane y3 = 0)
//   z3 = table y   → toward the viewer (the near, bottom edge of the table)
// The origin stays at the table's own origin; nothing is re-centered.
//
// From `warp()`: with (dx, dy) measured from the table center and D = 1500, a
// point lands at (dx, dy·cos tilt)·D / (D − dy·sin tilt), then is scaled by
// `scale` and placed by (x, y). A camera D from the center, raised `tilt` from
// straight down toward the near edge, has depth D − dy·sin tilt and camera-up
// offset −dy·cos tilt, so it matches with a focal length of D·scale screen px,
// and its axis lands where the table center does in 2D.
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
import type { Point, Size } from '../../layout/types';
import { WORLD } from '../../layout/world';

interface Vec3 { x: number; y: number; z: number }

/** Eye distance in table px. Must equal `PERSP_D` in camera/camera.ts. */
const EYE_DISTANCE = 1500;

export interface Camera3DParams {
  position: Vec3;
  target: Vec3;
  /** Vertical field of view, in radians. */
  fovY: number;
  /** How far the picture slides from centered, as fractions of the viewport's
   *  width and height: +x right, +y down. The target lands at (½ + x, ½ + y). */
  viewOffset: { x: number; y: number };
}

export function camera3d(preset: CameraPreset, viewport: Size): Camera3DParams {
  const { x, y, scale, tilt } = preset;
  const cx = WORLD.w / 2;
  const cy = WORLD.h / 2;
  return {
    position: { x: cx, y: EYE_DISTANCE * Math.cos(tilt), z: cy + EYE_DISTANCE * Math.sin(tilt) },
    target: { x: cx, y: 0, z: cy },
    fovY: 2 * Math.atan(viewport.h / (2 * EYE_DISTANCE * scale)),
    viewOffset: {
      x: (cx * scale + x) / viewport.w - 0.5,
      y: (cy * scale + y) / viewport.h - 0.5,
    },
  };
}

/** A table point, `height` above the felt. A card's 2D `lift` is not a height: it
 *  slides the card toward the far edge in the felt's plane, so match it with
 *  `tableToWorld3d({ x: p.x, y: p.y - lift })`. */
export function tableToWorld3d(p: Point, height = 0): Vec3 {
  return { x: p.x, y: height, z: p.y };
}

/** Where `p` lands on screen. `p` must be in front of the camera. */
export function project3d(params: Camera3DParams, viewport: Size, p: Vec3): Point {
  const { position, target, fovY, viewOffset } = params;
  // The camera never yaws or rolls, so its right is +x and its forward lies in
  // the y/z plane; up is right × forward.
  const dy = target.y - position.y;
  const dz = target.z - position.z;
  const length = Math.hypot(dy, dz);
  const forward = { y: dy / length, z: dz / length };
  const up = { y: -forward.z, z: forward.y };

  const ry = p.y - position.y;
  const rz = p.z - position.z;
  const depth = ry * forward.y + rz * forward.z;
  const focal = viewport.h / 2 / Math.tan(fovY / 2);
  return {
    x: viewport.w * (0.5 + viewOffset.x) + (focal * (p.x - position.x)) / depth,
    y: viewport.h * (0.5 + viewOffset.y) - (focal * (ry * up.y + rz * up.z)) / depth,
  };
}
