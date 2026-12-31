import { describe, expect, it } from 'vitest';
import type { PlacedActor } from '../src/layout/types';
import {
  pilePlace, slideSeats, STACK_CARD_SCALE, STACK_SPAN_MAX, STACK_STEP, stackSpan,
} from '../src/layout/stack-pile';
import { CARD_W, combatStrip, MIDDLE, PLACARD, PLACARD_GAP, seatLayouts } from '../src/layout/world';
import { splitStack } from '../src/scene/mirrors';
import { fourSeats } from './helpers';

const row = (n: number) => Array.from({ length: n }, (_, i) => pilePlace(n, i));

describe('the stack’s row on the 3D table', () => {
  it.each([
    [1, [0]],
    [3, [-44, 0, 44]],
    [9, [-176, -132, -88, -44, 0, 44, 88, 132, 176]],
  ])('lays %i in a line around the middle, the oldest on the left', (n, xs) => {
    expect(row(n).map(c => c.x - MIDDLE.x)).toEqual(xs);
    expect(stackSpan(n)).toBe(xs.at(-1)! - xs[0]! + CARD_W);
  });

  it('closes up to four cards’ width when it would be wider, and no two share a place', () => {
    const cards = row(30);
    expect(STACK_SPAN_MAX).toBe(4 * CARD_W);
    expect(cards[0]!.x - CARD_W / 2).toBeCloseTo(MIDDLE.x - STACK_SPAN_MAX / 2, 9);
    expect(cards[29]!.x + CARD_W / 2).toBeCloseTo(MIDDLE.x + STACK_SPAN_MAX / 2, 9);
    const steps = cards.slice(1).map((c, i) => c.x - cards[i]!.x);
    for (const step of steps) expect(step).toBeCloseTo((STACK_SPAN_MAX - CARD_W) / 29, 9);
    expect([9, 10, 30].map(stackSpan)).toEqual([8 * STACK_STEP + CARD_W, STACK_SPAN_MAX, STACK_SPAN_MAX]);
  });

  it('has each card on the one before it, flat and with no turn of its own', () => {
    const cards = row(30);
    cards.forEach((c, i) => {
      expect(c).toMatchObject({ y: MIDDLE.y, rotation: 0, scale: STACK_CARD_SCALE, stance: { yaw: 0, pitch: -Math.PI / 2 } });
      expect(c.stance.height).toBeCloseTo(i * 21 / 29, 9);
    });
  });

  it('is never more than 21 units high, and climbs by 3 while it has room', () => {
    for (let n = 1; n <= 40; n++) {
      const heights = row(n).map(c => c.stance.height);
      expect(heights[0]).toBe(0);
      expect(heights.at(-1)).toBeCloseTo(Math.min(3 * (n - 1), 21), 9);
      heights.slice(1).forEach((h, i) => expect(h).toBeGreaterThan(heights[i]!));
    }
  });

  it('takes no room when there is no stack', () => {
    expect(stackSpan(0)).toBe(0);
  });
});

describe('the placards beside the row', () => {
  const seats = seatLayouts(fourSeats());

  it.each([0, stackSpan(1) / 2, STACK_SPAN_MAX / 2])('are apart by %d on each side', by => {
    for (const [i, s] of slideSeats(seats, by).entries()) {
      const { x, w } = s.placard;
      expect(s.corner.left ? MIDDLE.x - x - w : x - MIDDLE.x).toBe(PLACARD_GAP / 2 + by);
      expect({ ...s, placard: { ...s.placard, x: seats[i]!.placard.x } }).toEqual(seats[i]);
    }
  });

  it('are clear of it by half their gap, and of the fighters, however many items it has', () => {
    for (let n = 1; n <= 40; n++) {
      const cards = row(n);
      const left = cards[0]!.x - CARD_W / 2, right = cards.at(-1)!.x + CARD_W / 2;
      for (const seat of slideSeats(seats, stackSpan(n) / 2)) {
        const { placard: { x, w }, corner } = seat;
        expect(w).toBe(PLACARD.w);
        expect(corner.left ? left - x - w : x - right).toBeCloseTo(PLACARD_GAP / 2, 9);
        const strip = combatStrip(seat);
        expect(corner.left ? x - strip.x - strip.w : strip.x - x - w).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe('splitStack', () => {
  const card = (key: string, zone: 'hand' | 'stack', x: number): [string, PlacedActor] => [key, {
    key, objectId: key, space: 'screen',
    placement: { x, y: 5, rotation: -0.02, scale: 1.1, zone, ownerId: 'p2', faceUp: true, stackEffect: { label: 'MODE', lines: [key] } },
  }];
  const placed = new Map([card('h', 'hand', 1), card('a', 'stack', 2), card('b', 'stack', 3)]);

  it('moves the stack onto the table and keeps its screen places for the mirrors', () => {
    const { primary, mirrors } = splitStack(placed);
    expect([...mirrors]).toEqual([...placed].slice(1));
    expect([...primary.keys()]).toEqual(['h', 'a', 'b']);
    expect(primary.get('h')).toBe(placed.get('h'));
    ['a', 'b'].forEach((key, i) => {
      expect(primary.get(key)).toEqual({
        key, objectId: key, space: 'world',
        placement: {
          ...pilePlace(2, i), layer: 1,
          zone: 'stack', ownerId: 'p2', faceUp: true, stackEffect: { label: 'MODE', lines: [key] },
        },
      });
    });
  });
});
