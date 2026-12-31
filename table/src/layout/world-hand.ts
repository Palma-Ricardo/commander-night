// My hand on the 3D table: a fan of cards that floats at my own edge, below the placemat. It
// is the row at the bottom of the screen, drawn a second time, so a card's place here comes
// from its place there. Pixi-free, like the rest of the layout.

import type { CameraPose } from '../camera/pose';
import type { Stance } from '../camera/stance';
import { handBandHeight, type HandFan } from './screen';
import type { Size, Transform } from './types';
import { WORLD, type SeatLayout } from './world';

/** `z` is as far out as keeps the fan's top within the hand band at every preset view.
 *  `height` is that of the cards' centers. High enough that no corner dips into the table,
 *  however the fan is tilted: over its rim they are all well above it, and one that comes
 *  down to the felt's height, in a full fan standing up, is out past the rim. */
export const WORLD_HAND = { z: WORLD.h + 100, height: 75, scale: 0.45 } as const;
/** How far the fan may stand up, in degrees from flat. */
export const HAND_TILT = { min: 6, max: 75 } as const;

const RAD = Math.PI / 180;

/** The fan's angle from flat, in radians, for a camera: square to one on my side, within
 *  limits. For one across the table it stands up, and shows its backs. */
export function handTilt(camera: Pick<CameraPose, 'yaw' | 'pitch'>): number {
  const min = HAND_TILT.min * RAD, max = HAND_TILT.max * RAD;
  const square = Math.min(max, Math.max(min, Math.PI / 2 + camera.pitch));
  return square + (max - square) * Math.max(0, -Math.cos(camera.yaw));
}

const matCenter = ({ mat }: SeatLayout): number => mat.x + mat.w / 2;
const rowCenter = ({ run }: HandFan): number => run.left + run.width / 2;

/** A row card's place in the world fan under `seat`. */
export function worldHandPlace(
  row: Transform, fan: HandFan, viewport: Size, seat: SeatLayout, tilt: number,
): Transform & { stance: Stance } {
  const k = WORLD_HAND.scale / row.scale;
  const down = (row.y - (viewport.h - handBandHeight(viewport) / 2)) * k;   // in the fan's own plane
  return {
    x: matCenter(seat) + (row.x - rowCenter(fan)) * k,
    y: WORLD_HAND.z + down * Math.cos(tilt),
    rotation: row.rotation,
    scale: WORLD_HAND.scale,
    stance: { height: WORLD_HAND.height - down * Math.sin(tilt), yaw: 0, pitch: tilt - Math.PI / 2 },
  };
}

/** Where in the row a card at `x` in the fan would be: the inverse. */
export function rowXOf(x: number, rowScale: number, fan: HandFan, seat: SeatLayout): number {
  return rowCenter(fan) + (x - matCenter(seat)) * rowScale / WORLD_HAND.scale;
}
