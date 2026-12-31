// Card spots on the live scene: a card slides to its new spot, and the spot is
// where any flight in progress ends.

import type { GameState, Id, Spot } from '@night/core';
import { describe, expect, it, vi } from 'vitest';
import { spotToWorld } from '../src/layout/board-rect';
import { CARD_W, seatLayouts } from '../src/layout/world';
import { BASE_STEP_MS } from '../src/scene/Director';
import { FLOAT_LINGER_MS, MOVE_FALL_MS, MOVE_LIFT, SPOT_MOVE_MS } from '../src/tuning';
import { mkCard, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { mountScene, recordFurniture, standInCanvas, world3d } from './scene-harness';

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

describe('a card another player is moving', () => {
  const W = mkPerm('p2', { ...mkCreature('Wolf'), id: 'wolf' });
  const AURA = { ...mkPerm('p2', mkCard('Aura', ['ENCHANTMENT'], { id: 'aura' })), attachedTo: 'wolf' };
  const table = (): GameState => mkState([
    mkPlayer('p1', 'You', { human: true, handSize: 0, battlefield: [A] }),
    mkPlayer('p2', 'Ana', { handSize: 0, battlefield: [W, AURA] }),
  ], 'p1');
  const at = (u: number): Record<Id, Spot> => ({ a: { seat: 'p1', u: 0.2, v: 0.3 }, wolf: { seat: 'p2', u, v: 0.4 } });

  function theirs() {
    const world = world3d();
    const furniture = recordFurniture(world);
    const t = mountScene(undefined, { world });
    let spots = at(0.3);
    t.scene.setSpots(spots, 0);
    t.scene.present(table());
    t.settle();
    const actor = (id: Id) => t.inner.actors.get(id)!;
    const height = (id: Id): number => actor(id).stanceNow.height;
    const tick = (ms: number): void => t.inner.director.tick(ms);
    /** As the store has it: a new spot for the card moved, and only for that. */
    const placed = (u: number, move?: 'theirs'): void => {
      spots = { ...spots, wolf: at(u)['wolf']! };
      t.scene.setSpots(spots, SPOT_MOVE_MS, move);
    };
    const expectAt = (u: number): void => {
      const to = spotToWorld(seatLayouts(table()), at(u)['wolf']!)!;
      expect(actor('wolf').pos.x).toBeCloseTo(to.x, 4);
      expect(actor('wolf').pos.y).toBeCloseTo(to.y, 4);
    };
    const ghosts = () => furniture().shapes.filter(({ rect }) => Math.abs(rect.w - CARD_W) < 1e-6);
    return { ...t, actor, height, tick, placed, expectAt, ghosts };
  }

  it('rises and slides to each spot, its attachments with it, with no ghost', () => {
    const t = theirs();
    t.placed(0.4, 'theirs');
    t.tick(SPOT_MOVE_MS / 2);
    expect(t.height('wolf')).toBeGreaterThan(0);
    expect(t.height('wolf')).toBeLessThan(MOVE_LIFT);
    t.tick(SPOT_MOVE_MS / 2);
    t.expectAt(0.4);
    t.placed(0.5, 'theirs');
    t.tick(SPOT_MOVE_MS);
    t.expectAt(0.5);
    expect([t.height('wolf'), t.height('aura'), t.height('a')]).toEqual([MOVE_LIFT, MOVE_LIFT, 0]);
    expect(t.ghosts()).toEqual([]);
    expect(t.scene.scene().animating).toBe(t.inner.world.sharpening);   // held still is at rest
  });

  it('falls with its final placement, even to the spot it is over', () => {
    const t = theirs();
    t.placed(0.4, 'theirs');
    t.tick(SPOT_MOVE_MS);
    const squash = vi.spyOn(t.actor('wolf'), 'land');
    t.placed(0.4);
    t.tick(MOVE_FALL_MS / 2);
    expect(t.height('wolf')).toBeGreaterThan(0);
    expect(t.height('wolf')).toBeLessThan(MOVE_LIFT);
    expect(t.scene.scene().animating).toBe(true);
    t.tick(MOVE_FALL_MS / 2);
    expect([t.height('wolf'), t.height('aura')]).toEqual([0, 0]);
    t.expectAt(0.4);
    expect(squash).toHaveBeenCalledTimes(1);
  });

  it('comes down where it is when nothing more is heard of it', () => {
    const t = theirs();
    t.placed(0.4, 'theirs');
    t.tick(FLOAT_LINGER_MS - 10);
    t.placed(0.5, 'theirs');                 // that starts the wait over
    t.tick(FLOAT_LINGER_MS - 10);
    expect(t.height('wolf')).toBe(MOVE_LIFT);
    t.tick(10);
    t.tick(MOVE_FALL_MS);
    expect(t.height('wolf')).toBe(0);
    t.expectAt(0.5);
    t.placed(0.6, 'theirs');                 // and is taken up again by the next word
    t.tick(SPOT_MOVE_MS);
    expect(t.height('wolf')).toBe(MOVE_LIFT);
  });

  it('comes down with a whole new layout, and stays up when another card is placed', () => {
    const t = theirs();
    t.placed(0.4, 'theirs');
    t.tick(SPOT_MOVE_MS);
    const spots = { ...at(0.4) };
    t.scene.setSpots(spots, 0);
    t.tick(MOVE_FALL_MS);
    expect(t.height('wolf')).toBe(0);
    t.expectAt(0.4);

    t.placed(0.5, 'theirs');
    t.tick(SPOT_MOVE_MS);
    t.scene.setSpots({ ...at(0.5), wolf: spotsOf(t)['wolf']!, a: { seat: 'p1', u: 0.7, v: 0.3 } }, SPOT_MOVE_MS);
    t.tick(SPOT_MOVE_MS);
    expect(t.height('wolf')).toBe(MOVE_LIFT);
  });

  it('stays up through a change of the table', () => {
    const t = theirs();
    t.placed(0.4, 'theirs');
    t.tick(SPOT_MOVE_MS);
    t.scene.present(table(), [{ k: 'tap', objectId: 'a', forMana: false }]);
    for (let i = 0; i < 20; i++) {
      t.tick(16);
      expect(t.height('wolf')).toBe(MOVE_LIFT);
    }
  });

  it('is up and down at once under reduced motion', () => {
    const t = theirs();
    Object.assign(t.scene, { reducedMotion: true });
    t.placed(0.4, 'theirs');
    expect(t.height('wolf')).toBe(MOVE_LIFT);
    t.placed(0.5);
    expect(t.height('wolf')).toBe(0);
    t.expectAt(0.5);
  });
});

const spotsOf = (t: { scene: object }): Record<Id, Spot> => (t.scene as { spots: Record<Id, Spot> }).spots;
