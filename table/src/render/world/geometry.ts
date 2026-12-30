// Where a card is on the screen and what is under a point, for every world renderer:
// each picks with these, so the 3D table answers a press with the card the 2D one does.

import type { Point, Size } from '../../layout/types';
import type { Projector, ScreenAnchor } from '../../scene/interaction';
import type { CardPose } from '../card-pose';

/** Top left, top right, bottom right, bottom left, as the card itself is read. */
export type Quad = readonly [Point, Point, Point, Point];

/** A lying card's face on the screen, turned by its rotation and its facing. `size` is its
 *  texture's. */
export function cardQuad(pose: CardPose, size: Size, project: Projector): Quad {
  return paddedQuad(pose, size, project, 0, 0);
}

/** The same with `padX`/`padY` table units added on every side, for a halo. */
export function paddedQuad(pose: CardPose, size: Size, project: Projector, padX: number, padY: number): Quad {
  const w = (size.w * pose.scale * pose.stretch.x) / 2 + padX;
  const h = (size.h * pose.scale * pose.stretch.y) / 2 + padY;
  const cy = pose.y - pose.lift;
  const turn = pose.rotation + pose.facing;
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  // a corner from unit signs (sx, sy) ∈ {−1, +1}, rotated, placed and projected
  const corner = (sx: number, sy: number): Point => {
    const x = sx * w;
    const y = sy * h;
    return project.toScreen({ x: pose.x + x * cos - y * sin, y: cy + x * sin + y * cos });
  };
  return [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
}

/** Whether a convex quad holds a point, its edges included. One with no area holds none. */
export function pointInQuad(p: Point, q: Quad): boolean {
  let left = false;
  let right = false;
  for (let i = 0; i < 4; i++) {
    const a = q[i]!;
    const b = q[(i + 1) % 4]!;
    const side = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
    if (side > 0) right = true;
    if (side < 0) left = true;
  }
  return left !== right;
}

/** The topmost card at a point. `order` is bottom to top; a key with no quad is not drawn. */
export function pickCard(p: Point, order: readonly string[], quads: ReadonlyMap<string, Quad | undefined>): string | undefined {
  return order.findLast(key => {
    const quad = quads.get(key);
    return quad !== undefined && pointInQuad(p, quad);
  });
}

/** The upright box around a quad, or any outline. */
export function quadBounds(q: readonly Point[]): ScreenAnchor {
  const xs = q.map(p => p.x);
  const ys = q.map(p => p.y);
  const left = Math.min(...xs), top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}
