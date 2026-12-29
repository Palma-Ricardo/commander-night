// What the stores feed the scene: when a game may be painted, and how a change of
// card spots reaches the table (protocol §10.2).

import { createSpotsStore, type GameState, type Id, type Spot } from '@night/core';
import { createGameStore } from '@night/core/stores/game';
import { describe, expect, it, vi } from 'vitest';
import { followTable } from '../src/chrome/table-feed';
import { demoKeyframe } from '../src/fixtures/keyframe';
import { SPOT_MOVE_MS } from '../src/tuning';
import { fourSeats } from './helpers';

const SPOTS: Record<Id, Spot> = { c1: { seat: 'p1', u: 0.5, v: 0.5 } };

function feed() {
  const game = createGameStore();
  const spots = createSpotsStore();
  const view = { present: vi.fn(), setSpots: vi.fn() };
  const painted = vi.fn();
  const stop = followTable({ game, spots }, view, painted);
  let seq = 0;
  return {
    view, painted, stop, spots,
    state(gameId = 'g1'): GameState {
      const state = { ...fourSeats(), gameId };
      game.setState({ state, lastAppliedSeq: ++seq, lastEvents: [] });
      return state;
    },
    layout(gameId = 'g1') { spots.setState({ spots: SPOTS, gameId }); },
    placed(by: Id | undefined, live: boolean) {
      const n = (spots.getState().lastPlaced?.n ?? 0) + 1;
      const moved = { ...SPOTS, c1: { seat: 'p1', u: n / 10, v: 0.5 } };
      spots.setState({ spots: moved, lastPlaced: { n, cards: ['c1'], by, live } });
      return moved;
    },
  };
}

describe('the paint gate', () => {
  it('holds a live game until its layout is here, then paints the latest state', () => {
    const t = feed();
    t.state();
    const latest = t.state();
    expect(t.view.present).not.toHaveBeenCalled();
    t.layout();
    expect(t.view.setSpots).toHaveBeenLastCalledWith(SPOTS, 0, false);
    expect(t.view.present).toHaveBeenCalledTimes(1);
    expect(t.view.present).toHaveBeenCalledWith(latest, []);
    expect(t.view.setSpots.mock.invocationCallOrder.at(-1)!)
      .toBeLessThan(t.view.present.mock.invocationCallOrder[0]!);
    expect(t.painted).toHaveBeenCalledTimes(1);
  });

  it('is not opened by the layout of another game', () => {
    const t = feed();
    t.layout('g0');
    t.state('g1');
    expect(t.view.present).not.toHaveBeenCalled();
    t.layout('g1');
    expect(t.view.present).toHaveBeenCalledTimes(1);
  });

  it('stays open for the rest of the game, one paint per applied state', () => {
    const t = feed();
    t.state();
    t.layout();
    t.state();
    t.layout();     // a resync's layout
    expect(t.view.present).toHaveBeenCalledTimes(2);
    expect(t.painted.mock.calls.map(c => c[1])).toEqual([true, false]);
  });

  it('never holds the offline demo table', () => {
    const t = feed();
    t.state(demoKeyframe.gameId);
    expect(t.view.present).toHaveBeenCalledTimes(1);
  });
});

describe('a change of spots alone', () => {
  const open = () => {
    const t = feed();
    t.state();
    t.layout();
    t.view.setSpots.mockClear();
    t.view.present.mockClear();
    return t;
  };

  it.each([
    ['an opponent\'s drag', 'p2', true],
    ['my own finished move', 'p1', false],
    ['a default spot', undefined, false],
  ])('slides the cards of %s', (_, by, live) => {
    const t = open();
    const moved = t.placed(by, live);
    expect(t.view.setSpots.mock.calls).toEqual([[moved, SPOT_MOVE_MS, false]]);
    expect(t.view.present).not.toHaveBeenCalled();
  });

  it('is marked when it is my own drag coming back', () => {
    const t = open();
    const moved = t.placed('p1', true);
    expect(t.view.setSpots.mock.calls).toEqual([[moved, SPOT_MOVE_MS, true]]);
  });

  it('snaps to a new layout', () => {
    const t = open();
    t.placed('p2', false);
    t.layout();
    expect(t.view.setSpots).toHaveBeenLastCalledWith(SPOTS, 0, false);
  });

  it('is ignored once stopped', () => {
    const t = open();
    t.stop();
    t.placed('p2', false);
    expect(t.view.setSpots).not.toHaveBeenCalled();
  });
});
