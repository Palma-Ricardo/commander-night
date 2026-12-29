// Feeds the pings store to the scene: each ping once, and none that arrived
// before the canvas was there to show it.

import type { Ping, PingsState } from '@night/core';
import type { StoreApi } from 'zustand/vanilla';

/** Call `show` for every ping from now on. Returns the unsubscribe. */
export function followPings(store: StoreApi<PingsState>, show: (ping: Ping) => void): () => void {
  let shown = store.getState().count;
  return store.subscribe(({ pings, count }) => {
    if (count < shown) shown = 0;   // a new game: `n` starts again at 1
    const fresh = pings.filter(p => p.n > shown);
    shown = count;
    fresh.forEach(show);
  });
}
