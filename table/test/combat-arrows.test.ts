// The lines of the combat, on the live scene: from each attacker to what it attacks, and from
// each blocker to its attacker. They come from the state, so they are there without an event.

import type { CombatGroup, GameEvent, GameState, Id } from '@night/core';
import { describe, expect, it, vi } from 'vitest';
import type { Point, Rect } from '../src/layout/types';
import { CARD_H, CARD_W, combatStrip, seatLayouts } from '../src/layout/world';
import { HL_COMBAT } from '../src/scene/interaction';
import { ATTACK_ARROW_GROW_MS } from '../src/tuning';
import { mkCard, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { cardFace, mountScene, standInCanvas } from './scene-harness';

standInCanvas();

const group = (from: Id, defenderId: Id, ...blockerIds: Id[]): CombatGroup =>
  ({ attackerIds: [from], defenderId, blockerIds, blocked: blockerIds.length > 0 });
const attacks = (from: Id, to: Id) => ({ kind: 'attack', from, to });
const blocks = (from: Id, to: Id) => ({ kind: 'block', from, to });

/** Four seats with a creature each, `p1-bear` and so on, one more of mine, and p3's planeswalker. */
function board(...combat: CombatGroup[]): GameState {
  const bear = (seat: Id, id = `${seat}-bear`) => mkPerm(seat, { ...mkCreature(), id });
  const state = mkState(['p1', 'p2', 'p3', 'p4'].map(id => mkPlayer(id, id, {
    human: id === 'p1', battlefield: [bear(id)],
  })), 'p1', combat.length > 0 ? { combat } : {});
  state.players[0]!.battlefield.push(bear('p1', 'p1-wolf'));
  state.players[2]!.battlefield.push(mkPerm('p3', mkCard('Walker', ['PLANESWALKER'], { id: 'walker' })));
  return state;
}

function setup(first: GameState = board()) {
  const t = mountScene(cardFace());
  const lines = vi.spyOn(t.scene as unknown as {
    tether(g: unknown, from: Point, to: Point, color: number, arrowAtTo: boolean): void;
  }, 'tether');
  t.scene.present(first, []);
  t.settle();
  /** The lines of the last frame, in table coordinates. */
  const drawn = () => {
    lines.mockClear();
    (t.inner as unknown as { repaint: boolean }).repaint = true;
    t.inner.director.tick(0);
    return lines.mock.calls.map(([, from, to, color]) =>
      ({ from: t.inner.world.toWorld(from)!, to: t.inner.world.toWorld(to)!, color }));
  };
  const strip = (id: Id): Rect => combatStrip(seatLayouts(first).find(s => s.player.id === id)!);
  return {
    ...t, lines, drawn, strip,
    arrows: () => t.scene.scene().arrows,
    pos: (id: Id): Point => t.inner.actors.get(id)!.pos,
    placard: (id: Id): Rect => t.scene.scene().placards.find(p => p.playerId === id)!.rect,
  };
}

const outside = (p: Point, r: Rect): number =>
  Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));

describe('the arrows of a combat', () => {
  it('are there from the state alone, with no event, and gone with the combat', () => {
    const t = setup(board(group('p1-bear', 'p2'), group('p1-wolf', 'walker', 'p3-bear')));
    expect(t.arrows()).toEqual([attacks('p1-bear', 'p2'), attacks('p1-wolf', 'walker'), blocks('p3-bear', 'p1-wolf')]);
    expect(t.drawn()).toHaveLength(3);
    t.scene.present(board(), []);
    t.settle();
    expect(t.arrows()).toEqual([]);
    expect(t.drawn()).toEqual([]);
  });

  it('change at once, though no card has to move', () => {
    const t = setup(board(group('p1-bear', 'p2')));
    t.scene.present(board(group('p1-bear', 'p3')), []);
    t.inner.director.tick(0);
    expect(t.arrows()).toEqual([attacks('p1-bear', 'p3')]);
  });

  it.each(['p2', 'p3', 'p4'])('run from the attacker to just short of the placard of %s', defender => {
    const t = setup(board(group('p1-bear', defender)));
    const { from, to } = t.drawn()[0]!;
    const at = t.pos('p1-bear');
    expect(Math.hypot(from.x - at.x, from.y - at.y)).toBeLessThan(0.01);
    const gap = outside(to, t.placard(defender));
    expect(gap).toBeGreaterThan(1);
    expect(gap).toBeLessThanOrEqual(14.01);
  });

  it('stop at the edge of a card, and a blocker\u2019s line is in the color of combat', () => {
    const t = setup(board(group('p1-bear', 'walker', 'p3-bear')));
    const [attack, block] = t.drawn();
    const near = (p: Point, id: Id): boolean => {
      const { x, y } = t.pos(id);
      return Math.hypot(p.x - x, p.y - y) < Math.hypot(CARD_W, CARD_H) / 2;
    };
    expect(near(attack!.to, 'walker')).toBe(true);
    expect(near(block!.from, 'p3-bear') && near(block!.to, 'p1-bear')).toBe(true);
    expect(Math.hypot(block!.to.x - t.pos('p1-bear').x, block!.to.y - t.pos('p1-bear').y)).toBeGreaterThan(CARD_H / 2);
    expect(block!.color).toBe(HL_COMBAT);
    expect(attack!.color).not.toBe(HL_COMBAT);
  });

  it('grow out of an attacker that is just declared, and stay', () => {
    const t = setup();
    t.scene.present(board(group('p1-bear', 'p2')), [
      { k: 'attack', attackerIds: ['p1-bear'], defenderId: 'p2' } as GameEvent,
    ]);
    const toGo = (): number => outside(t.drawn()[0]!.to, t.placard('p2'));
    const start = toGo();
    expect(start).toBeCloseTo(outside(t.pos('p1-bear'), t.placard('p2')), 0);
    t.inner.director.tick(ATTACK_ARROW_GROW_MS / 2);
    expect(toGo()).toBeGreaterThan(20);
    expect(toGo()).toBeLessThan(start);
    t.inner.director.tick(ATTACK_ARROW_GROW_MS / 2);
    expect(toGo()).toBeLessThanOrEqual(14.01);   // though its card is still on the way
    expect(t.inner.actors.get('p1-bear')!.animating).toBe(true);
    t.settle();
    t.settle();
    const { x, y } = t.pos('p1-bear');
    expect(outside({ x, y }, t.strip('p1'))).toBe(0);
    expect(t.arrows()).toEqual([attacks('p1-bear', 'p2')]);
    expect(outside(t.drawn()[0]!.to, t.placard('p2'))).toBeLessThanOrEqual(14.01);
  });

  it('are left out for a creature or a target that is not on the table', () => {
    const t = setup(board(group('gone', 'p2'), group('p1-bear', 'nobody'), group('p1-wolf', 'p2', 'gone')));
    expect(t.arrows()).toEqual([attacks('p1-wolf', 'p2')]);
  });
});
