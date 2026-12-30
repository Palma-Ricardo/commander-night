// Which way each card faces on the 3D table, and what turns with it.

import type { GameState, Permanent, Spot } from '@night/core';
import { describe, expect, it } from 'vitest';
import { cardFacing, seatFacing } from '../src/layout/facing';
import { layoutWorld, seatLayouts, TAP_ANGLE } from '../src/layout/world';
import { mkCard, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { cardFace, mountScene, standInCanvas } from './scene-harness';

standInCanvas();

const NEAR = 0;
const FAR = Math.PI;

/** You (near left), then the others the way the turn goes: Ana near right, Tom far
 *  right, Marta far left. */
function table(boards: Partial<Record<'p1' | 'p2' | 'p3' | 'p4', Permanent[]>>): GameState {
  const seat = (id: 'p1' | 'p2' | 'p3' | 'p4', name: string) => mkPlayer(id, name, { battlefield: boards[id] ?? [] });
  return mkState([seat('p1', 'You'), seat('p2', 'Ana'), seat('p3', 'Tom'), seat('p4', 'Marta')], 'p1');
}
const facingOf = (s: GameState, id: string): number => cardFacing(s, seatLayouts(s), id);
const attach = (perm: Permanent, host: Permanent): Permanent => ({ ...perm, attachedTo: host.id });
const at = (s: GameState, id: string, faced?: boolean, spots: Record<string, Spot> = {}) =>
  layoutWorld(s, spots, faced).find(p => p.key === id)!.placement;

describe('seatFacing', () => {
  it('turns the two far seats around', () => {
    expect(seatLayouts(table({})).map(s => [s.corner.bottom, seatFacing(s)]))
      .toEqual([[true, NEAR], [false, FAR], [false, FAR], [true, NEAR]]);
  });
});

describe('cardFacing', () => {
  it('goes by the controller, wherever the card lies and whoever owns that place', () => {
    const theirs = mkPerm('p3', mkCreature());
    const s = table({ p3: [theirs] });
    const spots = { [theirs.id]: { seat: 'p1', u: 0.5, v: 0.5, z: 1 } as Spot };
    const p = at(s, theirs.id, true, spots);
    expect(p.y).toBeGreaterThan(seatLayouts(s)[0]!.quadrant.y);   // it lies on my side
    expect(facingOf(s, theirs.id)).toBe(FAR);
    // Listed under the far seat, which is what `ownerId` says, but mine.
    const mine = mkPerm('p1', mkCreature());
    const lent = table({ p3: [mine] });
    expect(at(lent, mine.id).ownerId).toBe('p3');
    expect(facingOf(lent, mine.id)).toBe(NEAR);
  });

  it('gives an attachment the facing of what it is on, down a chain', () => {
    const host = mkPerm('p3', mkCreature());
    const aura = attach(mkPerm('p1', mkCard('Pacifism', ['ENCHANTMENT'])), host);
    const onAura = attach(mkPerm('p1', mkCard('Aura Flux', ['ENCHANTMENT'])), aura);
    const curse = { ...mkPerm('p1', mkCard('Curse', ['ENCHANTMENT'])), attachedTo: 'p3' };
    const s = table({ p1: [aura, onAura, curse], p3: [host] });
    expect([aura, onAura, curse].map(p => facingOf(s, p.id))).toEqual([FAR, FAR, NEAR]);
  });

  it('survives a cycle, and faces what it does not know to me', () => {
    const a = mkPerm('p3', mkCard('A', ['ENCHANTMENT']));
    const b = attach(mkPerm('p1', mkCard('B', ['ENCHANTMENT'])), a);
    a.attachedTo = b.id;
    const s = table({ p1: [b], p3: [a] });
    expect([a.id, b.id, 'nobody'].map(id => facingOf(s, id))).toEqual([FAR, NEAR, NEAR]);
  });
});

describe('an attachment’s offset', () => {
  const board = (tapped = false) => {
    const host = mkPerm('p3', mkCreature(), tapped);
    const aura = attach(mkPerm('p1', mkCard('Pacifism', ['ENCHANTMENT'])), host);
    const gear = attach(mkPerm('p3', mkCard('Bonesplitter', ['ARTIFACT'])), host);
    return { host, aura, gear, s: table({ p1: [aura], p3: [host, gear] }) };
  };

  it.each([false, true])('is half a turn around on a turned host (tapped: %s)', tapped => {
    const { host, aura, gear, s } = board(tapped);
    const h = at(s, host.id);
    expect(at(s, host.id, true)).toEqual(h);
    for (const id of [aura.id, gear.id]) {
      const flat = at(s, id), turned = at(s, id, true);
      expect(turned.x - h.x).toBeCloseTo(h.x - flat.x, 9);
      expect(turned.y - h.y).toBeCloseTo(h.y - flat.y, 9);
      expect(turned.rotation).toBe(flat.rotation);
    }
  });

  it('stays where it was with facing off, and on a near host', () => {
    const { host, aura, gear, s } = board();
    const h = at(s, host.id);
    // Ten and 24 units per step, times what the board draws a card at.
    const offsets = [aura.id, gear.id].map(id => { const p = at(s, id); return [Math.round(p.x - h.x), Math.round(p.y - h.y)]; });
    expect(offsets).toEqual([[10, -24], [20, -48]]);
    const near = mkPerm('p1', mkCreature(), true);
    const kit = attach(mkPerm('p3', mkCard('Kit', ['ARTIFACT'])), near);
    const mine = table({ p1: [near], p3: [kit] });
    expect(layoutWorld(mine, {}, true)).toEqual(layoutWorld(mine, {}));
    expect(at(mine, kit.id).rotation).toBe(TAP_ANGLE);
  });
});

describe('the scene', () => {
  const show = (renderer: '2d' | '3d') => {
    const theirs = mkPerm('p3', mkCreature());
    const mine = mkPerm('p1', mkCreature());
    const kit = attach(mkPerm('p1', mkCard('Kit', ['ARTIFACT'])), theirs);
    const s = table({ p1: [mine, kit], p3: [theirs] });
    const m = mountScene(cardFace());
    m.scene.renderer = renderer;
    m.scene.present(s);
    m.settle();
    const pose = (key: string) => m.inner.actors.get(key)!.pose();
    return { m, pose, mine, theirs, kit };
  };

  it('tells each table card which way it faces, piles and hands included', () => {
    const { pose, mine, theirs, kit } = show('3d');
    expect([mine.id, theirs.id, kit.id, 'p3:library:0', 'p3:hand:0', 'p2:hand:0'].map(k => pose(k).facing))
      .toEqual([NEAR, FAR, FAR, FAR, FAR, NEAR]);
  });

  it('moves an attachment to the turned host’s top edge in 3D only', () => {
    const dy = (r: '2d' | '3d'): number => {
      const { pose, theirs, kit } = show(r);
      return Math.sign(pose(kit.id).y - pose(theirs.id).y);
    };
    expect([dy('2d'), dy('3d')]).toEqual([-1, 1]);
  });
});
