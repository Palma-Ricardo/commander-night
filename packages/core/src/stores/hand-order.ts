// hand order store: how you arranged your own hand this game, written only by
// actions. Nothing here reaches the bridge, and a page reload forgets it. `order`
// may name cards no longer in hand and lack new ones (state/hand-order.ts).

import { createStore } from 'zustand/vanilla';
import type { Id } from '../protocol/protocol';

export interface HandOrderState { order: Id[] }

export const createHandOrderStore = () => createStore<HandOrderState>(() => ({ order: [] }));
