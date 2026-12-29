// spots store (protocol §10.2): where each battlefield card lies, the bridge's
// shared table as told to this seat, written only by route. `gameId` is the game
// of the last table.layout applied: the table does not paint a live game until it
// matches. `lastPlaced.n` rises with every table.placed, so a renderer can tell
// which one it has not animated yet.

import { createStore } from 'zustand/vanilla';
import type { CardSpot, Id } from '../protocol/protocol';

export type Spot = Omit<CardSpot, 'card'>;

export interface LastPlaced {
  n: number;                   // table.placed messages applied this game
  cards: Id[];
  by?: Id;                     // the mover; absent for the bridge's default spots
  live: boolean;               // a drag still in progress
}

export interface SpotsState {
  spots: Record<Id, Spot>;     // may hold cards no longer on the battlefield
  gameId?: Id;
  lastPlaced?: LastPlaced;
}

export const createSpotsStore = () => createStore<SpotsState>(() => ({ spots: {} }));
