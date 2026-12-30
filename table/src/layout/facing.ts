// Which way a card lies on the 3D table. Cards face their controller, so those of the
// two far seats are turned half around. The 2D table draws every card upright.

import type { GameState, Id, Permanent } from '@night/core';
import type { SeatLayout } from './world';

/** The turn of a seat's own cards, in radians: none on the near side of the table. */
export function seatFacing(seat: SeatLayout): number {
  return seat.corner.bottom ? 0 : Math.PI;
}

/** The turn of a permanent: its controller's, whoever's board it lies on. An attachment
 *  takes that of the permanent it is on. 0 for anything that is not a permanent. */
export function cardFacing(state: GameState, layouts: readonly SeatLayout[], objectId: Id): number {
  const find = (id: Id): Permanent | undefined => {
    for (const { battlefield } of state.players) {
      const perm = battlefield.find(p => p.id === id);
      if (perm !== undefined) return perm;
    }
    return undefined;
  };
  const own = find(objectId);
  if (own === undefined) return 0;
  let host = own;
  const seen = new Set<Id>([own.id]);
  while (host.attachedTo !== undefined) {
    const next = find(host.attachedTo);
    if (next === undefined) break;                          // on a player, or stale
    if (seen.has(next.id)) { host = own; break; }           // a cycle has no host
    seen.add(next.id);
    host = next;
  }
  const seat = layouts.find(s => s.player.id === host.controllerId);
  return seat === undefined ? 0 : seatFacing(seat);
}
