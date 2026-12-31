// Where a card spot (protocol §10.2) lies on the felt. A spot is a card's center,
// normalized over its seat's *board rectangle*. `u` runs along the rows from the side
// of the seat's zones (library, graveyard…: 0) to the table's vertical center seam
// (1), so it mirrors with the mat: left to right in a left slot, your own included,
// and right to left in a right slot. `v` runs from the gap at the table's center (spell
// rows, 0) to the rail side (land rows, 1).

import type { Id, Spot } from '@night/core';
import { cellOf, defaultCell, defaultCells, GRID, snap, spotOf } from '@night/core/state/grid';
import type { Point, Rect } from './types';
import type { SeatLayout } from './world';

type OnBoard = Pick<Spot, 'u' | 'v'>;

/** Whether two cards' cells share a tile. */
function overlap(a: OnBoard, b: OnBoard): boolean {
  const p = cellOf(a.u, a.v), q = cellOf(b.u, b.v);
  return Math.abs(p.i - q.i) < GRID.cellCols && Math.abs(p.j - q.j) < GRID.cellRows;
}

/** Where a card without a spot goes, as the bridge has it (`Placement.java`): the first free
 *  cell for its kind, or over the others when there is none, but not exactly where one lies while
 *  a spot is left. `down` is how many of its kind lie on the board already, and `taken` the
 *  spots of all its seat's cards.
 *
 *  The bridge lays out every real table, so this copy of its search serves only cards it gives no
 *  spot, like a curse on a player, and tables no bridge laid out, as in tests. The two are not
 *  tested against each other: of the search, `grid.json` pins `defaultCell` alone. */
export function defaultSpot(lands: boolean, down: number, taken: readonly OnBoard[]): OnBoard {
  const capacity = defaultCells(lands);
  for (let n = 0; n < capacity; n++) {
    const { i, j } = defaultCell(n, lands);
    const spot = spotOf(i, j);
    if (!taken.some(t => overlap(t, spot))) return spot;
  }
  // Cards that were moved can cover every cell before there is one for each.
  const over = (n: number): OnBoard => {
    const { i, j } = defaultCell(n, lands);
    return spotOf(i, j);
  };
  let n = down < capacity ? down + capacity : down;
  const last = capacity * (GRID.cols - GRID.cellCols + 1) - 1;   // by this round every cell is in the last column
  while (n < last && taken.some(t => t.u === over(n).u && t.v === over(n).v)) n++;
  return over(n);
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

/** The place on the board of `seat`, which must be at the table, nearest to a table point. It
 *  need not be on the grid: `snap` puts it there. */
export function worldToSpot(seats: readonly SeatLayout[], seat: Id, world: Point): OnBoard {
  const layout = seats.find(s => s.player.id === seat)!;
  const r = boardRect(layout);
  return {
    u: clamp((layout.corner.left ? world.x - r.x : r.x + r.w - world.x) / r.w, 0, 1),
    v: clamp((layout.corner.bottom ? world.y - r.y : r.y + r.h - world.y) / r.h, 0, 1),
  };
}

const FIRST = snap(0, 0), LAST = snap(1, 1);

/** The nearest place to a spot where a card is whole on the board: within the grid's corners,
 *  on the grid or between. */
export const wholeOnBoard = ({ u, v }: OnBoard): OnBoard =>
  ({ u: clamp(u, FIRST.u, LAST.u), v: clamp(v, FIRST.v, LAST.v) });

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi);
}
