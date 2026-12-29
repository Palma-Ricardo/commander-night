// Where a card spot (protocol §10.2) lies on the felt. A spot is a card's center,
// normalized over its seat's *board rectangle*. `u` runs along the rows from the side
// of the seat's zones (library, graveyard…: 0) to the table's vertical center seam
// (1), so it mirrors with the mat: left to right in a left slot, your own included,
// and right to left in a right slot. `v` runs from the seam side (spell rows, 0) to
// the rail side (land rows, 1). The rectangle is hung on the seat's row anchors, so the bridge's default
// grid lands on the rows this table draws.

import type { Id, Spot } from '@night/core';
import type { Point, Rect } from './types';
import type { SeatLayout } from './world';

type Slot = Pick<Spot, 'u' | 'v'>;

/** One row family of the default grid. This and `defaultSlot` mirror the bridge's
 *  `Placement.java`; keep the numbers the same. */
interface GridRow { columns: number; rows: number; firstV: number; stepV: number }
export const SPELLS: GridRow = { columns: 7, rows: 3, firstV: 0.12, stepV: 0.24 };
export const LANDS: GridRow = { columns: 9, rows: 2, firstV: 0.90, stepV: -0.19 };

const TAKEN_U = 0.05;
const TAKEN_V = 0.08;
const CASCADE = 0.02;

export function slot(row: GridRow, index: number): Slot {
  return {
    u: (index % row.columns + 0.5) / row.columns,
    v: row.firstV + row.stepV * Math.floor(index / row.columns),
  };
}

/** The first free slot; on a full grid, a cascade over it. */
export function defaultSlot(row: GridRow, taken: readonly Slot[]): Slot {
  const capacity = row.columns * row.rows;
  for (let i = 0; i < capacity; i++) {
    const s = slot(row, i);
    if (!taken.some(t => Math.abs(t.u - s.u) < TAKEN_U && Math.abs(t.v - s.v) < TAKEN_V)) return s;
  }
  const under = slot(row, taken.length % capacity);
  const shift = CASCADE * (1 + Math.floor(taken.length / capacity));
  return { u: clamp(under.u + shift, 0, 1), v: clamp(under.v + shift, 0, 1) };
}

/** The battlefield area of a seat's quadrant, clear of its nameplate and zones. */
export function boardRect(seat: SeatLayout): Rect {
  const h = Math.abs(seat.landRowY - seat.boardTopY) / (LANDS.firstV - SPELLS.firstV);
  const seamY = seat.boardTopY - seat.out * SPELLS.firstV * h;
  return { x: seat.columns.x, y: Math.min(seamY, seamY + seat.out * h), w: seat.columns.w, h };
}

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

/** `p` moved just enough that a card reaching `half` from its center stays inside. */
export function clampToQuadrant(q: Rect, p: Point, half: { w: number; h: number }): Point {
  return { x: clamp(p.x, q.x + half.w, q.x + q.w - half.w), y: clamp(p.y, q.y + half.h, q.y + q.h - half.h) };
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi);
}
