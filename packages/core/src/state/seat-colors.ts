// Seat colors (E2 design §6.3): red, yellow, blue, white by seat order in
// state.players, which every viewer shares.

import type { GameState, Id } from '../protocol/protocol';

export const SEAT_COLORS = ['#e5484d', '#f5d90a', '#3e8ef7', '#f2f2f2'] as const;

/** An id that is not seated gets the last color. */
export function seatColor(state: GameState, playerId: Id): string {
  const seat = state.players.findIndex(p => p.id === playerId);
  return SEAT_COLORS[seat < 0 ? SEAT_COLORS.length - 1 : seat % SEAT_COLORS.length]!;
}

/** `seatColor` as the number the canvas draws with. */
export function seatColorNumber(state: GameState, playerId: Id): number {
  return Number.parseInt(seatColor(state, playerId).slice(1), 16);
}
