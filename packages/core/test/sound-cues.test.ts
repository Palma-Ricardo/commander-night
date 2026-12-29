// Sound cues: which game events make which sound, from my seat.

import { describe, expect, it } from 'vitest';
import type { GameEvent, GameState } from '../src/protocol/protocol';
import { soundCues } from '../src/state/sound-cues';

const state = { me: { playerId: 'p1', hand: [] } } as unknown as GameState;
const spectator = {} as GameState;
const cues = (...events: GameEvent[]) => soundCues(events, state);

describe('soundCues', () => {
  it('no events, no cues', () => {
    expect(cues()).toEqual([]);
  });

  it('shuffle, for any player', () => {
    expect(cues({ k: 'shuffle', playerId: 'p2' })).toEqual(['shuffle']);
    expect(cues({ k: 'scry', playerId: 'p1' }, { k: 'search', playerId: 'p1' })).toEqual([]);
  });

  it('tap sounds, untap is silent', () => {
    expect(cues({ k: 'tap', objectId: 'c1' })).toEqual(['tap']);
    expect(cues({ k: 'untap', objectId: 'c1' })).toEqual([]);
  });

  it('cast only for a cast move to the stack', () => {
    expect(cues({ k: 'move', objectId: 'c1', from: 'hand', to: 'stack', verb: 'cast' })).toEqual(['cast']);
    expect(cues({ k: 'move', objectId: 'c1', from: 'hand', to: 'stack', verb: 'put' })).toEqual([]);
    expect(cues({ k: 'move', objectId: 'c1', from: 'stack', to: 'battlefield', verb: 'cast' })).toEqual([]);
  });

  it('damage to me, not to another player or a permanent', () => {
    expect(cues({ k: 'damage', targetId: 'p1', amount: 3, combat: true })).toEqual(['damage']);
    expect(cues({ k: 'damage', targetId: 'p2', amount: 3, combat: true })).toEqual([]);
    expect(cues({ k: 'damage', targetId: 'c1', amount: 3, combat: false })).toEqual([]);
  });

  it('my life loss, not my gain or an opponent\'s loss', () => {
    expect(cues({ k: 'life', playerId: 'p1', from: 40, to: 37 })).toEqual(['damage']);
    expect(cues({ k: 'life', playerId: 'p1', from: 37, to: 40 })).toEqual([]);
    expect(cues({ k: 'life', playerId: 'p2', from: 40, to: 37 })).toEqual([]);
  });

  // The bridge sends only the step fields that changed: activePlayerId marks a new turn.
  it('turn when my turn begins', () => {
    expect(cues({ k: 'step', phase: 'BEGINNING', step: 'UPKEEP', activePlayerId: 'p1' })).toEqual(['turn']);
    expect(cues({ k: 'step', activePlayerId: 'p1' })).toEqual(['turn']);
    expect(cues({ k: 'step', phase: 'BEGINNING', step: 'UNTAP', activePlayerId: 'p2' })).toEqual([]);
    expect(cues({ k: 'step', step: 'DRAW' })).toEqual([]);
  });

  it('each cue once, in first-occurrence order', () => {
    const taps: GameEvent[] = Array.from({ length: 12 }, (_, i) => ({ k: 'tap', objectId: `c${i}` }));
    expect(cues(...taps)).toEqual(['tap']);
    expect(cues(
      { k: 'damage', targetId: 'p1', amount: 2, combat: false },
      ...taps,
      { k: 'life', playerId: 'p1', from: 40, to: 38 },
      { k: 'shuffle', playerId: 'p1' },
    )).toEqual(['damage', 'tap', 'shuffle']);
  });

  it('without a seat, only the table-wide cues fire', () => {
    expect(soundCues([
      { k: 'damage', targetId: 'p1', amount: 2, combat: true },
      { k: 'life', playerId: 'p1', from: 40, to: 38 },
      { k: 'step', activePlayerId: 'p1' },
      { k: 'shuffle', playerId: 'p1' },
    ], spectator)).toEqual(['shuffle']);
  });
});
