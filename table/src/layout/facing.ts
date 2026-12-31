// Which way a card lies on the 3D table. Cards face their controller, so those of the
// two far seats are turned half around.

import type { GameState, Id, Permanent, StackItem } from '@night/core';
import type { SeatLayout } from './world';

/** The turn of a seat's own cards, in radians: none on the near side of the table. */
export function seatFacing(seat: SeatLayout): number {
  return seat.corner.bottom ? 0 : Math.PI;
}

const permanent = (state: GameState, id: Id): Permanent | undefined =>
  state.players.flatMap(p => p.battlefield).find(p => p.id === id);

/** The turn of an item on the stack: its controller's, or that of the permanent it comes
 *  from when it names none. 0 without either. */
export function stackFacing(state: GameState, layouts: readonly SeatLayout[], item: StackItem): number {
  const seatOf = (id: Id | undefined): SeatLayout | undefined => layouts.find(s => s.player.id === id);
  const seat = seatOf(item.controllerId)
    ?? seatOf(item.card && permanent(state, item.card.id)?.controllerId);
  return seat === undefined ? 0 : seatFacing(seat);
}

/** The turn of a permanent: its controller's, whoever's board it lies on. An attachment
 *  takes that of the permanent it is on. 0 for anything that is not a permanent. */
export function cardFacing(state: GameState, layouts: readonly SeatLayout[], objectId: Id): number {
  const own = permanent(state, objectId);
  if (own === undefined) return 0;
  let host = own;
  const seen = new Set<Id>([own.id]);
  while (host.attachedTo !== undefined) {
    const next = permanent(state, host.attachedTo);
    if (next === undefined) break;                          // on a player, or stale
    if (seen.has(next.id)) { host = own; break; }           // a cycle has no host
    seen.add(next.id);
    host = next;
  }
  const seat = layouts.find(s => s.player.id === host.controllerId);
  return seat === undefined ? 0 : seatFacing(seat);
}
