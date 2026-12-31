// Where a preset view shows any point of the table, from frozen numbers alone: something to
// hold a renderer against that shares no code with it. The numbers are in frozen-numbers.ts,
// which regen-frozen.ts wrote from the camera at the size the table has now.

import type { Point } from '../src/layout/types';
import { WORLD } from '../src/layout/world';
import type { CardPose } from '../src/render/card-pose';
import type { Projector } from '../src/scene/interaction';

export { FROZEN } from './frozen-numbers';

/** The felt on the screen: its far edge's left and right end and y, then its near edge's. */
type Felt = readonly [number, number, number, number, number, number];

/** A lying plane seen in perspective, looking straight up the table: along a row the scale
 *  is one, and from row to row its inverse (the depth) changes evenly. So four corners
 *  settle every point between them. */
export function seenFrom([farL, farR, farY, nearL, nearR, nearY]: Felt): Projector {
  const far = WORLD.w / (farR - farL), near = WORLD.w / (nearR - nearL);   // the edges' depths
  const at = (p: Point) => {
    const t = p.y / WORLD.h;
    const depth = far * (1 - t) + near * t;
    const mix = (a: number, b: number): number => (a * far * (1 - t) + b * near * t) / depth;
    return { left: mix(farL, nearL), y: mix(farY, nearY), scale: 1 / depth };
  };
  return {
    toScreen: p => { const { left, y, scale } = at(p); return { x: left + p.x * scale, y }; },
    scaleAt: p => at(p).scale,
  };
}

/** The table points a lying card covers: its top left, top right, bottom right and bottom
 *  left as it is read by someone it faces. */
export function lyingCorners(card: CardPose): Point[] {
  const { x, y, rotation, facing, lift, scale, stretch, texture } = card;
  const w = texture.width * scale * stretch.x / 2, h = texture.height * scale * stretch.y / 2;
  const cos = Math.cos(rotation + facing), sin = Math.sin(rotation + facing);
  return [[-w, -h], [w, -h], [w, h], [-w, h]]
    .map(([a, b]) => ({ x: x + a! * cos - b! * sin, y: y - lift + a! * sin + b! * cos }));
}
