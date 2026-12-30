// The camera as a pose in the room: where the eye is, which way it looks and how wide
// it sees. A 2D preset (camera.ts) is one of these, looking straight up the table, and
// `project` then agrees with `worldToScreen`; any other yaw and pitch is equally valid.
// No Pixi and no @pixi/3d here: all of it is tested in node.
//
// Axes (right-handed, y up, one unit = one table px):
//   x = table x   → screen right at yaw 0
//   y = height    → up, out of the felt (the felt is the plane y = 0)
//   z = table y   → toward the viewer at yaw 0 (the near, bottom edge of the table)
// The origin stays at the table's own origin; nothing is re-centered.
//
// From `warp()`: with (dx, dy) measured from the table center and D = 1500, a
// point lands at (dx, dy·cos tilt)·D / (D − dy·sin tilt), then is scaled by
// `scale` and placed by (x, y). A camera D from the center, raised `tilt` from
// straight down toward the near edge, has depth D − dy·sin tilt and camera-up
// offset −dy·cos tilt, so it matches with a focal length of D·scale screen px,
// and its axis lands where the table center does in 2D.

import type { Point, Size } from '../layout/types';
import { WORLD } from '../layout/world';
import type { CameraPreset } from './camera';

export interface Vec3 { x: number; y: number; z: number }

export interface CameraPose {
  eye: Vec3;
  /** Radians; 0 looks toward -z (the far side), positive turns left. */
  yaw: number;
  /** Radians; -π/2 looks straight down, 0 level. */
  pitch: number;
  /** Vertical field of view, in radians. */
  fovY: number;
  /** How far the picture slides from centered, as fractions of the viewport's width and
   *  height: +x right, +y down. The point straight ahead lands at (½ + x, ½ + y). */
  viewOffset: Point;
}

/** How the table is seen: a preset, and the pose that replaces it while the free camera,
 *  or the glide back from it, is on. */
export interface CameraShot { preset: CameraPreset; pose?: CameraPose }

/** A point on screen, its distance along the view axis, and the screen px one table
 *  unit facing the camera covers there. */
export interface Projected extends Point { depth: number; scale: number }

export const NEAR = 20;
export const FAR = 15000;

/** Eye distance of a preset, in table px. Must equal `PERSP_D` in camera.ts. */
const EYE_DISTANCE = 1500;

/** The pose that puts every table point on the pixel `preset` does. */
export function poseOf(preset: CameraPreset, viewport: Size): CameraPose {
  const { x, y, scale, tilt } = preset;
  const cx = WORLD.w / 2;
  const cy = WORLD.h / 2;
  return {
    eye: { x: cx, y: EYE_DISTANCE * Math.cos(tilt), z: cy + EYE_DISTANCE * Math.sin(tilt) },
    yaw: 0,
    pitch: tilt - Math.PI / 2,
    fovY: 2 * Math.atan(viewport.h / (2 * EYE_DISTANCE * scale)),
    viewOffset: {
      x: (cx * scale + x) / viewport.w - 0.5,
      y: (cy * scale + y) / viewport.h - 0.5,
    },
  };
}

/** The camera's own axes, as unit vectors. It never rolls, so `right` stays level. */
export function basis(pose: CameraPose): { right: Vec3; up: Vec3; forward: Vec3 } {
  const sy = Math.sin(pose.yaw), cy = Math.cos(pose.yaw);
  const sp = Math.sin(pose.pitch), cp = Math.cos(pose.pitch);
  return {
    right: { x: cy, y: 0, z: -sy },
    up: { x: sy * sp, y: cp, z: cy * sp },
    forward: { x: -sy * cp, y: sp, z: -cy * cp },
  };
}

/** The focal length in screen px. */
const focalOf = (pose: CameraPose, viewport: Size): number => viewport.h / 2 / Math.tan(pose.fovY / 2);

const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;

/** Where `p` lands on screen; nothing if it is behind the eye or nearer than `NEAR`. */
export function project(pose: CameraPose, viewport: Size, p: Vec3): Projected | undefined {
  const { right, up, forward } = basis(pose);
  const from = { x: p.x - pose.eye.x, y: p.y - pose.eye.y, z: p.z - pose.eye.z };
  const depth = dot(from, forward);
  if (depth < NEAR) return undefined;
  const scale = focalOf(pose, viewport) / depth;
  return {
    x: viewport.w * (0.5 + pose.viewOffset.x) + scale * dot(from, right),
    y: viewport.h * (0.5 + pose.viewOffset.y) - scale * dot(from, up),
    depth,
    scale,
  };
}

/** The table point under `screen`, on the plane `height` above the felt: the inverse of
 *  `project` there. Nothing if the ray through `screen` does not meet that plane ahead
 *  of the eye, as at or above the horizon. */
export function unproject(pose: CameraPose, viewport: Size, screen: Point, height = 0): Point | undefined {
  const { right, up, forward } = basis(pose);
  const focal = focalOf(pose, viewport);
  const across = (screen.x - viewport.w * (0.5 + pose.viewOffset.x)) / focal;
  const above = (viewport.h * (0.5 + pose.viewOffset.y) - screen.y) / focal;
  // The ray through `screen`, one unit deep: `t` of it reaches the plane.
  const ray = {
    x: forward.x + across * right.x + above * up.x,
    y: forward.y + across * right.y + above * up.y,
    z: forward.z + across * right.z + above * up.z,
  };
  const t = (height - pose.eye.y) / ray.y;
  if (!(t > 0 && Number.isFinite(t))) return undefined;
  return { x: pose.eye.x + t * ray.x, y: pose.eye.z + t * ray.z };
}

/** The pose `t` of the way from `a` to `b`, turning the short way round. */
export function blendPose(a: CameraPose, b: CameraPose, t: number): CameraPose {
  // The ends exactly: the arithmetic below can miss `b` by a rounding, or by a turn.
  if (t === 0) return a;
  if (t === 1) return b;
  const mix = (from: number, to: number): number => from + (to - from) * t;
  const turn = Math.PI * 2;
  const yaw = ((((b.yaw - a.yaw + Math.PI) % turn) + turn) % turn) - Math.PI;
  return {
    eye: { x: mix(a.eye.x, b.eye.x), y: mix(a.eye.y, b.eye.y), z: mix(a.eye.z, b.eye.z) },
    yaw: a.yaw + yaw * t,
    pitch: mix(a.pitch, b.pitch),
    fovY: mix(a.fovY, b.fovY),
    viewOffset: { x: mix(a.viewOffset.x, b.viewOffset.x), y: mix(a.viewOffset.y, b.viewOffset.y) },
  };
}

/** Whether two poses project every point identically (`samePreset` for poses). */
export function sameCamera(a: CameraPose, b: CameraPose): boolean {
  return a.eye.x === b.eye.x && a.eye.y === b.eye.y && a.eye.z === b.eye.z
    && a.yaw === b.yaw && a.pitch === b.pitch && a.fovY === b.fovY
    && a.viewOffset.x === b.viewOffset.x && a.viewOffset.y === b.viewOffset.y;
}
