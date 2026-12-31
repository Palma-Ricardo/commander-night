// The camera as a pose in the room: where the eye is, which way it looks and how wide
// it sees. A preset (camera.ts) is one of these, looking straight up the table (`poseOf`);
// any other yaw and pitch is equally valid. Everything on the table is projected here.
// No Pixi and no @pixi/3d here: all of it is tested in node.
//
// Axes (right-handed, y up, one unit = one table px):
//   x = table x   → screen right at yaw 0
//   y = height    → up, out of the felt (the felt is the plane y = 0)
//   z = table y   → toward the viewer at yaw 0 (the near, bottom edge of the table)
// The origin stays at the table's own origin; nothing is re-centered.
//
// A preset's camera is D = `EYE_DISTANCE` from the table center and looks at it, raised
// `tilt` from straight down toward the near edge. With (dx, dy) measured from the center, a table point
// is D − dy·sin tilt deep and −dy·cos tilt above the axis. A focal length of D·scale screen
// px then gives the center the preset's `scale`, and the picture is slid to put the center
// at (x, y) + scale·center.

import type { Point, Size } from '../layout/types';
import { MIDDLE, TABLE_GROWTH } from '../layout/world';
import { ORBIT_REACH } from '../tuning';
import type { CameraPreset } from './camera';

export interface Vec3 { x: number; y: number; z: number }

/** A table point, `height` above the felt. A card's `lift` is not a height: it slides the
 *  card toward the far edge in the felt's plane, so that is
 *  `tableToWorld3d({ x: p.x, y: p.y - lift })`. */
export function tableToWorld3d(p: Point, height = 0): Vec3 {
  return { x: p.x, y: height, z: p.y };
}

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
export const FAR = 15000 * TABLE_GROWTH;

/** Eye distance of a preset, in table px. Larger is a gentler perspective; chosen by eye. */
export const EYE_DISTANCE = 1500 * TABLE_GROWTH;

/** The camera that `preset` describes. */
export function poseOf(preset: CameraPreset, viewport: Size): CameraPose {
  const { x, y, scale, tilt } = preset;
  const { x: cx, y: cy } = MIDDLE;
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
  const { x: cx, y: cz } = MIDDLE;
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
export interface Seen { across: number; above: number; depth: number }

export function see(pose: CameraPose, p: Vec3): Seen {
  const { right, up, forward } = basis(pose);
  const from = { x: p.x - pose.eye.x, y: p.y - pose.eye.y, z: p.z - pose.eye.z };
  return { across: dot(from, right), above: dot(from, up), depth: dot(from, forward) };
}

/** The inverse of `see` for the eye: where it is for a camera turned like this to have `p` there. */
export function eyeSeeing(turn: Pick<CameraPose, 'yaw' | 'pitch'>, p: Vec3, { across, above, depth }: Seen): Vec3 {
  const { right, up, forward } = basis(turn);
  return {
    x: p.x - across * right.x - above * up.x - depth * forward.x,
    y: p.y - across * right.y - above * up.y - depth * forward.y,
    z: p.z - across * right.z - above * up.z - depth * forward.z,
  };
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

/** Which way the middle of the window looks, as a unit vector. With a `viewOffset` that is not
 *  the camera's own `forward`. */
export function middleRay(pose: CameraPose, viewport: Size): Vec3 {
  const { x, y, z } = rayThrough(pose, viewport, { x: viewport.w / 2, y: viewport.h / 2 });
  const length = Math.hypot(x, y, z);
  return { x: x / length, y: y / length, z: z / length };
}

/** The point a look turns the camera about: where the line through the middle of the window
 *  meets the table's plane. If that is out of reach or behind the eye, the point of the line
 *  that is `ORBIT_REACH` ahead. */
export function orbitPivot(pose: CameraPose, viewport: Size): Vec3 {
  const { eye } = pose;
  const ray = middleRay(pose, viewport);
  const far = -eye.y / ray.y;
  const onPlane = far > 0 && far <= ORBIT_REACH;
  const by = onPlane ? far : ORBIT_REACH;
  return { x: eye.x + by * ray.x, y: onPlane ? 0 : eye.y + by * ray.y, z: eye.z + by * ray.z };
}

/** `pose` with its picture slid by `viewOffset` instead. The eye moves sideways for it, and
 *  the view does not turn: what faces the camera at the distance of the point in the middle of
 *  the window stays where it is on the screen, that point with it, and as large. */
export function slidTo(pose: CameraPose, viewport: Size, viewOffset: Point): CameraPose {
  const middle = orbitPivot(pose, viewport);
  const { depth } = see(pose, middle);
  const perPx = depth / focalOf(pose, viewport);
  const across = -viewOffset.x * viewport.w * perPx, above = viewOffset.y * viewport.h * perPx;
  return { ...pose, viewOffset, eye: eyeSeeing(pose, middle, { across, above, depth }) };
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

/** The turn of a camera glide from one yaw to another. More than a quarter turn goes to the
 *  other side of the table, and that is always clockwise as seen from above: the yaw falls.
 *  The others go the short way round. */
export function swingBetween(from: number, to: number): number {
  const by = turnBetween(from, to);
  return by > Math.PI / 2 ? by - Math.PI * 2 : by;
}

/** The pose `t` of the way from `a` to `b`, turning as `swingBetween` says. */
export function blendPose(a: CameraPose, b: CameraPose, t: number): CameraPose {
  // The ends exactly: the arithmetic below can miss `b` by a rounding, or by a turn.
  if (t === 0) return a;
  if (t === 1) return b;
  const mix = (from: number, to: number): number => from + (to - from) * t;
  return {
    eye: { x: mix(a.eye.x, b.eye.x), y: mix(a.eye.y, b.eye.y), z: mix(a.eye.z, b.eye.z) },
    yaw: a.yaw + swingBetween(a.yaw, b.yaw) * t,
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
