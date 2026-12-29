// The order you keep your hand in: local to this client, never sent.

import type { Id } from '../protocol/protocol';

/** The hand with the cards named in `order` first, in that order; the rest, such as
 *  newly drawn ones, follow in hand order. */
export function orderHand<T extends { id: Id }>(hand: readonly T[], order: readonly Id[]): T[] {
  const placed = order.flatMap(id => hand.find(c => c.id === id) ?? []);
  return [...placed, ...hand.filter(c => !order.includes(c.id))];
}

/** `current` with `card` at index `toIndex`. */
export function moveInOrder(current: readonly Id[], card: Id, toIndex: number): Id[] {
  const rest = current.filter(id => id !== card);
  return [...rest.slice(0, toIndex), card, ...rest.slice(toIndex)];
}
