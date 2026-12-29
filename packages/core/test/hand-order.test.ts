import { describe, expect, it } from 'vitest';
import { moveInOrder, orderHand } from '../src/state/hand-order';

const hand = (...ids: string[]) => ids.map(id => ({ id }));
const ids = (cards: { id: string }[]) => cards.map(c => c.id);

describe('orderHand', () => {
  it('is the hand itself while nothing was reordered', () => {
    expect(ids(orderHand(hand('a', 'b', 'c'), []))).toEqual(['a', 'b', 'c']);
  });

  it('puts a drawn card at the right end, wherever the bridge lists it', () => {
    expect(ids(orderHand(hand('new', 'a', 'b', 'c'), ['c', 'a', 'b']))).toEqual(['c', 'a', 'b', 'new']);
  });

  it('skips a card that left the hand', () => {
    expect(ids(orderHand(hand('a', 'c'), ['c', 'b', 'a']))).toEqual(['c', 'a']);
  });

  it('leaves the hand it was given alone', () => {
    const given = hand('a', 'b');
    orderHand(given, ['b', 'a']);
    expect(ids(given)).toEqual(['a', 'b']);
  });
});

describe('moveInOrder', () => {
  const current = ['a', 'b', 'c', 'd'];
  it.each([
    ['the first slot', 'c', 0, ['c', 'a', 'b', 'd']],
    ['the last slot', 'b', 3, ['a', 'c', 'd', 'b']],
    ['a slot to its right', 'a', 2, ['b', 'c', 'a', 'd']],
    ['its own slot', 'b', 1, ['a', 'b', 'c', 'd']],
  ])('moves a card to %s', (_, card, to, want) => {
    expect(moveInOrder(current, card, to)).toEqual(want);
    expect(current).toEqual(['a', 'b', 'c', 'd']);
  });
});
