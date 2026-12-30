// A card in the room: how high its center is, which way it looks and how far it leans,
// and from that its corners and what a ray meets. No Pixi here, as in pose.ts, whose axes
// these are: a card with a camera's yaw and pitch is square to that camera.

import type { Point, Size, Transform } from '../layout/types';
import { basis, focalOf, NEAR, project, rayThrough, type CameraPose, type Vec3 } from './pose';

export interface Stance {
  /** Of the card's center, above the felt. */
  height: number;
  /** Radians, as a camera's: 0 is read from the near side of the table. */
  yaw: number;
  /** Radians, as a camera's: −π/2 lies flat, 0 stands. */
  pitch: number;
}

export const LYING: Stance = { height: 0, yaw: 0, pitch: -Math.PI / 2 };

/** A card's center in table coordinates, its turn in its own plane (clockwise as it is
 *  read, facing included) and its full size. */
export interface Placed extends Stance { x: number; y: number; rotation: number; w: number; h: number }

/** Top left, top right, bottom right, bottom left, as the card itself is read. */
export function corners(card: Placed): [Vec3, Vec3, Vec3, Vec3] {
  const { right, up } = basis(card);
  const cos = Math.cos(card.rotation), sin = Math.sin(card.rotation);
  // From unit signs, y down.
  const corner = (sx: number, sy: number): Vec3 => {
    const a = sx * card.w / 2, b = sy * card.h / 2;
    const across = a * cos - b * sin, down = a * sin + b * cos;
    return {
      x: card.x + across * right.x - down * up.x,
      y: card.height + across * right.y - down * up.y,
      z: card.y + across * right.z - down * up.z,
    };
  };
  return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
}

const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;

/** Where a ray meets the card, from its center as it is read, and from which side. The ray goes from `eye` as
 *  `rayThrough` gives it, one unit deep; nearer than `NEAR` nothing is drawn, or hit. */
export function hitCard(card: Placed, eye: Vec3, ray: Vec3): { front: boolean; at: Point } | undefined {
  const { right, up, forward } = basis(card);   // it is read looking along `forward`
  const center = { x: card.x - eye.x, y: card.height - eye.y, z: card.y - eye.z };
  const facing = dot(ray, forward);
  const depth = dot(center, forward) / facing;
  if (!(depth >= NEAR && Number.isFinite(depth))) return undefined;   // behind the eye, or edge on
  const off = { x: ray.x * depth - center.x, y: ray.y * depth - center.y, z: ray.z * depth - center.z };
  const across = dot(off, right), down = -dot(off, up);
  const cos = Math.cos(card.rotation), sin = Math.sin(card.rotation);
  const a = across * cos + down * sin, b = down * cos - across * sin;
  return Math.abs(a) <= card.w / 2 && Math.abs(b) <= card.h / 2 ? { front: facing > 0, at: { x: a, y: b } } : undefined;
}

/** How far from the eye a card in the pointer's hold is: less than any preset's height, so
 *  no felt is in the way. */
export const HELD_DEPTH = 400;
/** Its lowest corner stays this far above the felt: for a lower eye it comes nearer. */
export const HELD_CLEAR = 20;

/** The card that looks exactly like a sprite of `size` texture px at `at` on the screen:
 *  one square to the camera is drawn at the same scale all over. */
export function matchedPose(
  camera: CameraPose, viewport: Size, at: Transform, size: Size,
): Transform & { stance: Stance } {
  const cos = Math.cos(at.rotation), sin = Math.sin(at.rotation);
  let depth = HELD_DEPTH;
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    const a = sx * size.w * at.scale / 2, b = sy * size.h * at.scale / 2;
    const down = -rayThrough(camera, viewport, { x: at.x + a * cos - b * sin, y: at.y + a * sin + b * cos }).y;
    if (down > 0) depth = Math.min(depth, (camera.eye.y - HELD_CLEAR) / down);
  }
  const { eye, yaw, pitch } = camera;
  const ray = rayThrough(camera, viewport, at);
  return {
    x: eye.x + depth * ray.x,
    y: eye.z + depth * ray.z,
    rotation: at.rotation,
    scale: at.scale * depth / focalOf(camera, viewport),
    stance: { height: eye.y + depth * ray.y, yaw, pitch },
  };
}

/** The inverse: a card's place, turn and scale as a sprite. One that is not square to the
 *  camera is no rectangle there; this is the upright sprite closest to it. `rotation` holds
 *  its facing too. Undefined behind the eye. */
export function spriteOf(
  camera: CameraPose, viewport: Size, card: Transform & { stance: Stance },
): Transform | undefined {
  const { height, yaw } = card.stance;
  const seen = project(camera, viewport, { x: card.x, y: height, z: card.y });
  if (seen === undefined) return undefined;
  const { x, y, scale } = seen;
  return { x, y, rotation: card.rotation + camera.yaw - yaw, scale: card.scale * scale };
}
