// Seat colors (E2 design §6.3): keyed by seat order, so every viewer agrees.

import { describe, expect, it } from 'vitest';
import type { GameState } from '../src/protocol/protocol';
import { SEAT_COLORS, seatColor, seatColorNumber } from '../src/state/seat-colors';

const table = (me: string, ids: string[]) =>
  ({ me: { playerId: me }, players: ids.map(id => ({ id })) }) as unknown as GameState;

describe('seatColor', () => {
  const ids = ['p1', 'p2', 'p3', 'p4'];

  it('gives red, yellow, blue, white in players order, whichever seat is me', () => {
    for (const me of ids) {
      expect(ids.map(id => seatColor(table(me, ids), id)))
        .toEqual(['#e5484d', '#f5d90a', '#3e8ef7', '#f2f2f2']);
    }
  });

  it('wraps past the fourth seat', () => {
    expect(seatColor(table('p1', [...ids, 'p5']), 'p5')).toBe(SEAT_COLORS[0]);
  });

  it('gives an unknown id the last color', () => {
    expect(seatColor(table('p1', ids), 'nobody')).toBe('#f2f2f2');
  });
});

describe('seatColorNumber', () => {
  it('is the same color as a number', () => {
    const s = table('p1', ['p1', 'p2']);
    expect(seatColorNumber(s, 'p1')).toBe(0xe5484d);
    expect(seatColorNumber(s, 'nobody')).toBe(0xf2f2f2);
  });
});
