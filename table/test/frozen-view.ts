// Where a preset view shows any point of the table, from frozen numbers alone: something to
// hold a renderer against that shares no code with it.

import type { Point } from '../src/layout/types';
import { WORLD } from '../src/layout/world';
import type { CardPose } from '../src/render/card-pose';
import type { Projector } from '../src/scene/interaction';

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

/** The whole table, then seats 0 to 3, written down from the 2D table's projection. */
export const FROZEN = {
  '1600x900': [
    [340.3526184848323, 1259.6473815151676, 22.860000000000014, 189.27781920203574, 1410.722180797964, 695.1399999999999],
    [114.60085500530822, 1745.7529129548273, -416.5903855546048, 15.999999999999993, 1844.3537679601354, 702],
    [115.4164713727225, 1921.056097715084, 16, -73.4561376061472, 2109.9287066939537, 1293.2056361593347],
    [-501.0560977150839, 1304.5835286272775, 16, -689.9287066939536, 1493.4561376061474, 1293.2056361593347],
    [-325.7529129548272, 1305.3991449946918, -416.5903855546048, -424.35376796013543, 1404, 702],
  ],
  '1280x720': [
    [274.1582065491522, 1005.8417934508477, 21.45999999999998, 153.9149989567223, 1126.0850010432778, 556.54],
    [94.47823153483715, 1392.7421143926176, -328.30663340060374, 16, 1471.2203459274547, 562],
    [95.12739558237098, 1532.26913899772, 16, -55.19978299264776, 1682.5963175727386, 1032.551424698246],
    [-432.2691389977198, 1004.8726044176292, 16, -582.5963175727385, 1155.199782992648, 1032.551424698246],
    [-292.74211439261745, 1005.521768465163, -328.30663340060374, -371.2203459274546, 1084, 562],
  ],
} as const satisfies Record<string, readonly Felt[]>;

/** The same corners as points on the screen, from the felt's top left clockwise. */
export const cornersOf = ([farL, farR, farY, nearL, nearR, nearY]: Felt): [number, number][] =>
  [[farL, farY], [farR, farY], [nearR, nearY], [nearL, nearY]];

/** The table points a lying card covers: its top left, top right, bottom right and bottom
 *  left as it is read by someone it faces. */
export function lyingCorners(card: CardPose): Point[] {
  const { x, y, rotation, facing, lift, scale, stretch, texture } = card;
  const w = texture.width * scale * stretch.x / 2, h = texture.height * scale * stretch.y / 2;
  const cos = Math.cos(rotation + facing), sin = Math.sin(rotation + facing);
  return [[-w, -h], [w, -h], [w, h], [-w, h]]
    .map(([a, b]) => ({ x: x + a! * cos - b! * sin, y: y - lift + a! * sin + b! * cos }));
}
