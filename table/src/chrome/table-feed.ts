// Feeds the game and spots stores to the scene.
//
// The bridge sends a game's card spots right behind its first keyframe (protocol
// §10.2), so a live game is not painted until they are here: otherwise every card
// would flash up in a default place first. The offline demo table (`?demo`, which
// `npm run shoot` renders) has no bridge to lay it out and is never held.

import type { GameEvent, GameState, GameStoreState, Id, LastPlaced, Spot, Stores } from '@night/core';
import { demoKeyframe } from '../fixtures/keyframe';
import { SPOT_MOVE_MS } from '../tuning';

/** The scene, as far as the feed drives it. */
export interface TableView {
  present(state: GameState, events: readonly GameEvent[]): void;
  /** `own`: the change is this player's own move coming back, still being dragged
   *  ('live') or done ('final': a drop, or Tidy). */
  setSpots(spots: Readonly<Record<Id, Spot>>, durationMs: number, own?: 'live' | 'final'): void;
}

/** `painted` runs after each state handed over, `first` for the first of all.
 *  Returns the unsubscribe. */
export function followTable(
  { game, spots }: Pick<Stores, 'game' | 'spots'>, view: TableView,
  painted: (game: GameStoreState, first: boolean) => void,
): () => void {
  const laidOut = (): boolean => {
    const gameId = game.getState().state?.gameId;
    return gameId !== undefined && (gameId === demoKeyframe.gameId || gameId === spots.getState().gameId);
  };
  const ownMove = (placed: LastPlaced): 'live' | 'final' | undefined => {
    if (placed.by === undefined || placed.by !== game.getState().state?.me.playerId) return undefined;
    return placed.live ? 'live' : 'final';
  };

  // The director (§6.3) diffs consecutive states itself, so hand it the
  // authoritative state + the advisory events that rode on the transition into it
  // (game store `lastEvents`); it decides animate-vs-snap. Gate on the applied seq:
  // the game store also fires on non-transition updates (game.over, the
  // upstream-notice banner) that carry the same state and now-stale events —
  // presenting those would replay the last animation.
  let lastSeq = Number.NEGATIVE_INFINITY;
  let first = true;
  const paint = (): void => {
    const g = game.getState();
    if (g.state === undefined || g.lastAppliedSeq === lastSeq || !laidOut()) return;
    lastSeq = g.lastAppliedSeq;
    view.present(g.state, g.lastEvents);
    painted(g, first);
    first = false;
  };

  let lastPlaced = spots.getState().lastPlaced;
  const place = (): void => {
    const now = spots.getState();
    const placed = now.lastPlaced === lastPlaced ? undefined : now.lastPlaced;   // else a whole new layout
    lastPlaced = now.lastPlaced;
    if (!laidOut()) return;
    view.setSpots(now.spots, placed === undefined ? 0 : SPOT_MOVE_MS, placed && ownMove(placed));
    paint();
  };

  place();
  paint();
  const unsubs = [game.subscribe(paint), spots.subscribe(place)];
  return () => unsubs.forEach(u => u());
}
