// The stack on the 3D table: a pile of cards lying at its center, turned to whoever is
// looking. Pixi-free, like the rest of the layout. The pile beside the hand is screen.ts's.

import { LYING, type Stance } from '../camera/stance';
import type { Transform } from './types';
import { MIDDLE, type SeatLayout } from './world';

export { STACK_SPAN_MAX } from './world';

export const STACK_CARD_SCALE = 0.62;    // the battlefield's scale: 124 × 173.6
export const STACK_PEEK = 12;            // of each buried card, table units: about its name line
export const STACK_ITEM_HEIGHT = 3;
export const STACK_PILE_DEPTH = 7;       // deeper items share the last place, as STACK_DEPTH_CAP does on the screen

/** Item `i` of `n`, 0 at the bottom, for a camera turned by `yaw`. A buried card peeks out
 *  past the far edge of the one on it, along the table's own y: from the side it does not
 *  peek at all, rather than reach over a placard. */
export function pilePlace(n: number, i: number, yaw: number): Transform & { stance: Stance } {
  const depth = Math.min(n - 1 - i, STACK_PILE_DEPTH);
  return {
    x: MIDDLE.x,
    y: MIDDLE.y - STACK_PEEK * depth * Math.cos(yaw),
    rotation: 0,
    scale: STACK_CARD_SCALE,
    stance: {
      ...LYING, yaw,
      height: STACK_ITEM_HEIGHT * (Math.min(n, STACK_PILE_DEPTH + 1) - 1 - depth),
    },
  };
}

export const PLACARD_SLIDE = 62;         // each side: half a pile card, so the 4-unit gap stays
export const PLACARD_SLIDE_FREE = 103;   // each side at a free pose: a turned card reaches 106.6 from the center
export const PLACARD_SLIDE_MS = 240;

/** The seats with their placards moved `by` units away from the center line. */
export function slideSeats(seats: readonly SeatLayout[], by: number): SeatLayout[] {
  return seats.map(seat => {
    const x = seat.placard.x + (seat.corner.left ? -by : by);
    return { ...seat, placard: { ...seat.placard, x } };
  });
}
