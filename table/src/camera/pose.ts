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

/** How the table is seen: a preset, and the pose that replaces it while the free camera
 *  is on, a far seat is seen from its own side, or the camera glides from or to either. */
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

/** `poseOf` for a viewer turned by `facing` about the vertical axis through the table's
 *  center. Half a turn shows the far side's seats from their own side: each lies on the
 *  screen where `preset` puts the near seat diagonally across from it. */
export function seatPose(preset: CameraPreset, viewport: Size, facing: number): CameraPose {
  const pose = poseOf(preset, viewport);
  const cx = WORLD.w / 2, cz = WORLD.h / 2;
  const dx = pose.eye.x - cx, dz = pose.eye.z - cz;
  const sin = Math.sin(facing), cos = Math.cos(facing);
  return {
    ...pose,
    eye: { x: cx + dx * cos + dz * sin, y: pose.eye.y, z: cz + dz * cos - dx * sin },
    yaw: pose.yaw + facing,
  };
}

/** The camera's own axes, as unit vectors. It never rolls, so `right` stays level. */
export function basis(pose: Pick<CameraPose, 'yaw' | 'pitch'>): { right: Vec3; up: Vec3; forward: Vec3 } {
  const sy = Math.sin(pose.yaw), cy = Math.cos(pose.yaw);
  const sp = Math.sin(pose.pitch), cp = Math.cos(pose.pitch);
  return {
    right: { x: cy, y: 0, z: -sy },
    up: { x: sy * sp, y: cp, z: cy * sp },
    forward: { x: -sy * cp, y: sp, z: -cy * cp },
  };
}

/** The focal length in screen px: what a unit facing the camera covers, one unit deep. */
export const focalOf = (pose: CameraPose, viewport: Size): number => viewport.h / 2 / Math.tan(pose.fovY / 2);

const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;

/** A point as the camera has it: how far to its right, above it and ahead of it. */
interface Seen { across: number; above: number; depth: number }

function see(pose: CameraPose, p: Vec3): Seen {
  const { right, up, forward } = basis(pose);
  const from = { x: p.x - pose.eye.x, y: p.y - pose.eye.y, z: p.z - pose.eye.z };
  return { across: dot(from, right), above: dot(from, up), depth: dot(from, forward) };
}

function place(pose: CameraPose, viewport: Size, { across, above, depth }: Seen): Projected {
  const scale = focalOf(pose, viewport) / depth;
  return {
    x: viewport.w * (0.5 + pose.viewOffset.x) + scale * across,
    y: viewport.h * (0.5 + pose.viewOffset.y) - scale * above,
    depth,
    scale,
  };
}

/** Where `p` lands on screen; nothing if it is behind the eye or nearer than `NEAR`. */
export function project(pose: CameraPose, viewport: Size, p: Vec3): Projected | undefined {
  const seen = see(pose, p);
  return seen.depth < NEAR ? undefined : place(pose, viewport, seen);
}

/** The outline on screen of a flat convex face, cut off at `NEAR`; empty if all of it is
 *  nearer than that or behind the eye. */
export function projectFace(pose: CameraPose, viewport: Size, face: readonly Vec3[]): Point[] {
  const seen = face.map(p => see(pose, p));
  return seen.flatMap((a, i) => {
    const b = seen[(i + 1) % seen.length]!;
    const kept = a.depth < NEAR ? [] : [a];
    if (a.depth < NEAR !== b.depth < NEAR) {   // the edge to the next corner crosses
      const t = (NEAR - a.depth) / (b.depth - a.depth);
      kept.push({ across: a.across + (b.across - a.across) * t, above: a.above + (b.above - a.above) * t, depth: NEAR });
    }
    return kept;
  }).map(p => {
    const { x, y } = place(pose, viewport, p);
    return { x, y };
  });
}

/** From the eye through `screen`, as far as one unit deep. */
export function rayThrough(pose: CameraPose, viewport: Size, screen: Point): Vec3 {
  const { right, up, forward } = basis(pose);
  const focal = focalOf(pose, viewport);
  const across = (screen.x - viewport.w * (0.5 + pose.viewOffset.x)) / focal;
  const above = (viewport.h * (0.5 + pose.viewOffset.y) - screen.y) / focal;
  return {
    x: forward.x + across * right.x + above * up.x,
    y: forward.y + across * right.y + above * up.y,
    z: forward.z + across * right.z + above * up.z,
  };
}

/** The table point under `screen`, on the plane `height` above the felt: the inverse of
 *  `project` there. Nothing if the ray through `screen` does not meet that plane at least
 *  `NEAR` ahead of the eye, as at or above the horizon. */
export function unproject(pose: CameraPose, viewport: Size, screen: Point, height = 0): Point | undefined {
  const ray = rayThrough(pose, viewport, screen);
  const depth = (height - pose.eye.y) / ray.y;
  if (!(depth >= NEAR && Number.isFinite(depth))) return undefined;
  return { x: pose.eye.x + depth * ray.x, y: pose.eye.z + depth * ray.z };
}

/** How long a camera glide takes (ms) when it turns by more than a quarter turn. The others
 *  keep their own timings. */
export const CAMERA_SWING_MS = 700;

/** The turn from one yaw to another, the short way round; exactly half a turn goes the way
 *  the numbers do, so that there and back pass the same side. */
export function turnBetween(from: number, to: number): number {
  const turn = Math.PI * 2;
  const by = to - from;
  return Math.abs(by) <= Math.PI ? by : ((((by + Math.PI) % turn) + turn) % turn) - Math.PI;
}

/** The pose `t` of the way from `a` to `b`, turning the short way round. */
export function blendPose(a: CameraPose, b: CameraPose, t: number): CameraPose {
  // The ends exactly: the arithmetic below can miss `b` by a rounding, or by a turn.
  if (t === 0) return a;
  if (t === 1) return b;
  const mix = (from: number, to: number): number => from + (to - from) * t;
  return {
    eye: { x: mix(a.eye.x, b.eye.x), y: mix(a.eye.y, b.eye.y), z: mix(a.eye.z, b.eye.z) },
    yaw: a.yaw + turnBetween(a.yaw, b.yaw) * t,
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
