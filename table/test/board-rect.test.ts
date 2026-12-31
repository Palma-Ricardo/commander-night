// Card spots on the felt (protocol §10.2): a spot is a card's center over its
// seat's board rectangle, the same place on that player's mat for every viewer.

import { describe, expect, it } from 'vitest';
import {
  boardRect, defaultSlot, slot, spotToWorld, worldToSpot,
} from '../src/layout/board-rect';
import { CELL_H, seatLayouts, WORLD, type SeatLayout } from '../src/layout/world';
import { fourSeats } from './helpers';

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
    const y = (lands: boolean): number => spotToWorld(seats, { seat: id, ...slot(lands, 0) })!.y;
    expect(y(false)).toBeCloseTo(gapEdge + seat.out * CELL_H / 2, 6);
    expect(y(true)).toBeCloseTo(railEdge - seat.out * CELL_H / 2, 6);
  });
});

describe('the default grid', () => {
  it('counts along a row, then to the next: from the gap, and lands from the rail', () => {
    expect(slot(false, 0)).toEqual({ u: 0.5 / 16, v: 0.5 / 8 });
    expect(slot(false, 15)).toEqual({ u: 15.5 / 16, v: 0.5 / 8 });
    expect(slot(false, 16)).toEqual({ u: 0.5 / 16, v: 1.5 / 8 });
    expect(slot(true, 1)).toEqual({ u: 1.5 / 16, v: 7.5 / 8 });
    expect(slot(true, 16)).toEqual({ u: 0.5 / 16, v: 6.5 / 8 });
  });

  it('takes the first free slot, and cascades over a full grid', () => {
    expect(defaultSlot(false, [slot(false, 0), slot(false, 2)])).toEqual(slot(false, 1));
    for (const [lands, capacity] of [[true, 32], [false, 96]] as const) {
      const full = Array.from({ length: capacity }, (_, i) => slot(lands, i));
      expect(defaultSlot(lands, full.slice(0, -1))).toEqual(full.at(-1));
      const over = defaultSlot(lands, full);
      expect(over.u).toBeCloseTo(slot(lands, 0).u + 0.04);
      expect(over.v).toBeCloseTo(slot(lands, 0).v + 0.04);
    }
  });
});
