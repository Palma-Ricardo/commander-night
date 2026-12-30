// On the 3D table a card of the stack is drawn twice: it lies in the pile at the table's
// center, and it is shown large on the screen, in the pile there. The first is the card
// itself, the one that flies; the second is its mirror.

import { pilePlace } from '../layout/stack-pile';
import type { PlacedActor } from '../layout/types';

/** The screen layout with the stack moved onto the table; its screen places go to the
 *  mirrors. Both keep the layout's order, which is that of the stack, bottom first. */
export function splitStack(
  placed: Map<string, PlacedActor>, yaw: number,
): { primary: Map<string, PlacedActor>; mirrors: Map<string, PlacedActor> } {
  const mirrors = new Map([...placed].filter(([, p]) => p.placement.zone === 'stack'));
  const pile = [...mirrors.keys()];
  const primary = new Map([...placed].map(([key, p]): [string, PlacedActor] => {
    if (!mirrors.has(key)) return [key, p];
    const place = pilePlace(pile.length, pile.indexOf(key), yaw);
    return [key, { ...p, space: 'world', placement: { ...p.placement, ...place, layer: 1 } }];
  }));
  return { primary, mirrors };
}
