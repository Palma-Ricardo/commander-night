// A point on the table as every client can read it (protocol §10.1). World
// coordinates are viewer-relative (each client lays itself out bottom-left), so a
// ping travels as a seat plus its place in that seat's quadrant: `u` runs from the
// table's vertical center seam (0) to the seat's outer side edge (1), `v` from the
// horizontal center seam (0) to its outer top or bottom edge (1).

import type { Id } from '@night/core';
import type { Point, Rect } from './types';
import type { SeatLayout } from './world';

export interface SeatPoint { seat: Id; u: number; v: number }

const contains = (r: Rect, p: Point): boolean =>
  p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

/** Undefined off the felt: on the rail, beyond it, or in a quadrant with no seat. */
export function worldToSeatPoint(layouts: readonly SeatLayout[], world: Point): SeatPoint | undefined {
  const seat = layouts.find(s => contains(s.quadrant, world));
  if (seat === undefined) return undefined;
  const { quadrant: q, corner } = seat;
  return {
    seat: seat.player.id,
    u: (corner.left ? q.x + q.w - world.x : world.x - q.x) / q.w,
    v: (corner.bottom ? world.y - q.y : q.y + q.h - world.y) / q.h,
  };
}

/** Undefined for a seat that is not at the table. */
export function seatPointToWorld(layouts: readonly SeatLayout[], p: SeatPoint): Point | undefined {
  const seat = layouts.find(s => s.player.id === p.seat);
  if (seat === undefined) return undefined;
  const { quadrant: q, corner } = seat;
  return {
    x: corner.left ? q.x + q.w - p.u * q.w : q.x + p.u * q.w,
    y: corner.bottom ? q.y + p.v * q.h : q.y + q.h - p.v * q.h,
  };
}
