// Ping points (protocol §10.1): each client lays the table out with itself
// bottom-left, so a point travels as {seat, u, v} and must name the same spot in
// front of that seat for every viewer.

import { describe, expect, it } from 'vitest';
import { seatPointToWorld, worldToSeatPoint } from '../src/layout/seat-point';
import { RAIL, seatLayouts, WORLD } from '../src/layout/world';
import { rectContains } from '../src/scene/interaction';
import { fourSeats } from './helpers';

const SEATS = ['p1', 'p2', 'p3', 'p4'];
const seen = (me: string) => {
  const state = fourSeats();
  return seatLayouts({ ...state, me: { ...state.me, playerId: me } });
};
const layoutOf = (me: string, seat: string) => seen(me).find(l => l.player.id === seat)!;
const CENTER = { x: WORLD.w / 2, y: WORLD.h / 2 };

describe('seat points', () => {
  it.each(SEATS)('round-trip a world point in the quadrant of %s', id => {
    const layouts = seen('p1');
    const q = layoutOf('p1', id).quadrant;
    for (const [fx, fy] of [[0.001, 0.001], [0.2, 0.7], [0.5, 0.5], [0.999, 0.999]] as const) {
      const p = { x: q.x + q.w * fx, y: q.y + q.h * fy };
      const sp = worldToSeatPoint(layouts, p)!;
      expect(sp.seat).toBe(id);
      for (const n of [sp.u, sp.v]) {
        expect(n).toBeGreaterThanOrEqual(0);
        expect(n).toBeLessThanOrEqual(1);
      }
      const back = seatPointToWorld(layouts, sp)!;
      expect(Math.abs(back.x - p.x)).toBeLessThan(1e-6);
      expect(Math.abs(back.y - p.y)).toBeLessThan(1e-6);
    }
  });

  it.each(SEATS)('put a point of %s at the same distance from the seams for every viewer', seat => {
    const sp = { seat, u: 0.3, v: 0.8 };
    for (const me of SEATS) {
      const p = seatPointToWorld(seen(me), sp)!;
      const q = layoutOf(me, seat).quadrant;
      expect(rectContains(q, p)).toBe(true);
      expect(Math.abs(p.x - CENTER.x)).toBeCloseTo(0.3 * q.w, 6);
      expect(Math.abs(p.y - CENTER.y)).toBeCloseTo(0.8 * q.h, 6);
    }
  });

  it('run from 0 at the center seams to 1 at the outer edge', () => {
    for (const { player, quadrant: q, corner } of seen('p1')) {
      expect(seatPointToWorld(seen('p1'), { seat: player.id, u: 0, v: 0 })).toEqual(CENTER);
      expect(seatPointToWorld(seen('p1'), { seat: player.id, u: 1, v: 1 })).toEqual({
        x: corner.left ? q.x : q.x + q.w, y: corner.bottom ? q.y + q.h : q.y,
      });
    }
  });

  it('are undefined off the felt and for a seat that is not at the table', () => {
    const layouts = seen('p1');
    for (const p of [{ x: RAIL / 2, y: CENTER.y }, { x: CENTER.x, y: WORLD.h - RAIL / 2 }, { x: -500, y: 9000 }]) {
      expect(worldToSeatPoint(layouts, p)).toBeUndefined();
    }
    expect(seatPointToWorld(layouts, { seat: 'nobody', u: 0.5, v: 0.5 })).toBeUndefined();
  });
});
