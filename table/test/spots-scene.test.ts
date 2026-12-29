// Card spots on the live scene: a card slides to its new spot, and the spot is
// where any flight in progress ends.

import type { GameState, Id, Spot } from '@night/core';
import { describe, expect, it } from 'vitest';
import { spotToWorld } from '../src/layout/board-rect';
import { seatLayouts } from '../src/layout/world';
import { BASE_STEP_MS } from '../src/scene/Director';
import { SPOT_MOVE_MS } from '../src/tuning';
import { mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { mountScene, standInCanvas } from './scene-harness';

standInCanvas();

const A = mkPerm('p1', { ...mkCreature('A'), id: 'a' });
const B = mkPerm('p1', { ...mkCreature('B'), id: 'b' });
const board = (...battlefield: typeof A[]): GameState => mkState([
  mkPlayer('p1', 'You', { human: true, handSize: 0, battlefield }),
  mkPlayer('p2', 'Ana', { handSize: 0, battlefield: [] }),
], 'p1');
const spots = (a: [number, number], b: [number, number]): Record<Id, Spot> => ({
  a: { seat: 'p1', u: a[0], v: a[1] }, b: { seat: 'p1', u: b[0], v: b[1] },
});

function setup() {
  const t = mountScene();
  const at = (id: string) => ({ ...t.inner.actors.get(id)!.pos });
  const spotOf = (s: Record<Id, Spot>, id: Id) => spotToWorld(seatLayouts(board()), s[id]!)!;
  const tick = (ms: number) => t.inner.director.tick(ms);
  const expectAt = (id: Id, s: Record<Id, Spot>) => {
    expect(at(id).x).toBeCloseTo(spotOf(s, id).x, 4);
    expect(at(id).y).toBeCloseTo(spotOf(s, id).y, 4);
  };
  return { ...t, at, tick, expectAt };
}

describe('setSpots', () => {
  const home = spots([0.2, 0.3], [0.5, 0.3]);
  const moved = spots([0.8, 0.6], [0.5, 0.3]);

  it('slides the moved card to its new spot, and nothing else', () => {
    const t = setup();
    t.scene.setSpots(home, 0);
    t.scene.present(board(A, B));
    t.scene.setSpots(moved, SPOT_MOVE_MS);
    t.expectAt('a', home);
    t.tick(SPOT_MOVE_MS / 2);
    const mid = t.at('a').x;
    t.expectAt('b', moved);
    t.tick(SPOT_MOVE_MS);
    t.expectAt('a', moved);
    expect(mid).toBeLessThan(t.at('a').x);
  });

  it('puts every card at its spot at once when asked for no slide', () => {
    const t = setup();
    t.scene.present(board(A, B));
    t.scene.setSpots(moved, 0);
    t.expectAt('a', moved);
    t.expectAt('b', moved);
  });

  it('redirects a card still flying in, and leaves the flight of another alone', () => {
    const t = setup();
    t.scene.setSpots(home, 0);
    t.scene.present(board());
    t.scene.present(board(A, B), ['a', 'b'].map(objectId =>
      ({ k: 'move' as const, objectId, from: 'library' as const, to: 'battlefield' as const, verb: 'play' as const })));
    t.tick(BASE_STEP_MS / 3);
    const b = t.at('b');
    t.scene.setSpots(moved, 0);
    expect(t.at('b')).toEqual(b);
    t.settle();
    t.expectAt('a', moved);
    t.expectAt('b', moved);
  });
});
