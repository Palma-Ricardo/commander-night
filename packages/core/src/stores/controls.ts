// controls store — what the player is doing with the turn controls right now.
// Never persisted; reset when a game is left.

import { createStore } from 'zustand/vanilla';
import type { Id } from '../protocol/protocol';

export interface ControlsState {
  fullControlLatched: boolean;
  fullControlHeld: boolean;
  /** Pass Until Response is armed; ids of the stack items present when it was. */
  passUntil?: { stackIds: Id[] };
  /** Quick Tap / Float All: sources still to tap, in order. */
  tapQueue: Id[];
  /** The queued source whose tap was sent last, until the ask after it arrives. */
  tapping?: Id;
}

export const isFullControl = (c: ControlsState): boolean => c.fullControlLatched || c.fullControlHeld;

export const freshControls = (): ControlsState => ({
  fullControlLatched: false,
  fullControlHeld: false,
  passUntil: undefined,
  tapQueue: [],
  tapping: undefined,
});

export const createControlsStore = () => createStore<ControlsState>(() => freshControls());
