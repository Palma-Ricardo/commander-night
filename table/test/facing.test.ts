// Which way each card faces on the 3D table, and what turns with it.

import type { GameState, Permanent, Spot, StackItem } from '@night/core';
import { describe, expect, it } from 'vitest';
import { cardFacing, seatFacing, stackFacing } from '../src/layout/facing';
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
const at = (s: GameState, id: string, spots: Record<string, Spot> = {}) =>
  layoutWorld(s, spots).find(p => p.key === id)!.placement;

describe('seatFacing', () => {
  it('turns the two far seats around', () => {
    expect(seatLayouts(table({})).map(s => [s.corner.bottom, seatFacing(s)]))
      .toEqual([[true, NEAR], [false, FAR], [false, FAR], [true, NEAR]]);
  });
});

describe('stackFacing', () => {
  const near = mkPerm('p2', mkCreature()), far = mkPerm('p3', mkCreature());
  const s = table({ p2: [near], p3: [far] });
  const facing = (item: Partial<StackItem>): number =>
    stackFacing(s, seatLayouts(s), { id: 'item', kind: 'ability', text: [], ...item });

  it('goes by the controller, whoever has the source', () => {
    expect(['p1', 'p2', 'p3', 'p4'].map(controllerId => facing({ controllerId, card: far }))).toEqual([NEAR, NEAR, FAR, FAR]);
  });

  it('goes by the source’s controller when there is none, and is to me without either', () => {
    expect([facing({ card: near }), facing({ card: far })]).toEqual([NEAR, FAR]);
    expect(facing({ controllerId: 'left the game', card: far })).toBe(FAR);
    expect([facing({ card: mkCreature() }), facing({})]).toEqual([NEAR, NEAR]);
  });
});

describe('cardFacing', () => {
  it('goes by the controller, wherever the card lies and whoever owns that place', () => {
    const theirs = mkPerm('p3', mkCreature());
    const s = table({ p3: [theirs] });
    const spots = { [theirs.id]: { seat: 'p1', u: 0.5, v: 0.5, z: 1 } as Spot };
    const p = at(s, theirs.id, spots);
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
  /** A host in this seat, with an aura of a near seat on it and a gear of a far one. */
  const board = (seat: 'p1' | 'p3', tapped: boolean) => {
    const host = mkPerm(seat, mkCreature(), tapped);
    const aura = attach(mkPerm('p1', mkCard('Pacifism', ['ENCHANTMENT'])), host);
    const gear = attach(mkPerm('p3', mkCard('Bonesplitter', ['ARTIFACT'])), host);
    const others = { p1: [aura], p3: [gear] };
    const s = table({ ...others, [seat]: [host, ...others[seat]] });
    const h = at(s, host.id);
    const kits = [aura, gear].map(({ id }) => at(s, id));
    return { host, h, rotations: kits.map(p => p.rotation), offsets: kits.map(p => [p.x - h.x, p.y - h.y]) };
  };
  // Ten and 24 units per step, times what the board draws a card at.
  const UP = [[10, -24], [20, -48]];
  const TAPPED = [[20, -16], [40, -33]];   // the same, turned by TAP_ANGLE

  it.each([[false, UP], [true, TAPPED]])('is half a turn around on a turned host (tapped: %s)', (tapped, upright) => {
    const near = board('p1', tapped), far = board('p3', tapped);
    expect(near.offsets.map(o => o.map(Math.round))).toEqual(upright);
    near.offsets.forEach(([dx, dy], i) => {
      expect(far.offsets[i]![0]).toBeCloseTo(-dx!, 9);
      expect(far.offsets[i]![1]).toBeCloseTo(-dy!, 9);
    });
    expect(far.rotations).toEqual(near.rotations);
    expect(near.rotations).toEqual(tapped ? [TAP_ANGLE, TAP_ANGLE] : [0, 0]);
  });

  it('does not move the host', () => {
    const { host, h } = board('p3', false);
    expect(at(table({ p3: [host] }), host.id)).toEqual(h);
  });
});

describe('the scene', () => {
  const show = () => {
    const theirs = mkPerm('p3', mkCreature());
    const mine = mkPerm('p1', mkCreature());
    const kit = attach(mkPerm('p1', mkCard('Kit', ['ARTIFACT'])), theirs);
    const s = table({ p1: [mine, kit], p3: [theirs] });
    const m = mountScene(cardFace());
    m.scene.present(s);
    m.settle();
    const pose = (key: string) => m.inner.actors.get(key)!.pose();
    return { m, pose, mine, theirs, kit };
  };

  it('tells each table card which way it faces, piles and hands included', () => {
    const { pose, mine, theirs, kit } = show();
    expect([mine.id, theirs.id, kit.id, 'p3:library:0', 'p3:hand:0', 'p2:hand:0'].map(k => pose(k).facing))
      .toEqual([NEAR, FAR, FAR, FAR, FAR, NEAR]);
  });

  it('moves an attachment to the turned host’s top edge', () => {
    const { pose, theirs, kit } = show();
    expect(Math.sign(pose(kit.id).y - pose(theirs.id).y)).toBe(1);
  });
});
