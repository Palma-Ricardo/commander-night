// The stack on the 3D table: cards lying in a row along the gap at its center, over each
// other. Its orientation is fixed on the table, and which way each card faces is facing.ts's.
// Pixi-free, like the rest of the layout. The pile beside the hand is screen.ts's.

import { LYING, type Stance } from '../camera/stance';
import type { Transform } from './types';
import { CARD_W, MIDDLE, STACK_SPAN_MAX, type SeatLayout } from './world';

export { STACK_SPAN_MAX };

export const STACK_CARD_SCALE = 0.62;    // the battlefield's scale: CARD_W × 173.6
export const STACK_STEP = 44;            // from each card to the next, table units, while the row has room
export const STACK_ITEM_HEIGHT = 3;      // from each card to the next, while the row is not at its highest
const STACK_HEIGHT_MAX = 21;             // of the top card: higher, it would lean over a placard

/** From each card of a row of `n` to the next: less when it would be too wide. */
const stepOf = (n: number): number => (n > 1 ? Math.min(STACK_STEP, (STACK_SPAN_MAX - CARD_W) / (n - 1)) : 0);

/** The same going up. */
const riseOf = (n: number): number => (n > 1 ? Math.min(STACK_ITEM_HEIGHT, STACK_HEIGHT_MAX / (n - 1)) : 0);

/** How wide a row of `n` is; 0 for no stack. */
export function stackSpan(n: number): number {
  return n === 0 ? 0 : CARD_W + (n - 1) * stepOf(n);
}

/** Item `i` of `n`, 0 the oldest: on the left as the near side sees it, with each newer one
 *  to the right of it and on top. */
export function pilePlace(n: number, i: number): Transform & { stance: Stance } {
  return {
    x: MIDDLE.x + (i - (n - 1) / 2) * stepOf(n),
    y: MIDDLE.y,
    rotation: 0,
    scale: STACK_CARD_SCALE,
    stance: { ...LYING, height: riseOf(n) * i },
  };
}

export const PLACARD_SLIDE_MS = 240;

/** The seats with their placards moved `by` units away from the center line. */
export function slideSeats(seats: readonly SeatLayout[], by: number): SeatLayout[] {
  return seats.map(seat => {
    const x = seat.placard.x + (seat.corner.left ? -by : by);
    return { ...seat, placard: { ...seat.placard, x } };
  });
}
