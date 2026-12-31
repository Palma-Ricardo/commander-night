// The lines of the combat, on the live scene: from each attacker toward what it attacks, and
// from a blocker to its attacker. They come from the state, so they are there without an event.
// The ones that would cross the placards are there only while the pointer is on a card of theirs.

import { seatColorNumber, type CombatGroup, type GameEvent, type GameState, type Id } from '@night/core';
import type { Graphics } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import type { Point, Rect } from '../src/layout/types';
import { STACK_SPAN_MAX } from '../src/layout/stack-pile';
import { ATTACK_POINTER, CARD_H, CARD_W, combatStrip, MIDDLE, seatLayouts } from '../src/layout/world';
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

/** The table with `first` on it, and the placards as far apart as `slid` if given. */
function setup(first: GameState = board(), slid?: number) {
  const t = mountScene(cardFace());
  const inner = t.inner as unknown as {
    repaint: boolean; combatArrows: Graphics; slideTarget(): number; pointer?: Point;
    actors: typeof t.inner.actors; handleActorOver(a: unknown, e: unknown): void;
  };
  if (slid !== undefined) vi.spyOn(inner, 'slideTarget').mockReturnValue(slid);
  t.scene.present(first, []);
  t.settle();
  const starts = vi.spyOn(inner.combatArrows, 'moveTo');
  const curves = vi.spyOn(inner.combatArrows, 'quadraticCurveTo');
  const strokes = vi.spyOn(inner.combatArrows, 'stroke');
  /** The lines of the last frame as they are drawn, in table coordinates: 21 points each. */
  const drawn = () => {
    for (const spy of [starts, curves, strokes]) spy.mockClear();
    inner.repaint = true;
    t.inner.director.tick(0);
    return curves.mock.calls.map(([cx, cy, x, y], n) => {
      const order = curves.mock.invocationCallOrder[n]!;
      const [ax, ay] = starts.mock.calls[starts.mock.invocationCallOrder.findLastIndex(o => o < order)]!;
      const { color } = strokes.mock.calls[strokes.mock.invocationCallOrder.findIndex(o => o > order)]![0] as { color: number };
      const path = Array.from({ length: 21 }, (_, k): Point => {
        const u = k / 20, a = (1 - u) ** 2, b = 2 * u * (1 - u), c = u * u;
        return t.inner.world.toWorld({ x: a * ax + b * cx + c * x, y: a * ay + b * cy + c * y })!;
      });
      return { path, from: path[0]!, to: path[20]!, color };
    });
  };
  const strip = (id: Id): Rect => combatStrip(seatLayouts(first).find(s => s.player.id === id)!);
  return {
    ...t, drawn, strip,
    /** Point at a card, or away from all of them. */
    hover: (id?: Id): void => {
      const actor = id === undefined ? undefined : t.inner.actors.get(id)!;
      const box = actor && t.boundsOf(actor);
      inner.pointer = box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: 2, y: 2 };
      if (actor !== undefined) inner.handleActorOver(actor, { pointerType: 'mouse', buttons: 0 });
      t.inner.director.tick(16);
      t.inner.director.tick(16);
    },
    arrows: () => t.scene.scene().arrows,
    pos: (id: Id): Point => t.inner.actors.get(id)!.pos,
    /** The middle of the edge of a card that is toward the table's horizontal center line. */
    front: (id: Id): Point => {
      const { x, y } = t.inner.actors.get(id)!.pos;
      return { x, y: y > MIDDLE.y ? y - CARD_H / 2 : y + CARD_H / 2 };
    },
    placard: (id: Id): Rect => t.scene.scene().placards.find(p => p.playerId === id)!.rect,
  };
}

const length = ({ from, to }: { from: Point; to: Point }): number => Math.hypot(to.x - from.x, to.y - from.y);
const inside = (p: Point, r: Rect): boolean =>
  p.x > r.x + 0.01 && p.x < r.x + r.w - 0.01 && p.y > r.y + 0.01 && p.y < r.y + r.h - 0.01;
const middle = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const outside = (p: Point, r: Rect): number =>
  Math.hypot(Math.max(r.x - p.x, 0, p.x - r.x - r.w), Math.max(r.y - p.y, 0, p.y - r.y - r.h));

describe('the arrows of a combat', () => {
  it('are there from the state alone, with no event, and gone with the combat', () => {
    const t = setup(board(group('p1-bear', 'p2'), group('p1-wolf', 'walker', 'p3-bear')));
    expect(t.arrows()).toEqual([attacks('p1-bear', 'p2'), attacks('p1-wolf', 'walker')]);
    expect(t.drawn()).toHaveLength(2);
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

  it.each(['p2', 'p3', 'p4', 'walker'])('point from the middle of the attacker\u2019s front edge toward %s, in the color of its player', defender => {
    const state = board(group('p1-bear', defender));
    const t = setup(state);
    const [arrow, ...more] = t.drawn();
    expect(more).toEqual([]);
    const at = t.front('p1-bear');
    const target = defender === 'walker' ? t.pos('walker') : middle(t.placard(defender));
    expect(length({ from: at, to: arrow!.from })).toBeLessThan(0.01);
    expect(length(arrow!)).toBeCloseTo(ATTACK_POINTER, 2);
    const way = Math.atan2(target.y - at.y, target.x - at.x);
    expect(Math.atan2(arrow!.to.y - arrow!.from.y, arrow!.to.x - arrow!.from.x)).toBeCloseTo(way, 4);
    expect(arrow!.color).toBe(seatColorNumber(state, defender === 'walker' ? 'p3' : defender));
  });

  it('start there too for an attacker that is tapped, which lies in the gap unturned', () => {
    const state = board(group('p1-bear', 'p4'));
    state.players[0]!.battlefield.find(p => p.id === 'p1-bear')!.tapped = true;
    const t = setup(state);
    const { placement } = t.inner.actors.get('p1-bear')!;
    expect(placement.rotation).toBe(0);
    expect(outside(placement, t.strip('p1'))).toBe(0);
    expect(length({ from: t.front('p1-bear'), to: t.drawn()[0]!.from })).toBeLessThan(0.01);
  });

  it('have a head a third as long as the pointer, on the table', () => {
    const t = setup(board(group('p1-bear', 'p4')));
    t.scene.focusSeat(0);   // near enough that the head is over its least length
    t.settle();
    const barbs = vi.spyOn((t.inner as unknown as { combatArrows: Graphics }).combatArrows, 'lineTo');
    const { to } = t.drawn()[0]!;
    const tip = t.inner.world.toScreen(to);
    expect(barbs).toHaveBeenCalledTimes(2);
    for (const [x, y] of barbs.mock.calls) {
      expect(Math.hypot(x - tip.x, y - tip.y)).toBeCloseTo(ATTACK_POINTER / 3 * t.inner.world.scaleAt(to), 4);
    }
  });

  it('are at least 2 px thick with a head of 6 px, however far the camera is', () => {
    const t = setup(board(group('p1-bear', 'p4')));
    const { combatArrows } = t.inner as unknown as { combatArrows: Graphics };
    const barbs = vi.spyOn(combatArrows, 'lineTo'), strokes = vi.spyOn(combatArrows, 'stroke');
    const eye = (y: number) => ({ eye: { x: MIDDLE.x, y, z: MIDDLE.y }, yaw: 0, pitch: -Math.PI / 2, fovY: 0.9 });
    /** The width of the line and the length of its head, seen from this high. */
    const from = (y: number): [number, number] => {
      t.scene.scene().setPose!(eye(y));
      t.inner.director.tick(16);
      barbs.mockClear();
      const { to } = t.drawn()[0]!;
      const tip = t.inner.world.toScreen(to), [x, y1] = barbs.mock.calls[0]!;
      return [(strokes.mock.calls[0]![0] as { width: number }).width, Math.hypot(x - tip.x, y1 - tip.y)];
    };
    const [farWidth, farHead] = from(8000);
    expect(farWidth).toBe(2);
    expect(farHead).toBeCloseTo(6, 6);
    const [width, head] = from(1000);
    expect(head).toBeGreaterThan(13);
    expect(width).toBeCloseTo(3 * head / 13, 6);
  });

  it.each(['p2', 'p3', 'p4', 'walker'])('run all the way to %s while the pointer is on the attacker', defender => {
    const state = board(group('p1-bear', defender), group('p1-wolf', 'p2'));
    const t = setup(state);
    const standing = t.drawn();
    t.hover('p1-bear');
    const [arrow, other, ...more] = t.drawn();
    expect(more).toEqual([]);
    expect(other).toEqual(standing[1]);
    expect(length({ from: arrow!.from, to: t.front('p1-bear') })).toBeLessThan(0.01);
    if (defender === 'walker') expect(length({ from: arrow!.to, to: t.pos('walker') })).toBeCloseTo(58, 1);
    else expect(outside(arrow!.to, t.placard(defender))).toBeLessThanOrEqual(14.01);
    expect(arrow!.color).toBe(standing[0]!.color);
    expect(t.arrows()).toEqual([attacks('p1-bear', defender), attacks('p1-wolf', 'p2')]);
    t.hover();
    expect(t.drawn()).toEqual(standing);
  });

  it('are drawn again when the pointer comes or goes, though nothing else changes', () => {
    const t = setup(board(group('p1-bear', 'p3', 'p3-bear')));
    expect(t.arrows()).toEqual([attacks('p1-bear', 'p3')]);
    t.hover('p1-bear');
    expect(t.arrows()).toEqual([attacks('p1-bear', 'p3'), blocks('p3-bear', 'p1-bear')]);
    t.hover();
    expect(t.arrows()).toEqual([attacks('p1-bear', 'p3')]);
  });

  it.each(['p2', 'p3'])('join a blocker of %s, not straight across, to its attacker only under the pointer', defender => {
    const blocker = `${defender}-bear`;
    const t = setup(board(group('p1-bear', defender, blocker), group('p1-wolf', defender)));
    const standing = t.drawn();
    expect(standing).toHaveLength(2);
    for (const id of ['p1-bear', blocker]) {
      t.hover(id);
      expect(t.arrows()).toContainEqual(blocks(blocker, 'p1-bear'));
      expect(t.drawn().filter(l => l.color === HL_COMBAT)).toHaveLength(1);
      t.hover();
      expect(t.drawn()).toEqual(standing);
    }
    t.hover('p1-wolf');
    expect(t.arrows()).not.toContainEqual(blocks(blocker, 'p1-bear'));
  });

  it('join a blocker straight across to its attacker all the time', () => {
    const t = setup(board(group('p1-bear', 'p4', 'p4-bear')));
    const block = t.drawn().find(l => l.color === HL_COMBAT)!;
    expect(length({ from: block.from, to: t.pos('p4-bear') })).toBeLessThan(0.01);
    expect(length({ from: block.to, to: t.pos('p1-bear') })).toBeCloseTo(58, 1);
    expect(t.arrows()).toEqual([attacks('p1-bear', 'p4'), blocks('p4-bear', 'p1-bear')]);
  });

  it.each([2, 3])('join each of %i fanned blockers straight across to their attacker all the time', n => {
    const ids = Array.from({ length: n }, (_, i) => `blocker-${i}`);
    const state = board(group('p1-bear', 'p4', ...ids));
    state.players[3]!.battlefield.push(...ids.map(id => mkPerm('p4', { ...mkCreature(), id })));
    const t = setup(state);
    expect(new Set(ids.map(id => t.pos(id).x)).size).toBe(n);   // so not all at the attacker's x
    expect(t.arrows()).toEqual([attacks('p1-bear', 'p4'), ...ids.map(id => blocks(id, 'p1-bear'))]);
    const lines = t.drawn().filter(l => l.color === HL_COMBAT);
    expect(lines).toHaveLength(n);
    lines.forEach((line, i) => expect(length({ from: line.from, to: t.pos(ids[i]!) })).toBeLessThan(0.01));
  });

  const PLAYERS = ['p1', 'p2', 'p3', 'p4'];
  const PAIRS = PLAYERS.flatMap(a => PLAYERS.filter(d => d !== a).map(d => [a, d] as const));
  it.each(PAIRS)('never pass over a placard, nor a pointer over another card, when %s attacks %s', (attacker, defender) => {
    for (const n of [1, 12]) {
      const state = board();
      const army = (seat: Id): Id[] => {
        const cards = Array.from({ length: n }, (_, i) => mkPerm(seat, { ...mkCreature(), id: `${seat}-${i}` }));
        state.players.find(p => p.id === seat)!.battlefield.push(...cards);
        return cards.map(c => c.id);
      };
      const attackers = army(attacker), blockers = army(defender);
      state.combat = attackers.map((id, i) => group(id, defender, blockers[i]!));
      for (const slid of [0, STACK_SPAN_MAX / 2]) {
        const t = setup(state, slid);
        const home = seatLayouts(state).find(s => s.player.id === defender)!.placard;
        expect(Math.abs(t.placard(defender).x - home.x)).toBe(slid);
        const lines = t.drawn();
        const pointers = lines.filter(l => l.color === seatColorNumber(state, defender));
        expect(pointers).toHaveLength(n);
        pointers.forEach(({ path }, i) => {
          for (const [id, { pos: { x, y } }] of t.inner.actors) {
            if (id === attackers[i] || t.inner.actors.get(id)!.placement.zone !== 'battlefield') continue;
            const card = { x: x - CARD_W / 2, y: y - CARD_H / 2, w: CARD_W, h: CARD_H };
            expect(path.some(p => inside(p, card))).toBe(false);
          }
        });
        for (const { path } of lines) {
          for (const id of PLAYERS) expect(path.some(p => inside(p, t.placard(id)))).toBe(false);
        }
      }
    }
  });

  it('grow out of an attacker that is just declared, and stay', () => {
    const t = setup();
    t.scene.present(board(group('p1-bear', 'p2')), [
      { k: 'attack', attackerIds: ['p1-bear'], defenderId: 'p2' } as GameEvent,
    ]);
    expect(length(t.drawn()[0]!)).toBeLessThan(0.01);
    t.inner.director.tick(ATTACK_ARROW_GROW_MS / 2);
    const half = length(t.drawn()[0]!);
    expect(half).toBeGreaterThan(1);
    expect(half).toBeLessThan(ATTACK_POINTER - 1);
    t.settle();
    t.settle();
    expect(outside(t.pos('p1-bear'), t.strip('p1'))).toBe(0);
    expect(t.arrows()).toEqual([attacks('p1-bear', 'p2')]);
    expect(length(t.drawn()[0]!)).toBeCloseTo(ATTACK_POINTER, 2);
  });

  it('are left out for a creature or a target that is not on the table', () => {
    const t = setup(board(group('gone', 'p2'), group('p1-bear', 'nobody'), group('p1-wolf', 'p2', 'gone')));
    expect(t.arrows()).toEqual([attacks('p1-wolf', 'p2')]);
  });
});

describe('a lunge at a player', () => {
  /** How far my attacker lunges when it deals its damage to `defender`, and from where. */
  const lunge = (defender: Id) => {
    const state = board(group('p1-bear', defender));
    const t = setup(state);
    const punch = vi.spyOn(t.inner.actors.get('p1-bear')!, 'lunge');
    t.scene.present(structuredClone(state), [{ k: 'damage', targetId: defender, amount: 2, combat: true }]);
    t.settle();
    expect(punch).toHaveBeenCalledTimes(1);
    const [dx, dy] = punch.mock.calls[0]!;
    const from = t.pos('p1-bear'), target = middle(t.placard(defender));
    expect(Math.atan2(dy, dx)).toBeCloseTo(Math.atan2(target.y - from.y, target.x - from.x), 9);
    // How far short of the placard it is met at, along the way.
    const end = { x: from.x + dx, y: from.y + dy };
    const beyond = (by: number): Point => ({ x: end.x + dx / Math.hypot(dx, dy) * by, y: end.y + dy / Math.hypot(dx, dy) * by });
    return { t, beyond };
  };

  it('straight across stops at the rim of their placard', () => {
    const { t, beyond } = lunge('p4');
    expect(inside(beyond(13.9), t.placard('p4'))).toBe(false);
    expect(inside(beyond(14.1), t.placard('p4'))).toBe(true);
  });

  it.each(['p2', 'p3'])('beside or diagonal stops at the first placard on the way: %s', defender => {
    const { t, beyond } = lunge(defender);
    expect(inside(beyond(13.9), t.placard('p1'))).toBe(false);
    expect(inside(beyond(14.1), t.placard('p1'))).toBe(true);
  });
});
