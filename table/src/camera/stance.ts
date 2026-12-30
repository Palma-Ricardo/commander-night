// A card in the room: how high its center is, which way it looks and how far it leans,
// and from that its corners and what a ray meets. No Pixi here, as in pose.ts, whose axes
// these are: a card with a camera's yaw and pitch is square to that camera.

import { basis, NEAR, type Vec3 } from './pose';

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

/** Where a ray meets the card, and from which side. The ray goes from `eye` as
 *  `rayThrough` gives it, one unit deep; nearer than `NEAR` nothing is drawn, or hit. */
export function hitCard(card: Placed, eye: Vec3, ray: Vec3): { front: boolean } | undefined {
  const { right, up, forward } = basis(card);   // it is read looking along `forward`
  const center = { x: card.x - eye.x, y: card.height - eye.y, z: card.y - eye.z };
  const facing = dot(ray, forward);
  const depth = dot(center, forward) / facing;
  if (!(depth >= NEAR && Number.isFinite(depth))) return undefined;   // behind the eye, or edge on
  const off = { x: ray.x * depth - center.x, y: ray.y * depth - center.y, z: ray.z * depth - center.z };
  const across = dot(off, right), down = -dot(off, up);
  const cos = Math.cos(card.rotation), sin = Math.sin(card.rotation);
  const a = across * cos + down * sin, b = down * cos - across * sin;
  return Math.abs(a) <= card.w / 2 && Math.abs(b) <= card.h / 2 ? { front: facing > 0 } : undefined;
}
