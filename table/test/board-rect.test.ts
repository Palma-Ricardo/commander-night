// Card spots on the felt (protocol §10.2): a spot is a card's center over its
// seat's board rectangle, the same place on that player's mat for every viewer.

import { spotOf } from '@night/core/state/grid';
import { describe, expect, it } from 'vitest';
import {
  boardRect, defaultSpot, spotToWorld, worldToSpot,
} from '../src/layout/board-rect';
import { CELL_H, seatLayouts, WORLD, type SeatLayout } from '../src/layout/world';
import { cellSpot, fourSeats } from './helpers';

const viewedBy = (playerId: string): SeatLayout[] => {
  const state = fourSeats();
  return seatLayouts({ ...state, me: { ...state.me, playerId } });
};
const seats = viewedBy('p1');
const PLAYERS = ['p1', 'p2', 'p3', 'p4'];

describe('spotToWorld / worldToSpot', () => {
  it.each(PLAYERS)('round-trips inside the board of %s', seat => {
    const r = boardRect(seats.find(s => s.player.id === seat)!);
    for (const [fx, fy] of [[0.1, 0.2], [0.5, 0.5], [0.93, 0.71]] as const) {
      const world = { x: r.x + fx * r.w, y: r.y + fy * r.h };
      const back = spotToWorld(seats, { seat, ...worldToSpot(seats, seat, world) })!;
      expect(back.x).toBeCloseTo(world.x, 6);
      expect(back.y).toBeCloseTo(world.y, 6);
    }
  });

  it.each(PLAYERS)('the same spot is the same place on the mat of %s for every viewer', seat => {
    const spot = { seat, u: 0.2, v: 0.12 };
    const offsets = PLAYERS.map(viewer => {
      const view = viewedBy(viewer);
      const mat = view.find(s => s.player.id === seat)!;
      const r = boardRect(mat);
      const p = spotToWorld(view, spot)!;
      const seamY = mat.corner.bottom ? r.y : r.y + r.h;
      return {
        left: mat.corner.left,
        toCenterSeam: Math.abs(p.x - WORLD.w / 2),
        toZones: Math.abs(p.x - mat.piles.library.x),
        fromSeam: Math.abs(p.y - seamY),
      };
    });
    expect(new Set(offsets.map(o => o.left)).size).toBe(2);   // shown in a left slot and in a right one
    for (const o of offsets) {
      expect(o.toCenterSeam).toBeCloseTo(offsets[0]!.toCenterSeam, 6);
      expect(o.toZones).toBeCloseTo(offsets[0]!.toZones, 6);
      expect(o.toZones).toBeLessThan(o.toCenterSeam);         // u = 0.2 is near the zones
      expect(o.fromSeam).toBeCloseTo(offsets[0]!.fromSeam, 6);
      expect(o.fromSeam).toBeGreaterThan(0);
    }
  });

  it('clamps a point off the board to its edge', () => {
    const r = boardRect(seats[0]!);
    expect(worldToSpot(seats, 'p1', { x: r.x - 500, y: r.y - 500 })).toEqual({ u: 0, v: 0 });
    expect(worldToSpot(seats, 'p1', { x: r.x + r.w + 500, y: r.y + r.h + 500 })).toEqual({ u: 1, v: 1 });
  });

  it('is nowhere for a seat that is not at the table', () => {
    expect(spotToWorld(seats, { seat: 'gone', u: 0.5, v: 0.5 })).toBeUndefined();
  });
});

describe('boardRect', () => {
  it.each(PLAYERS)('sits in the quadrant of %s, clear of the nameplate and the zones', id => {
    const seat = seats.find(s => s.player.id === id)!;
    const r = boardRect(seat);
    const { quadrant: q, nameplate: n } = seat;
    expect(r.x).toBeGreaterThanOrEqual(q.x);
    expect(r.x + r.w).toBeLessThanOrEqual(q.x + q.w);
    expect(r.y).toBeGreaterThanOrEqual(q.y);
    expect(r.y + r.h).toBeLessThanOrEqual(q.y + q.h);
    expect(seat.corner.bottom ? r.y + r.h <= n.y : r.y >= n.y + n.h).toBe(true);
    for (const pile of Object.values(seat.piles)) {
      expect(pile.x > r.x && pile.x < r.x + r.w).toBe(false);
    }
  });

  it.each(PLAYERS)('has the first spells of %s at the gap and the first lands at the rail', id => {
    const seat = seats.find(s => s.player.id === id)!, r = boardRect(seat);
    const [gapEdge, railEdge] = seat.corner.bottom ? [r.y, r.y + r.h] : [r.y + r.h, r.y];
    const y = (lands: boolean): number => spotToWorld(seats, { seat: id, ...cellSpot(0, lands) })!.y;
    expect(y(false)).toBeCloseTo(gapEdge + seat.out * CELL_H / 2, 6);
    expect(y(true)).toBeCloseTo(railEdge - seat.out * CELL_H / 2, 6);
  });
});

describe('the default spot', () => {
  it('is the first cell whose tiles no card lies on', () => {
    expect(defaultSpot(false, 0, [])).toEqual(spotOf(0, 0));
    expect(defaultSpot(false, 2, [spotOf(0, 0), spotOf(10, 0)])).toEqual(spotOf(5, 0));
    expect(defaultSpot(false, 1, [spotOf(4, 3)])).toEqual(spotOf(10, 0));
    expect(defaultSpot(false, 1, [spotOf(5, 3)])).toEqual(spotOf(0, 0));
    expect(defaultSpot(false, 1, [spotOf(4, 4)])).toEqual(spotOf(0, 0));
  });

  it('is over the others, a tile further each round, when every cell is taken', () => {
    for (const [lands, capacity, over] of [[true, 32, spotOf(1, 28)], [false, 96, spotOf(1, 1)]] as const) {
      const full = Array.from({ length: capacity }, (_, i) => cellSpot(i, lands));
      expect(defaultSpot(lands, capacity - 1, full.slice(0, -1))).toEqual(full.at(-1));
      expect(defaultSpot(lands, capacity, full)).toEqual(over);
    }
    // Ten cards astride the land cells leave none free.
    const astride = Array.from({ length: 10 }, (_, n) => spotOf(3 + 8 * n, 26));
    expect(defaultSpot(true, 3, astride)).toEqual(spotOf(16, 28));
  });

  it('is never exactly where another card lies while a spot is left', () => {
    // A card left a full board after one was laid over it: the count is as it was then.
    const spells = [spotOf(1, 1), ...Array.from({ length: 95 }, (_, i) => cellSpot(i + 1))];
    expect(defaultSpot(false, 96, spells)).toEqual(spotOf(6, 1));

    // Shifted, the 16th land cell is clamped back to where it was.
    const lands: { u: number; v: number }[] = [];
    for (let n = 0; n < 48; n++) lands.push(defaultSpot(true, n, lands));
    expect(cellSpot(47, true)).toEqual(cellSpot(15, true));
    expect(lands[47]).toEqual(spotOf(1, 25));

    const all = Array.from({ length: 76 * 29 }, (_, n) => spotOf(n % 76, Math.floor(n / 76)));
    expect(defaultSpot(true, 40, all)).toEqual(spotOf(75, 28));
  });
});
