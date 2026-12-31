// The Pixi-free half of dragging a battlefield card to a new place (protocol
// §10.2): when it is allowed, for which cards, and how often it is relayed.

import type { GameState, Id, PromptStoreState } from '@night/core';
import { isPlainPriority } from '@night/core/state/autopass';
import { LIVE_MOVE_GAP_MS } from '../tuning';

/** Whose move a change of card spots is: this player's own coming back, still being dragged
 *  ('live') or done ('final': a drop, or Tidy), or one another player is still dragging
 *  ('theirs'). */
export type SpotMove = 'live' | 'final' | 'theirs';

/** Prompts always win: cards move only while nothing is asked, or at a plain
 *  priority ask with nothing on the stack. */
export function canMoveCards({ pending }: PromptStoreState, state: GameState): boolean {
  return pending === undefined || (isPlainPriority(pending) && state.stack.length === 0);
}

/** One of my permanents, and not attached: those follow their host. */
export function isMovable(state: GameState, me: Id, cardId: Id): boolean {
  const mine = state.players.find(p => p.id === me)?.battlefield;
  return mine?.some(p => p.id === cardId && p.attachedTo === undefined) === true;
}

/** Attacking or blocking: combat decides where the card stands, not its spot. */
export function isFighting(state: GameState, cardId: Id): boolean {
  return (state.combat ?? []).some(g => g.attackerIds.includes(cardId) || g.blockerIds.includes(cardId));
}

/** Forwards at most one update per `minGapMs`, always the latest. It keeps no timer:
 *  call `update` every frame, so the last position still goes out once the pointer
 *  rests. A position already sent is not sent again. */
export function createMoveThrottle(
  send: (u: number, v: number) => void, now: () => number, minGapMs = LIVE_MOVE_GAP_MS,
): { update(u: number, v: number): void } {
  let last: { at: number; u: number; v: number } | undefined;
  return {
    update(u, v) {
      const at = now();
      if (last !== undefined && (at - last.at < minGapMs || (last.u === u && last.v === v))) return;
      last = { at, u, v };
      send(u, v);
    },
  };
}
