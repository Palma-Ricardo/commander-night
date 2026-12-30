import { describe, expect, it } from 'vitest';
import type { PlacedActor } from '../src/layout/types';
import { pilePlace, STACK_CARD_SCALE } from '../src/layout/stack-pile';
import { splitStack } from '../src/scene/mirrors';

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
