import { describe, expect, it } from 'vitest';
import type { PlacedActor, Point } from '../src/layout/types';
import { PLACARD_SLIDE, PLACARD_SLIDE_FREE, pilePlace, slideSeats, STACK_CARD_SCALE } from '../src/layout/stack-pile';
import { seatLayouts } from '../src/layout/world';
import { splitStack } from '../src/scene/mirrors';
import { fourSeats } from './helpers';

const pile = (n: number, yaw: number) => Array.from({ length: n }, (_, i) => pilePlace(n, i, yaw));

describe('the stack’s pile on the 3D table', () => {
  it('has every card peek out from under the next, for a viewer on the near side', () => {
    const cards = pile(3, 0);
    expect(cards.map(c => c.y)).toEqual([794, 806, 818]);
    expect(cards.map(c => c.stance.height)).toEqual([0, 3, 6]);
    for (const c of cards) {
      expect(c).toMatchObject({ x: 1258, rotation: 0, scale: 0.62, stance: { yaw: 0, pitch: -Math.PI / 2 } });
    }
  });

  it('is no longer or higher than eight cards', () => {
    const cards = pile(9, 0);
    expect(cards.slice(0, 2).map(c => [c.y, c.stance.height])).toEqual([[734, 0], [734, 0]]);
    expect([cards[8]!.y, cards[8]!.stance.height]).toEqual([818, 21]);
    // Short of the vertical attack lane, which ends at 638.
    expect(cards[0]!.y - 280 * STACK_CARD_SCALE / 2).toBeCloseTo(647.2, 9);
  });

  it('is turned with the viewer', () => {
    pile(3, Math.PI).forEach((c, i) => {
      expect(c.y).toBeCloseTo([842, 830, 818][i]!, 9);
      expect(c.stance.yaw).toBe(Math.PI);
    });
    for (const c of pile(9, Math.PI / 2)) expect(Math.abs(c.y - 818)).toBeLessThan(1e-9);
  });
});

describe('the placards beside the pile', () => {
  const seats = seatLayouts(fourSeats());
  const ends = (by: number) => slideSeats(seats, by).map(({ placard: r }) => [r.x, r.x + r.w]);

  it.each([
    [0, [1082, 1254], [1262, 1434]],
    [PLACARD_SLIDE, [1020, 1192], [1324, 1496]],
    [PLACARD_SLIDE_FREE, [979, 1151], [1365, 1537]],
  ])('are apart by %i on each side', (by, left, right) => {
    expect(ends(by)).toEqual(seats.map(s => (s.corner.left ? left : right)));
    // Nothing but the placards moves, and those only sideways.
    slideSeats(seats, by).forEach((s, i) => {
      expect({ ...s, placard: { ...s.placard, x: seats[i]!.placard.x } }).toEqual(seats[i]);
    });
  });

  it('are clear of a pile that lies straight', () => {
    const half = 200 * STACK_CARD_SCALE / 2;
    for (const [from, to] of ends(PLACARD_SLIDE)) expect(to! <= 1258 - half || from! >= 1258 + half).toBe(true);
  });

  it.each([1, 9])('are clear of a pile of %i turned any way, at a free pose', n => {
    const top = Math.min(...seats.map(s => s.placard.y));
    const bottom = Math.max(...seats.map(s => s.placard.y + s.placard.h));
    let reach = 0;
    for (let deg = 0; deg <= 180; deg++) {
      for (const { x, y, scale, stance } of pile(n, deg * Math.PI / 180)) {
        const cos = Math.cos(stance.yaw), sin = Math.sin(stance.yaw);
        const corners = [[-100, -140], [100, -140], [100, 140], [-100, 140]].map(([u, v]): Point =>
          ({ x: x + scale * (u! * cos + v! * sin), y: y + scale * (v! * cos - u! * sin) }));
        corners.forEach((a, i) => {   // the part of each edge that is in the placards' rows
          const b = corners[(i + 1) % 4]!;
          const at = (row: number): number => a.x + (b.x - a.x) * (row - a.y) / (b.y - a.y);
          const xs = [a, b].filter(c => c.y >= top && c.y <= bottom).map(c => c.x);
          for (const row of [top, bottom]) if ((a.y - row) * (b.y - row) < 0) xs.push(at(row));
          for (const px of xs) reach = Math.max(reach, Math.abs(px - 1258));
        });
      }
    }
    expect(reach).toBeGreaterThan(100);
    expect(reach).toBeLessThan(106.7);
    for (const [from, to] of ends(PLACARD_SLIDE_FREE)) expect(Math.min(Math.abs(from! - 1258), Math.abs(to! - 1258))).toBe(107);
  });
});

describe('splitStack', () => {
  const card = (key: string, zone: 'hand' | 'stack', x: number): [string, PlacedActor] => [key, {
    key, objectId: key, space: 'screen',
    placement: { x, y: 5, rotation: -0.02, scale: 1.1, zone, ownerId: 'p2', faceUp: true, stackEffect: { label: 'MODE', lines: [key] } },
  }];
  const placed = new Map([card('h', 'hand', 1), card('a', 'stack', 2), card('b', 'stack', 3)]);

  it('moves the stack onto the table and keeps its screen places for the mirrors', () => {
    const { primary, mirrors } = splitStack(placed, 0.5);
    expect([...mirrors]).toEqual([...placed].slice(1));
    expect([...primary.keys()]).toEqual(['h', 'a', 'b']);
    expect(primary.get('h')).toBe(placed.get('h'));
    ['a', 'b'].forEach((key, i) => {
      expect(primary.get(key)).toEqual({
        key, objectId: key, space: 'world',
        placement: {
          ...pilePlace(2, i, 0.5), layer: 1,
          zone: 'stack', ownerId: 'p2', faceUp: true, stackEffect: { label: 'MODE', lines: [key] },
        },
      });
    });
  });
});
