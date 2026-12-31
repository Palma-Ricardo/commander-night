// Where a card spot (protocol §10.2) lies on the felt. A spot is a card's center,
// normalized over its seat's *board rectangle*. `u` runs along the rows from the side
// of the seat's zones (library, graveyard…: 0) to the table's vertical center seam
// (1), so it mirrors with the mat: left to right in a left slot, your own included,
// and right to left in a right slot. `v` runs from the gap at the table's center (spell
// rows, 0) to the rail side (land rows, 1).

import type { Id, Spot } from '@night/core';
import type { Point, Rect } from './types';
import { BOARD_COLS, BOARD_ROWS, type SeatLayout } from './world';

type Slot = Pick<Spot, 'u' | 'v'>;

// Until the bridge deals cards out by these cells, its own default grid (`Placement.java`) is
// coarser than this one, which places only the cards that have no spot.

/** Of the board's rows, how many at the rail are for lands. The others are for the rest. */
const LAND_ROWS = 2;
/** Closer to a slot than this, a card is on it. */
const TAKEN_U = 0.05;
const TAKEN_V = 0.08;
const CASCADE = 0.02;

/** The middle of a cell of the default grid. Lands fill it row by row from the rail, and
 *  everything else from the gap. */
export function slot(lands: boolean, index: number): Slot {
  const row = Math.floor(index / BOARD_COLS) + 0.5;
  return { u: (index % BOARD_COLS + 0.5) / BOARD_COLS, v: (lands ? BOARD_ROWS - row : row) / BOARD_ROWS };
}

/** The first free slot; on a full grid, a cascade over it. */
export function defaultSlot(lands: boolean, taken: readonly Slot[]): Slot {
  const capacity = BOARD_COLS * (lands ? LAND_ROWS : BOARD_ROWS - LAND_ROWS);
  for (let i = 0; i < capacity; i++) {
    const s = slot(lands, i);
    if (!taken.some(t => Math.abs(t.u - s.u) < TAKEN_U && Math.abs(t.v - s.v) < TAKEN_V)) return s;
  }
  const under = slot(lands, taken.length % capacity);
  const shift = CASCADE * (1 + Math.floor(taken.length / capacity));
  return { u: clamp(under.u + shift, 0, 1), v: clamp(under.v + shift, 0, 1) };
}

/** The battlefield area of a seat's quadrant, clear of its nameplate and zones. */
export const boardRect = (seat: SeatLayout): Rect => seat.board;

/** Undefined for a seat that is not at the table. */
export function spotToWorld(seats: readonly SeatLayout[], spot: Spot): Point | undefined {
  const seat = seats.find(s => s.player.id === spot.seat);
  if (seat === undefined) return undefined;
  const r = boardRect(seat);
  return {
    x: seat.corner.left ? r.x + spot.u * r.w : r.x + r.w - spot.u * r.w,
    y: seat.corner.bottom ? r.y + spot.v * r.h : r.y + r.h - spot.v * r.h,
  };
}

/** The nearest spot on the board of `seat`, which must be at the table. */
export function worldToSpot(seats: readonly SeatLayout[], seat: Id, world: Point): Slot {
  const layout = seats.find(s => s.player.id === seat)!;
  const r = boardRect(layout);
  return {
    u: clamp((layout.corner.left ? world.x - r.x : r.x + r.w - world.x) / r.w, 0, 1),
    v: clamp((layout.corner.bottom ? world.y - r.y : r.y + r.h - world.y) / r.h, 0, 1),
  };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi);
}
