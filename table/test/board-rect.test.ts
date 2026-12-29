// Card spots on the felt (protocol §10.2): a spot is a card's center over its
// seat's board rectangle, the same place on that player's mat for every viewer.

import { describe, expect, it } from 'vitest';
import {
  boardRect, clampToQuadrant, defaultSlot, LANDS, slot, SPELLS, spotToWorld, worldToSpot,
} from '../src/layout/board-rect';
import { seatLayouts, WORLD, type SeatLayout } from '../src/layout/world';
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

  it.each(PLAYERS)('puts the first grid rows on the spell and land rows of %s', id => {
    const seat = seats.find(s => s.player.id === id)!;
    expect(spotToWorld(seats, { seat: id, ...slot(SPELLS, 0) })!.y).toBeCloseTo(seat.boardTopY, 6);
    expect(spotToWorld(seats, { seat: id, ...slot(LANDS, 0) })!.y).toBeCloseTo(seat.landRowY, 6);
  });
});

describe('the default grid (the bridge\'s Placement)', () => {
  it('counts along a row, then to the next', () => {
    expect(slot(SPELLS, 6)).toEqual({ u: 6.5 / 7, v: 0.12 });
    expect(slot(SPELLS, 7).u).toBeCloseTo(0.5 / 7);
    expect(slot(SPELLS, 7).v).toBeCloseTo(0.36);
    expect(slot(LANDS, 9).v).toBeCloseTo(0.71);
  });

  it('takes the first free slot, and cascades over a full grid', () => {
    expect(defaultSlot(SPELLS, [slot(SPELLS, 0), slot(SPELLS, 2)])).toEqual(slot(SPELLS, 1));
    const full = Array.from({ length: 18 }, (_, i) => slot(LANDS, i));
    const over = defaultSlot(LANDS, full);
    expect(over.u).toBeCloseTo(slot(LANDS, 0).u + 0.04);
    expect(over.v).toBeCloseTo(slot(LANDS, 0).v + 0.04);
  });
});

it('clampToQuadrant keeps the whole card on its mat', () => {
  const q = seats[0]!.quadrant;
  const half = { w: 60, h: 50 };
  expect(clampToQuadrant(q, { x: q.x, y: q.y }, half)).toEqual({ x: q.x + 60, y: q.y + 50 });
  expect(clampToQuadrant(q, { x: q.x + q.w, y: q.y + q.h }, half))
    .toEqual({ x: q.x + q.w - 60, y: q.y + q.h - 50 });
  const inside = { x: q.x + 300, y: q.y + 300 };
  expect(clampToQuadrant(q, inside, half)).toEqual(inside);
});
