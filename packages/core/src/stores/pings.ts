// pings store (protocol §10.1): the table.pinged echoes of the current game,
// written only by route. `n` rises with every ping, so a renderer can tell which
// entries it has not drawn yet.

import { createStore } from 'zustand/vanilla';
import type { Id, PingTarget } from '../protocol/protocol';

export interface Ping { n: number; playerId: Id; target: PingTarget }

export interface PingsState {
  pings: Ping[];               // oldest first, the last few only
  count: number;               // pings received this game
}

export const createPingsStore = () => createStore<PingsState>(() => ({ pings: [], count: 0 }));
