// Dragging a battlefield card on the live scene: what is sent, and where the card
// ends up when the drag is confirmed, refused or undone.

import type { Texture } from 'pixi.js';
import type { GameState, Id, Permanent, PromptStoreState, Spot } from '@night/core';
import { snap, spotOf } from '@night/core/state/grid';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spotToWorld } from '../src/layout/board-rect';
import type { Point } from '../src/layout/types';
import { seatLayouts, TILE_H, TILE_W } from '../src/layout/world';
import { DROP_CONFIRM_MS, SPOT_MOVE_MS } from '../src/tuning';
import { mkCard, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { cardFace, mountScene, standInCanvas } from './scene-harness';

standInCanvas();

let now = 0;
beforeEach(() => { now = 1000; vi.spyOn(performance, 'now').mockImplementation(() => now); });
afterEach(() => { vi.restoreAllMocks(); });

const land = mkPerm('p1', mkCard('Forest', ['LAND'], { id: 'land' }));
const bear = mkPerm('p1', { ...mkCreature('Bear'), id: 'bear' });
const aura: Permanent = { ...mkPerm('p1', mkCard('Aura', ['ENCHANTMENT'], { id: 'aura' })), attachedTo: 'bear' };
const theirs = mkPerm('p2', { ...mkCreature('Wolf'), id: 'theirs' });
const board = (mine: Permanent[] = [land, bear, aura], more: Partial<GameState> = {}): GameState => mkState([
  mkPlayer('p1', 'You', { human: true, handSize: 0, battlefield: mine }),
  mkPlayer('p2', 'Ana', { handSize: 0, battlefield: [theirs] }),
], 'p1', more);

const HOME: Record<Id, Spot> = {
  land: { seat: 'p1', ...spotOf(22, 27) }, bear: { seat: 'p1', ...spotOf(30, 11) }, theirs: { seat: 'p2', ...spotOf(37, 11) },
};
const asking = (pending?: object): PromptStoreState =>
  ({ selected: [], inflight: false, cantPay: [], pending } as unknown as PromptStoreState);
const PRIORITY = asking({
  kind: 'priority', promptId: 1, message: '', canPass: true, playable: { land: [{ kind: 'mana', text: 'Add {G}' }] },
});
const TARGETS = asking({ kind: 'chooseTargets', promptId: 2, message: '', min: 1, max: 1, candidates: ['theirs'] });

type Move = [id: Id, u: number, v: number, final: boolean];

function setup(prompt = PRIORITY, face?: Texture) {
  const t = mountScene(face);
  let reply: () => Promise<void> | undefined = () => Promise.resolve();
  const onMoveCard = vi.fn((..._: Move) => reply());
  const onObjectClick = vi.fn();
  const onPointTarget = vi.fn();
  Object.assign(t.scene, { onMoveCard, onObjectClick, onPointTarget });
  let spots = HOME;
  t.scene.setSpots(spots, 0);
  t.scene.present(board());
  t.scene.setPrompt(prompt);
  t.settle();
  const scene = t.scene as unknown as {
    pointer: { x: number; y: number }; drag?: { mode: string }; endDrag(e: unknown): void; interrupt(): void;
    held: Map<Id, Spot>;
  };
  const tick = (ms = 16): void => { now += ms; t.inner.director.tick(ms); };
  const pos = (id: Id) => ({ ...t.inner.actors.get(id)!.pos });
  const center = (id: Id) => {
    const b = t.boundsOf(t.inner.actors.get(id)!);
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  };
  const fire = (type: string, id: Id, pointerType = 'mouse'): void => {
    t.emit(t.inner.actors.get(id)!, type, { button: 0, buttons: 1, pointerType, global: scene.pointer });
  };
  const press = (id: Id, pointerType?: string): void => { scene.pointer = center(id); fire('pointerdown', id, pointerType); };
  const by = (dx: number, dy: number): void => {
    scene.pointer = { x: scene.pointer.x + dx, y: scene.pointer.y + dy };
    tick();
  };
  /** Pixi's tap comes before the scene's own pointerup, as in the browser. */
  const release = (id: Id): void => {
    fire('pointertap', id);
    scene.endDrag({ clientX: scene.pointer.x, clientY: scene.pointer.y });
  };
  /** A table.placed as the feed hands it on: a new spot object for each card. */
  const placed = (moved: Record<Id, Spot>, own?: 'live' | 'final'): void => {
    spots = { ...spots, ...structuredClone(moved) };
    t.scene.setSpots(spots, SPOT_MOVE_MS, own);
  };
  const expectAt = (id: Id, spot: Spot): void => {
    const at = spotToWorld(seatLayouts(board()), spot)!;
    expect(pos(id).x).toBeCloseTo(at.x, 3);
    expect(pos(id).y).toBeCloseTo(at.y, 3);
  };
  const sent = (final: boolean): Move[] => onMoveCard.mock.calls.filter(c => c[3] === final);
  const lastSpot = (): Spot => { const [, u, v] = onMoveCard.mock.lastCall!; return { seat: 'p1', u, v }; };
  return {
    ...t, inScene: scene, tick, pos, center, fire, press, by, release, placed, expectAt, sent, lastSpot,
    onMoveCard, onObjectClick, onPointTarget,
    replyWith: (r: typeof reply) => { reply = r; },
  };
}

describe('dragging my permanent', () => {
  it.each([['plain priority', PRIORITY], ['nothing asked', asking()]])(
    'follows the pointer and ends in one final move, with %s', (_, prompt) => {
      const t = setup(prompt);
      const from = t.pos('bear');
      t.press('bear');
      for (let i = 0; i < 12; i++) t.by(10, 5);
      expect(t.pos('bear').x).toBeGreaterThan(from.x + 50);
      const live = t.sent(false).length;
      expect(live).toBeGreaterThan(1);
      expect(live).toBeLessThanOrEqual(1 + Math.floor(12 * 16 / 50));
      t.release('bear');
      t.tick();
      expect(t.sent(true)).toHaveLength(1);
      expect(t.onMoveCard.mock.lastCall![3]).toBe(true);
      t.expectAt('bear', t.lastSpot());
      expect(t.onObjectClick).not.toHaveBeenCalled();
    });

  it('is moved by a pen as by a mouse', () => {
    const t = setup();
    t.press('land', 'pen');
    expect(t.inScene.drag?.mode).toBe('move');
    t.by(80, 0);
    t.release('land');
    expect(t.sent(true).map(([id]) => id)).toEqual(['land']);
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });

  it('keeps the point it was grabbed by under the pointer', () => {
    const t = setup(PRIORITY, cardFace());
    const { x, y } = t.pos('bear');
    const { toScreen } = t.scene.scene();
    // Pressed at its lower right and taken 4 tiles across and 2 down, it goes as far.
    t.inScene.pointer = toScreen!({ x: x + 45, y: y + 40 })!;
    t.fire('pointerdown', 'bear');
    t.inScene.pointer = toScreen!({ x: x + 45 + 4 * TILE_W, y: y + 40 + 2 * TILE_H })!;
    t.tick();
    expect(t.pos('bear').x - x).toBeCloseTo(4 * TILE_W, 6);
    expect(t.pos('bear').y - y).toBeCloseTo(2 * TILE_H, 6);
  });

  it('stops at the edge of my board', () => {
    const t = setup();
    t.press('bear');
    t.by(2000, -900);
    t.release('bear');
    const [, u, v] = t.sent(true)[0]!;
    expect({ u, v }).toEqual(spotOf(75, 0));
  });

  it('is sent to the grid point nearest to where it is held, live and dropped', () => {
    const t = setup();
    const held = t.pos('bear');
    t.press('bear');
    const toWorld = (): Point => t.inner.world.toWorld(t.inScene.pointer)!;
    const from = toWorld();
    const expectNearest = (final: boolean): void => {
      const [, u, v, last] = t.onMoveCard.mock.lastCall!;
      expect(last).toBe(final);
      expect(snap(u, v)).toStrictEqual({ u, v });
      const to = toWorld(), sent = spotToWorld(seatLayouts(board()), { seat: 'p1', u, v })!;
      expect(Math.abs(sent.x - (held.x + to.x - from.x))).toBeLessThanOrEqual(TILE_W / 2);
      expect(Math.abs(sent.y - (held.y + to.y - from.y))).toBeLessThanOrEqual(TILE_H / 2);
    };
    for (const [dx, dy] of [[31, 12], [47, -23], [-90, 38]] as const) {
      t.by(dx, dy);
      t.tick(50);
      expectNearest(false);
    }
    t.release('bear');
    expectNearest(true);
  });

  it('takes its attachments along', () => {
    const t = setup();
    const gap = () => t.pos('aura').x - t.pos('bear').x;
    const before = gap();
    t.press('bear');
    t.by(60, 0);
    expect(gap()).toBeCloseTo(before, 3);
  });

  it('stays in hand when the table itself places it, even with the pointer off the canvas', () => {
    const t = setup();
    t.press('bear');
    t.by(80, 0);
    const held = t.pos('bear');
    Object.assign(t.inScene, { pointer: undefined });
    t.placed({ bear: { seat: 'p1', u: 0.1, v: 0.1 } });
    t.settle();
    expect(t.pos('bear')).toEqual(held);
  });

  it('is left alone by whatever else is placed meanwhile', () => {
    const t = setup();
    t.press('bear');
    t.by(80, 0);
    const held = t.pos('bear');
    t.placed({ bear: { seat: 'p1', u: 0.1, v: 0.1 } }, 'live');      // my own live move, late
    const wolf = { seat: 'p2', u: 0.8, v: 0.5 };
    t.placed({ theirs: wolf });
    t.scene.present(board(), [{ k: 'tap', objectId: 'theirs', forMana: false }]);
    for (let i = 0; i < 30; i++) {
      t.tick();
      expect(t.pos('bear')).toEqual(held);
    }
    t.expectAt('theirs', wolf);
  });
});

describe('a press that moves nothing', () => {
  it('still clicks when it never leaves the slop', () => {
    const t = setup(PRIORITY, cardFace());
    t.press('land');
    t.by(3, 0);
    t.release('land');
    expect(t.onObjectClick.mock.calls).toEqual([['land']]);
    expect(t.onMoveCard).not.toHaveBeenCalled();
  });

  it.each(['theirs', 'aura'])('sends nothing for %s', id => {
    const t = setup();
    t.press(id);
    t.by(80, 0);
    t.release(id);
    expect(t.onMoveCard).not.toHaveBeenCalled();
    t.expectAt('bear', HOME['bear']!);
  });

  it('still points during a target pick', () => {
    const t = setup(TARGETS);
    t.press('bear');
    expect(t.inScene.drag?.mode).toBe('point');
    t.by(80, 0);
    t.release('bear');
    expect(t.onMoveCard).not.toHaveBeenCalled();
    t.expectAt('bear', HOME['bear']!);
  });

  it('does not pick up an attacker, a card in flight, or anything while Quick Tap collects', () => {
    const fighting = setup();
    fighting.scene.present(board(undefined, {
      combat: [{ attackerIds: ['bear'], blockerIds: [], defenderId: 'p2', blocked: false }],
    }));
    fighting.settle();
    const flying = setup();
    flying.placed({ bear: { seat: 'p1', u: 0.9, v: 0.4 } });
    const collecting = setup();
    collecting.scene.beginQuickTapSelect();
    for (const t of [fighting, flying, collecting]) {
      t.press('bear');
      expect(t.inScene.drag).toBeUndefined();
    }
  });
});

describe('a dropped card', () => {
  const dropped = (reply: () => Promise<void> | undefined = () => Promise.resolve()) => {
    const t = setup();
    t.press('bear');
    t.by(80, 0);
    t.placed({ bear: t.lastSpot() }, 'live');
    t.by(80, 0);
    t.replyWith(reply);
    const stored = t.lastSpot();
    t.release('bear');
    return { ...t, stored, drop: t.lastSpot() };
  };

  it('stays put through late live moves until its own final comes back', () => {
    const t = dropped();
    t.placed({ bear: t.stored }, 'live');
    t.tick();
    t.expectAt('bear', t.drop);
    t.placed({ bear: t.drop }, 'final');
    t.tick();
    t.expectAt('bear', t.drop);
    const next = { seat: 'p1', u: 0.2, v: 0.2 };        // confirmed, so the table moves it again
    t.placed({ bear: next });
    t.tick(SPOT_MOVE_MS);
    t.expectAt('bear', next);
  });

  it('is not pulled back by the echo of an earlier drop', () => {
    const t = dropped();
    t.press('bear');
    t.by(-60, 0);
    t.release('bear');
    const second = t.lastSpot();
    expect(second).not.toEqual(t.drop);
    t.placed({ bear: t.drop }, 'final');
    t.settle();
    t.expectAt('bear', second);
    t.placed({ bear: second }, 'final');
    t.settle();
    t.expectAt('bear', second);
    expect(t.inScene.held.size).toBe(0);
  });

  it.each([
    ['refused', () => Promise.reject(new Error('BAD_MESSAGE')), 0],
    ['not sent', () => undefined, 0],
    ['never confirmed', () => new Promise<void>(() => {}), DROP_CONFIRM_MS],
  ])('goes back to where the table has it when the move is %s', async (_, reply, wait) => {
    const t = dropped(reply);
    await Promise.resolve();
    await Promise.resolve();
    t.tick(wait);
    t.settle();
    t.expectAt('bear', t.stored);
  });
});

describe('a cancelled drag', () => {
  type T = ReturnType<typeof setup>;
  const cancels: [string, (t: T) => void][] = [
    ['a prompt', t => t.scene.setPrompt(TARGETS)],
    ['Escape', t => expect(t.scene.cancelCardMove()).toBe(true)],
    ['Quick Tap', t => t.scene.beginQuickTapSelect()],
    ['the window losing focus', t => t.inScene.interrupt()],
    ['combat', t => t.scene.setPrompt(asking({
      kind: 'priority', promptId: 3, playable: {}, combat: { role: 'attackers', candidates: ['bear'], declared: [] },
    }))],
  ];

  it.each(cancels)('goes home for every seat on %s', (_, cancel) => {
    const t = setup();
    t.press('bear');
    t.by(80, 0);
    expect(t.sent(false).length).toBeGreaterThan(0);
    t.placed({ bear: t.lastSpot() }, 'live');
    cancel(t);
    t.release('bear');
    expect(t.sent(true)).toEqual([['bear', HOME['bear']!.u, HOME['bear']!.v, true]]);
    expect(t.onObjectClick).not.toHaveBeenCalled();
    t.settle();
    t.expectAt('bear', HOME['bear']!);
  });

  it('is over for good once the window lost focus and the release never came', () => {
    const t = setup();
    t.press('bear');
    t.by(80, 0);
    t.inScene.interrupt();
    expect(t.inScene.drag).toBeUndefined();
    t.placed({ bear: HOME['bear']! }, 'final');
    expect(t.inScene.held.size).toBe(0);
    t.onMoveCard.mockClear();
    t.by(80, 0);
    t.settle();
    expect(t.onMoveCard).not.toHaveBeenCalled();
    t.expectAt('bear', HOME['bear']!);
  });

  it('ends at the next press, which does nothing else, when the release was lost', () => {
    const t = setup();
    t.press('land');
    t.by(80, 0);
    t.press('land');
    expect(t.inScene.drag).toBeUndefined();
    t.release('land');
    expect(t.sent(true)).toEqual([['land', HOME['land']!.u, HOME['land']!.v, true]]);
    expect(t.onObjectClick).not.toHaveBeenCalled();
    t.placed({ land: HOME['land']! }, 'final');
    expect(t.inScene.held.size).toBe(0);
    t.settle();
    t.expectAt('land', HOME['land']!);
    t.press('land');                    // and the one after is a click again
    t.release('land');
    expect(t.onObjectClick.mock.calls).toEqual([['land']]);
  });

  it('sends nothing when the other seats never saw it move', () => {
    const t = setup();
    t.replyWith(() => undefined);     // offline throughout
    t.press('bear');
    t.by(80, 0);
    t.onMoveCard.mockClear();
    t.scene.setPrompt(TARGETS);
    t.tick();
    expect(t.onMoveCard).not.toHaveBeenCalled();
    t.settle();
    t.expectAt('bear', HOME['bear']!);
  });

  it('goes home here when the connection drops mid-drag', () => {
    const t = setup();
    t.press('bear');
    t.by(80, 0);
    t.placed({ bear: t.lastSpot() }, 'live');
    t.replyWith(() => undefined);
    t.scene.setPrompt(TARGETS);
    t.settle();
    t.expectAt('bear', HOME['bear']!);
  });

  it.each([
    ['left the battlefield', board([land])],
    ['became attached', board([land, { ...bear, attachedTo: 'land' }])],
    ['changed controller', mkState([
      mkPlayer('p1', 'You', { human: true, handSize: 0, battlefield: [land] }),
      mkPlayer('p2', 'Ana', { handSize: 0, battlefield: [theirs, { ...bear, controllerId: 'p2' }] }),
    ], 'p1')],
  ])('sends nothing when the card %s', (_, next) => {
    const t = setup();
    t.press('bear');
    t.by(80, 0);
    t.onMoveCard.mockClear();
    t.scene.present(next);
    t.tick();
    t.inScene.endDrag({ clientX: 0, clientY: 0 });
    expect(t.inScene.drag).toBeUndefined();
    expect(t.onMoveCard).not.toHaveBeenCalled();
  });

  it('leaves the click alone when nothing had moved yet', () => {
    const t = setup();
    expect(t.scene.cancelCardMove()).toBe(false);
    t.press('bear');
    t.scene.setPrompt(asking({ kind: 'chooseTargets', promptId: 2, message: '', min: 1, max: 1, candidates: ['bear'] }));
    t.tick();
    t.release('bear');
    expect(t.onObjectClick.mock.calls).toEqual([['bear']]);
    expect(t.onMoveCard).not.toHaveBeenCalled();
  });
});

it('a card sliding to a new spot counts as the table animating', () => {
  const t = setup();
  expect(t.scene.scene().animating).toBe(false);
  t.placed({ theirs: { seat: 'p2', u: 0.9, v: 0.4 } });
  expect(t.scene.scene().animating).toBe(true);
  t.tick(SPOT_MOVE_MS);
  expect(t.inner.actors.get('theirs')!.animating).toBe(false);
  expect(t.inner.world.sharpening).toBe(true);   // the badges of a card just moved are seen to next
  t.tick();
  t.tick();
  expect(t.scene.scene().animating).toBe(false);
});
