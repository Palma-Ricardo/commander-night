// A hand card or the commander dragged over the 3D table, on a scene in node: above the
// hand's band it is a card of that table, held square to the camera under the pointer.

import type { GameEvent, GameState, Id, PromptStoreState, StackItem } from '@night/core';
import type { ScenePose } from '@night/core/harness';
import { EventBoundary, Texture, TextureSource, type Container, type Graphics } from 'pixi.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CAMERA_SWING_MS } from '../src/camera/pose';
import type { Point } from '../src/layout/types';
import { MIDDLE } from '../src/layout/world';
import { WORLD_HAND } from '../src/layout/world-hand';
import type { CardActor } from '../src/render/CardActor';
import type { CardPose } from '../src/render/card-pose';
import { setHandOffset } from '../src/scene/carousel-store';
import { HL_ACTION, HL_CAST } from '../src/scene/interaction';
import { CAST_THRESHOLD, DRAG_HOME_MS, MOVE_FALL_MS, MOVE_LIFT } from '../src/tuning';
import { inRoom, mkCard, mkCreature, mkPerm, mkPlayer, mkState, MY_MAT_X } from './helpers';
import { cardFace, mountScene, standInCanvas, world3d } from './scene-harness';

standInCanvas();
beforeEach(() => { vi.spyOn(performance, 'now').mockReturnValue(1000); });
afterEach(() => { vi.restoreAllMocks(); setHandOffset(0); });

const VP = { w: 1600, h: 900 };
const LINE = 702;                       // the hand band's top
const CARD = { w: 200 * 198 * 0.9 / 280, h: 198 * 0.9 };   // in the row: 127.3 × 178.2

const HAND = ['a', 'b', 'c', 'd'];
const COMMANDER = { ...mkCreature('Boss'), id: 'boss', kind: 'commander' as const };
const table = (edit: (s: GameState) => void = () => {}, hand: Id[] = HAND): GameState => {
  const s = mkState(['p1', 'p2', 'p3', 'p4'].map(id => mkPlayer(id, id, {
    human: id === 'p1', handSize: id === 'p1' ? hand.length : 3, commandZone: id === 'p1' ? [COMMANDER] : [],
    battlefield: [mkPerm(id, { ...mkCreature(), id: `${id}-bear` })],
  })), 'p1', { stack: [] });
  s.me.hand = hand.map(id => mkCard(id, ['SORCERY'], { id }));
  edit(s);
  return s;
};
const without = (id: Id): Id[] => HAND.filter(h => h !== id);
const move = (objectId: Id, from: string, to: string, verb: string): GameEvent =>
  ({ k: 'move', objectId, from, to, verb }) as GameEvent;
const cast = (id: Id, from = 'hand'): GameEvent[] =>
  [move(id, from, 'stack', 'cast'), { k: 'stackLink', stackId: `s-${id}`, objectId: id }];
const spell = (id: Id, card = mkCard(id, ['SORCERY'], { id })): StackItem =>
  ({ id: `s-${id}`, kind: 'spell', controllerId: 'p1', text: [], card });
const play = [{ kind: 'cast', text: '' }];
const PRIORITY = {
  selected: [], inflight: false, cantPay: [],
  pending: { kind: 'priority', promptId: 1, message: '', canPass: true, playable: { b: play, boss: play } },
} as unknown as PromptStoreState;

interface Glue {
  pointer: Point | undefined; drag?: { moved: boolean }; painted?: unknown;
  screenActors: { children: unknown[] }; handMirrors: Map<string, unknown>; fanShown: Set<string>;
  tick(dtMs: number): void; endDrag(e: object): void; cancelDrag(): void; interrupt(): void;
  lookDown(e: object, p: Point): boolean; lookMove(e: object, p: Point): boolean;
}

function setup({ prompt = PRIORITY } = {}) {
  const t = mountScene(cardFace(), { world: world3d(VP.w, VP.h) });
  const onObjectClick = vi.fn(), onReorderHand = vi.fn((order: Id[]) => t.scene.setHandOrder(order));
  Object.assign(t.scene, { onObjectClick, onReorderHand });
  (t.inner.app as { screen: object }).screen = { width: VP.w, height: VP.h };
  t.inner.director.setViewport(VP);
  const glue = t.scene as unknown as Glue;
  t.scene.present(table());
  t.scene.setPrompt(prompt);
  t.scene.showTable();
  const run = (ms: number, each: () => void = () => {}): void => {
    for (let i = 0; i < ms; i += 16) { glue.tick(16); each(); }
  };
  run(1000);
  const actor = (id: Id): CardActor => [...t.inner.actors.values()].find(a => a.objectId === id)!;
  const cards3d = (): Map<string, unknown> | undefined =>
    (t.inner.world as unknown as { cards?: Map<string, unknown> }).cards;
  /** What the table was last told of a card. */
  const put = (key: string): CardPose | undefined => (cards3d()?.get(key) as { pose: CardPose } | undefined)?.pose;
  /** Where the card is drawn: a sprite with its hover, or a card of the table. */
  const drawn = (id: Id): { x: number; y: number; w: number; h: number } => {
    const { left, top, width, height } = t.boundsOf(actor(id));
    return { x: left + width / 2, y: top + height / 2, w: width, h: height };
  };
  /** Which of the two draws it now; exactly one does. In the row it has a second drawing in
   *  the hand's fan on the table, and nowhere else. */
  const where = (id: Id): 'screen' | 'table' => {
    const a = actor(id);
    const screen = a.space === 'screen' && glue.screenActors.children.includes(a.view);
    const stray = a.space === 'world' && glue.screenActors.children.includes(a.view);
    const inFan = glue.handMirrors.has(a.key);
    expect(inFan, `${id} is in the fan while it is in the row`).toBe(screen && a.placement.zone === 'hand');
    if (inFan) expect(cards3d()!.has(a.key), `${id} is on the table while the fan shows it`).toBe(glue.fanShown.has(a.key));
    const onTable = !inFan && cards3d()?.has(a.key) === true;
    expect(stray, `${id} left its sprite behind`).toBe(false);
    expect(screen, `${id} is drawn once`).toBe(!onTable);
    expect(t.scene.scene().actors.filter(s => s.objectId === id)).toHaveLength(1);
    return onTable ? 'table' : 'screen';
  };
  const fire = (id: Id, type: string, pointerType = 'mouse'): void =>
    t.emit(actor(id), type, { button: 0, buttons: 1, pointerId: 1, pointerType, global: glue.pointer });
  const press = (id: Id, pointerType?: string): void => {
    const { x, y } = drawn(id);
    glue.pointer = { x, y };
    fire(id, 'pointerdown', pointerType);
  };
  const to = (x: number, y: number): void => { glue.pointer = { x, y }; glue.tick(16); };
  const release = (): void => { const { x, y } = glue.pointer!; glue.endDrag({ clientX: x, clientY: y }); };
  /** Under the pointer, as large as in the row, drawn once. */
  const expectHeld = (id: Id, at = glue.pointer!, within = 1e-6): void => {
    const seen = drawn(id);
    expect(Math.hypot(seen.x - at.x, seen.y - at.y), `${id} is at the pointer`).toBeLessThan(within);
    expect(Math.abs(seen.w - CARD.w)).toBeLessThan(0.5);
    expect(Math.abs(seen.h - CARD.h)).toBeLessThan(0.5);
    where(id);
  };
  const expectHome = (id: Id): void => {
    run(DRAG_HOME_MS + 200);
    const a = actor(id);
    expect(where(id)).toBe('screen');
    expect(a.placement.layer ?? 0).toBe(0);
    expect(a.pos.x).toBeCloseTo(a.placement.x, 6);
    expect(a.pos.y).toBeCloseTo(a.placement.y, 6);
    expect(a.scaleNow).toBeCloseTo(a.placement.scale, 9);
    expect(a.yawNow).toBeCloseTo(a.placement.rotation, 9);
    expect(glue.drag).toBeUndefined();
  };
  const shown = (): Id[] => HAND.filter(id => actor(id)?.placement.zone === 'hand')
    .sort((x, y) => actor(x).placement.x - actor(y).placement.x);
  return { ...t, glue, run, put, actor, drawn, where, fire, press, to, release, expectHeld, expectHome, shown, onObjectClick, onReorderHand };
}
type T = ReturnType<typeof setup>;

const near = (got: readonly number[], want: readonly number[], within: number): void =>
  got.forEach((v, i) => expect(Math.abs(v - want[i]!), `${got} is ${want}`).toBeLessThan(within));

const FREE: ScenePose = { eye: inRoom({ x: 1258, y: 700, z: 2100 }), yaw: 0.35, pitch: -0.52, fovY: 0.87 };
const VIEWS: [string, (t: T) => void][] = [
  ['the whole table', () => {}],
  ['my seat', t => t.scene.focusSeat(0)],
  ['my neighbor’s seat', t => t.scene.focusSeat(3)],
  ['a far seat', t => t.scene.focusSeat(2)],
  ['a free pose', t => t.scene.scene().setPose!(FREE)],
];

describe('the swap line', () => {
  it.each(VIEWS)('is crossed both ways without a jump, seen from %s', (_, look) => {
    const t = setup();
    look(t);
    t.run(1000);
    t.press('b');
    const up = Array.from({ length: 6 }, (__, i) => 714 - 8 * i);     // 714 … 674
    const sides = [...up, 680, 600, 300, 680, ...[...up].reverse(), 722].map(y => {
      t.to(800, y);
      t.expectHeld('b');
      return t.where('b');
    });
    expect(sides.slice(0, up.length)).toEqual(up.map(y => (y < LINE - 12 ? 'table' : 'screen')));
    expect(sides.slice(-4)).toEqual(['table', 'table', 'screen', 'screen']);   // 698, 706, 714, 722
  });

  it.each(VIEWS)('puts the card’s corners on the sprite’s, seen from %s', (_, look) => {
    const t = setup();
    look(t);
    t.run(1000);
    t.press('b');
    t.to(700, 691);
    const { left, top, width, height } = t.boundsOf(t.actor('b'));
    expect(t.where('b')).toBe('screen');
    t.to(700, 689);
    expect(t.where('b')).toBe('table');
    const quad = t.inner.world.cardQuad(t.actor('b').key)!;
    const want = [[left, top], [left + width, top], [left + width, top + height], [left, top + height]];
    quad.forEach((c, i) => expect(Math.hypot(c.x - want[i]![0]!, c.y + 2 - want[i]![1]!)).toBeLessThan(1e-6));
  });

  it('is not crossed again and again by a pointer that rests or shakes on it', () => {
    const t = setup();
    t.press('b');
    for (const y of [690, 702, 714]) {
      let swaps = 0, last = t.where('b');
      for (let i = 0; i < 30; i++) {
        t.to(800 + i % 2, y + (i % 3) - 1);
        t.expectHeld('b');
        const now = t.where('b');
        if (now !== last) swaps += 1;
        last = now;
      }
      expect(swaps, `at ${y}`).toBeLessThanOrEqual(1);
    }
  });

  it('is crossed by a card still shrinking from its hover without a jump', () => {
    const t = setup();
    t.glue.pointer = { x: t.drawn('b').x, y: t.drawn('b').y };
    t.fire('b', 'pointerover');
    t.run(400);
    t.press('b');
    t.to(800, 691);
    const before = t.drawn('b');
    expect(before.w).toBeGreaterThan(CARD.w * 1.2);
    t.actor('b').update(0);                    // the same moment, two px on
    t.glue.pointer = { x: 800, y: 689 };
    t.glue.tick(0);
    expect(t.where('b')).toBe('table');
    const after = t.drawn('b');
    expect(after.y).toBeCloseTo(before.y - 2, 6);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.w).toBeCloseTo(before.w, 6);
    t.glue.tick(16);
    const high = t.drawn('b');
    t.release();                               // and back
    t.glue.tick(0);
    expect(t.where('b')).toBe('screen');
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(t.drawn('b')[k]).toBeCloseTo(high[k], 6);
    t.expectHome('b');
  });

  // The row is drawn over the 3D table: without a hole in it the card would drop behind it.
  it.each(VIEWS)('is crossed without going behind the row, seen from %s', (_, look) => {
    const t = setup();
    const row = t.glue.screenActors as unknown as Container & { _maskOptions: { inverse: boolean } };
    /** The row is drawn everywhere but where the card is seen. */
    const expectHole = (id: Id): void => {
      const mask = row.mask as Graphics;
      const { width, height } = mask.context.bounds;
      const { position: at, scale } = mask;
      const seen = t.drawn(id);
      expect(row._maskOptions.inverse).toBe(true);
      near([at.x, at.y, width * scale.x, height * scale.y], [seen.x, seen.y, seen.w, seen.h], 1e-3);
    };
    const expectWhole = (): void => {
      expect(row.mask ?? undefined).toBeUndefined();
      // Off duty, a mask is drawn like anything else.
      expect((t.scene as unknown as { heldWindow: Graphics }).heldWindow.context.instructions).toEqual([]);
    };
    look(t);
    t.run(1000);
    t.glue.pointer = { x: t.drawn('b').x, y: t.drawn('b').y };
    t.fire('b', 'pointerover');                // still large from its hover at the first of them
    t.run(400);
    t.press('b');
    t.to(800, 691);
    expectWhole();
    for (const y of [689, 650, 700, 713]) { t.to(800, y); t.run(48, () => expectHole('b')); }
    const hits = new EventBoundary() as unknown as { hitPruneFn(c: Container, at: Point): boolean };
    expect(hits.hitPruneFn(row, { x: 100, y: 850 }), 'the row is still there to press').toBe(false);
    t.to(800, 715);
    expectWhole();
    t.to(800, 650);
    expectHole('b');
    t.release();
    t.glue.tick(0);
    expectWhole();
    t.expectHome('b');
  });

  // A card that the game takes from my hand flies on from there, still before its neighbors.
  it.each([['the graveyard', 'discard'], ['the pile', 'cast']])('stays open for a card on its way to %s until it is clear of the row', (_, how) => {
    const t = setup();
    const { heldWindow, screenActors } = t.scene as unknown as { heldWindow: Graphics; screenActors: Container };
    t.press('b');
    t.to(800, 650);
    t.to(800, 700);
    if (how === 'cast') t.scene.present(table(s => { s.stack = [spell('b')]; }, without('b')), cast('b'));
    else {
      t.scene.present(table(s => { s.players[0]!.graveyard = [mkCard('b', ['SORCERY'], { id: 'b' })]; }, without('b')),
        [move('b', 'hand', 'graveyard', 'discard')]);
    }
    expect(t.glue.drag).toBeUndefined();
    let over = 0;
    for (let ms = 0; ms < 600; ms += 1) {     // it is clear of the row within a frame
      t.glue.tick(1);
      const { x, y, h } = t.drawn('b');
      if (y + h / 2 <= LINE + 2) continue;
      over += 1;
      expect(screenActors.mask).toBe(heldWindow);
      expect(Math.hypot(heldWindow.position.x - x, heldWindow.position.y - y)).toBeLessThan(3);
      const outline = heldWindow.context.bounds;
      expect(Math.abs(outline.height * heldWindow.scale.y - h)).toBeLessThan(5);   // it begins to lean
    }
    expect(over).toBeGreaterThan(0);
    expect(screenActors.mask ?? undefined).toBeUndefined();
    expect(heldWindow.context.instructions).toEqual([]);
  });

  it('has its hole drawn once, and then only moved', () => {
    const t = setup();
    const { heldWindow } = t.scene as unknown as { heldWindow: Graphics };
    const drawn = vi.spyOn(heldWindow, 'roundRect');
    t.press('b');
    for (const y of [680, 600, 500, 650]) t.to(800 + y / 10, y);
    expect(drawn).toHaveBeenCalledTimes(1);
    expect(heldWindow.position.x).toBeCloseTo(865, 6);
    t.actor('b').setTexture(new Texture({ source: new TextureSource({ width: 200, height: 160 }) }));
    t.to(800, 600);
    expect(drawn).toHaveBeenCalledTimes(2);
    t.to(800, 740);
    t.to(800, 600);
    expect(drawn).toHaveBeenCalledTimes(3);
  });
});

describe('letting go', () => {
  it.each(VIEWS)('between the lines is no cast, seen from %s', (_, look) => {
    const t = setup();
    look(t);
    t.run(1000);
    t.press('b');
    const { x } = t.glue.pointer!;
    t.to(x, 650);
    expect(t.where('b')).toBe('table');
    const held = t.drawn('b');
    t.release();
    t.glue.tick(0);
    expect(t.where('b')).toBe('screen');       // at once, and where it was
    for (const k of ['x', 'y', 'w', 'h'] as const) expect(t.drawn('b')[k]).toBeCloseTo(held[k], 6);
    t.expectHome('b');
    expect(t.onObjectClick).not.toHaveBeenCalled();
    expect(t.onReorderHand).not.toHaveBeenCalled();
  });

  it('above the cast line casts, once', () => {
    const t = setup();
    t.press('b');
    t.to(800, 590);
    expect(t.onObjectClick).not.toHaveBeenCalled();
    t.release();
    expect(t.onObjectClick.mock.calls).toEqual([['b']]);
    t.release();                               // a second pointerup: no drag is left
    t.expectHome('b');                         // no word from the server: back in the row
    expect(t.onObjectClick).toHaveBeenCalledTimes(1);
  });

  it('above the cast line sends nothing for a card that can’t be cast', () => {
    const t = setup();
    t.press('d');
    t.to(800, 300);
    expect(t.where('d')).toBe('table');
    t.release();
    t.expectHome('d');
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });

  it('between the lines over another slot reorders, once', () => {
    const t = setup();
    const slot = t.actor('d').placement.x;
    t.press('b');
    t.to(slot, 650);
    expect(t.where('b')).toBe('table');
    expect(t.shown()).toEqual(['a', 'c', 'd', 'b']);   // the row makes room already
    t.run(300, () => t.expectHeld('b'));
    t.release();
    expect(t.onReorderHand.mock.calls).toEqual([[['a', 'c', 'd', 'b']]]);
    t.expectHome('b');
    expect(t.shown()).toEqual(['a', 'c', 'd', 'b']);
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });

  it.each([
    ['the window loses the focus', (t: T) => t.glue.interrupt()],
    ['Quick Tap begins', (t: T) => t.scene.beginQuickTapSelect()],
    ['another press comes', (t: T) => t.fire('b', 'pointerdown')],
  ])('goes home without an answer when %s', (_, stop) => {
    const t = setup();
    t.press('b');
    t.to(800, 300);
    stop(t);
    t.release();
    t.expectHome('b');
    expect(t.onObjectClick).not.toHaveBeenCalled();
    expect(t.onReorderHand).not.toHaveBeenCalled();
  });
});

describe('while it is held', () => {
  it('stays through draws, an opponent’s and my own', () => {
    for (const y of [650, 740]) {              // on the table, and in the row
      const t = setup();
      t.press('b');
      t.to(800, y);
      const more = table(s => { s.players[1]!.handSize = 4; });
      t.scene.present(more, [{ k: 'hidden', playerId: 'p2', from: 'library', to: 'hand', count: 1, verb: 'draw' } as GameEvent]);
      t.expectHeld('b');
      t.run(600, () => t.expectHeld('b'));
      t.scene.present(table(s => { s.players[1]!.handSize = 4; }, [...HAND, 'e']), [move('e', 'library', 'hand', 'draw')]);
      t.expectHeld('b');
      t.run(600, () => t.expectHeld('b'));
      t.scene.present(table(undefined, [...HAND, 'e', 'f']));                  // and one without events
      if (y < LINE) t.expectHeld('b');         // a sprite is back under the pointer with the next frame
      t.run(100, () => t.expectHeld('b'));
      expect(t.where('b')).toBe(y < LINE ? 'table' : 'screen');
      t.release();
      t.expectHome('b');
    }
  });

  it('is let go when it is discarded, and flies from the pointer', () => {
    for (const [id, y] of [['b', 650], ['b', 300], ['d', 300], ['b', 740]] as const) {
      const t = setup();
      t.press(id);
      t.to(800, y);
      const gone = table(s => { s.players[0]!.graveyard = [mkCard(id, ['SORCERY'], { id })]; }, without(id));
      t.scene.present(gone, [move(id, 'hand', 'graveyard', 'discard')]);
      expect(t.glue.drag).toBeUndefined();
      expect(t.where(id)).toBe('table');
      t.expectHeld(id, { x: 800, y }, 1);      // not moved yet
      t.run(48, () => t.where(id));
      expect(Math.hypot(t.drawn(id).x - 800, t.drawn(id).y - y)).toBeGreaterThan(1);
      t.release();
      t.run(1000);
      expect(t.actor(id).pos).toEqual({ x: t.actor(id).placement.x, y: t.actor(id).placement.y });
      expect(t.actor(id).stanceNow).toEqual({ height: 0, yaw: 0, pitch: -Math.PI / 2 });
      expect(t.onObjectClick).not.toHaveBeenCalled();
      expect(t.onReorderHand).not.toHaveBeenCalled();
    }
  });

  it('is let go without a jump while it still shrinks from its hover, or the camera turns', () => {
    const discard = (): void => t.scene.present(
      table(s => { s.players[0]!.graveyard = [mkCard('b', ['SORCERY'], { id: 'b' })]; }, without('b')),
      [move('b', 'hand', 'graveyard', 'discard')]);
    let t = setup();
    for (const y of [650, 740]) {
      t = setup();
      t.glue.pointer = { x: t.drawn('b').x, y: t.drawn('b').y };
      t.fire('b', 'pointerover');
      t.run(400);
      t.press('b');
      t.to(800, y);
      const before = t.drawn('b');
      expect(before.w).toBeGreaterThan(CARD.w * 1.2);
      discard();
      for (const k of ['x', 'y', 'w', 'h'] as const) expect(t.drawn('b')[k]).toBeCloseTo(before[k], 6);
    }

    t = setup();
    t.press('b');
    t.to(800, 400);
    t.scene.focusSeat(2);
    t.run(200);
    t.scene.present(table(s => { s.players[1]!.handSize = 4; }), [{ k: 'step', activePlayerId: 'p1' } as GameEvent]);
    discard();                                 // waits for the one before, and begins within a frame
    const begin = t.scene.applyTransition.bind(t.scene);
    const began = vi.spyOn(t.scene, 'applyTransition').mockImplementation((...args) => {
      begin(...args);
      t.expectHeld('b', { x: 800, y: 400 }, 1);
    });
    t.run(400);
    expect(began).toHaveBeenCalledTimes(1);
    expect(t.glue.drag).toBeUndefined();
  });

  it('is let go over the pile, and is what the pointer finds there', () => {
    const t = setup();
    const stack = [spell('x')];
    t.scene.present(table(s => { s.stack = stack; }));
    t.run(1000);
    t.press('b');
    const at = t.scene.scene().toScreen!(MIDDLE)!;
    t.to(at.x, at.y);
    expect(t.inner.world.pick(at)).toEqual({ kind: 'card', key: 'b' });
    t.scene.present(table(s => { s.stack = stack; s.players[0]!.graveyard = [mkCard('b', ['SORCERY'], { id: 'b' })]; }, without('b')),
      [move('b', 'hand', 'graveyard', 'discard')]);
    expect(t.inner.world.pick(at)).toEqual({ kind: 'card', key: 'b' });
  });

  it('stays while the row makes room for it, and while its order changes', () => {
    const t = setup();
    const slot = t.actor('d').placement.x;
    t.press('b');
    t.to(800, 650);
    t.to(slot, 705);                           // where only what it was says what it is
    expect(t.shown()).toEqual(['a', 'c', 'd', 'b']);
    t.run(200, () => { t.expectHeld('b'); expect(t.where('b')).toBe('table'); });
    t.scene.setHandOrder(['d', 'c', 'a', 'b']);
    t.expectHeld('b');
    t.run(200, () => { t.expectHeld('b'); expect(t.where('b')).toBe('table'); });
    t.glue.cancelDrag();
    t.expectHome('b');
  });

  it('is let go when it was cast by other means, and flies to the pile', () => {
    for (const far of [false, true]) {
      const t = setup();
      if (far) t.scene.focusSeat(2);
      t.run(1000);
      t.press('b');
      t.to(800, 300);
      t.scene.present(table(s => { s.stack = [spell('b')]; }, without('b')), cast('b'));
      expect(t.glue.drag).toBeUndefined();
      t.expectHeld('b', { x: 800, y: 300 }, 1);
      t.release();
      t.run(1000);
      expect(t.onObjectClick).not.toHaveBeenCalled();
      expect(t.actor('b').pos).toEqual(MIDDLE);
    }
  });

  it('is not picked up from the pile by a press made in the hand', () => {
    const t = setup();
    t.press('b');
    t.glue.tick(16);
    t.scene.present(table(s => { s.stack = [spell('b')]; }, without('b')), cast('b'));
    t.to(800, 300);
    t.run(1000);
    t.release();
    expect(t.actor('b').pos).toEqual(MIDDLE);
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });

  it('is let go when it vanishes', () => {
    const t = setup();
    t.press('b');
    t.to(800, 300);
    t.scene.present(table(undefined, without('b')));
    t.run(100);
    expect(t.actor('b')).toBeUndefined();
    expect(t.glue.drag).toBeUndefined();
    expect((t.inner.world as unknown as { cards: Map<string, unknown> }).cards.has('b')).toBe(false);
    t.release();
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });

  it('is not moved by a resize or the log', () => {
    const t = setup();
    t.press('b');
    t.to(800, 500);
    t.scene.setLogInset(352);
    t.run(300, () => t.expectHeld('b'));
    t.scene.resize();
    t.expectHeld('b');
    t.release();
    t.expectHome('b');
  });

  it('is no place on the table for a ping, a prompt or an effect', () => {
    const t = setup();
    t.press('b');
    t.to(800, 300);
    expect(t.scene.pingTargetAtPointer()).toBeUndefined();
    const named = vi.spyOn(t.inner.director, 'keepVisible');
    t.scene.setPrompt({
      ...PRIORITY, pending: { kind: 'chooseTargets', promptId: 2, message: '', min: 1, max: 1, candidates: ['b'] },
    } as unknown as PromptStoreState);
    expect(named.mock.calls).toEqual([[[]]]);
    expect((t.scene as unknown as { worldPointOf(id: Id): unknown }).worldPointOf('b')).toBeUndefined();
    t.release();
    expect(t.onObjectClick).not.toHaveBeenCalled();     // the ask it was lifted for is gone
  });
});

describe('the highlight of a card that letting go would cast', () => {
  const CAST_LINE = Math.round(VP.h * (1 - CAST_THRESHOLD));
  const color = (t: T, id: Id): number | undefined => t.actor(id).pose().highlight?.color;

  it('changes at the cast line and back, in either direction', () => {
    const t = setup();
    t.press('b');
    expect(color(t, 'b')).toBe(HL_ACTION);
    for (const [y, want] of [
      [800, HL_ACTION], [CAST_LINE, HL_ACTION], [CAST_LINE - 1, HL_CAST], [300, HL_CAST],
      [CAST_LINE - 1, HL_CAST], [CAST_LINE, HL_ACTION], [800, HL_ACTION], [300, HL_CAST],
    ] as const) {
      t.to(800, y);
      expect(color(t, 'b'), `at ${y}`).toBe(want);
      if (t.where('b') === 'table') {                  // and so it is drawn
        expect(t.put(t.actor('b').key)?.highlight?.color, `drawn at ${y}`).toBe(want);
      }
    }
    expect(color(t, 'a')).toBeUndefined();
  });

  it.each([
    ['the free camera', true, [[98, HL_ACTION], [100, HL_CAST], [98, HL_ACTION]]],
    ['a preset view', false, [[60, HL_ACTION], [300, HL_CAST], [60, HL_ACTION]]],
  ] as const)('also of one taken from the fan, seen from %s', (_, free, steps) => {
    const t = setup();
    // In my chair the fan is above the cast line, so there a card must have been lifted too.
    if (free) t.scene.scene().setPose!({ eye: { x: MY_MAT_X, y: 420, z: WORLD_HAND.z + 400 }, yaw: 0, pitch: -35 * Math.PI / 180, fovY: 1.247 });
    t.run(300);
    const fan = t.scene.scene().actors.find(a => a.objectId === 'b')!.world!;
    const p = { x: fan.left + fan.width / 2, y: fan.top + fan.height / 2 };
    t.glue.pointer = p;
    t.inner.world.view.emit('pointerdown', { button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', global: p } as never);
    for (const [up, want] of steps) {
      t.to(p.x, p.y - up);
      expect(color(t, 'b'), `${up} up`).toBe(want);
    }
  });

  it.each([
    ['let go of', (t: T) => t.release()], ['taken back', (t: T) => t.glue.cancelDrag()],
  ])('is the usual one again once it is %s', (_, end) => {
    const t = setup();
    t.press('b');
    t.to(800, 300);
    expect(color(t, 'b')).toBe(HL_CAST);
    end(t);
    t.glue.tick(0);
    expect(color(t, 'b')).toBe(HL_ACTION);
    expect(t.glue.fanShown.has(t.actor('b').key)).toBe(true);
    expect(t.put(t.actor('b').key)!.highlight?.color).toBe(HL_ACTION);   // in the fan too
  });

  it('goes by the ask there is now', () => {
    const t = setup();
    t.press('b');
    t.to(800, 300);
    t.scene.setPrompt({ ...PRIORITY, inflight: true });
    t.glue.tick(16);
    expect(color(t, 'b')).not.toBe(HL_CAST);
    t.scene.setPrompt(PRIORITY);
    t.glue.tick(16);
    expect(color(t, 'b')).toBe(HL_CAST);
  });

  it('is the usual one while the pointer is off the canvas', () => {
    const t = setup();
    t.press('b');
    t.to(800, 300);
    t.glue.pointer = undefined;
    t.glue.tick(16);
    expect(color(t, 'b')).toBe(HL_ACTION);
    t.to(800, 300);
    expect(color(t, 'b')).toBe(HL_CAST);
  });

  it('never changes for a card that is only sorted', () => {
    const t = setup();
    t.press('a');
    t.to(800, 300);
    expect(color(t, 'a')).toBeUndefined();
  });
});

describe('under a moving camera', () => {
  it.each([0, 1])('stays under the pointer through a swing to a far seat and back (from seat %i)', seat => {
    const t = setup();
    t.scene.focusSeat(seat === 0 ? 0 : 1);
    t.run(1000);
    t.press('b');
    t.to(640, 420);
    for (const next of [2, 0]) {
      t.scene.focusSeat(next);
      let moving = 0;
      const start = t.inner.director.cameraShot();
      t.run(CAMERA_SWING_MS + 100, () => {
        t.expectHeld('b');
        expect(t.actor('b').alpha).toBe(1);
        const { yaw, pitch } = t.inner.director.lookFrom();
        expect(t.actor('b').stanceNow).toMatchObject({ yaw, pitch });
        if (t.inner.director.cameraShot() !== start) moving += 1;
      });
      expect(moving).toBeGreaterThan(40);
    }
    t.release();
    t.expectHome('b');
  });

  it('stays where it was last held when the pointer is off the canvas', () => {
    const t = setup();
    t.press('b');
    t.to(640, 420);
    t.glue.pointer = undefined;
    t.scene.focusSeat(2);
    t.run(CAMERA_SWING_MS + 100, () => t.expectHeld('b', { x: 640, y: 420 }));
    t.glue.endDrag({ clientX: 640, clientY: -20 });
    expect(t.onObjectClick.mock.calls).toEqual([['b']]);   // over the edge is above the line
    t.expectHome('b');
  });

  it('stays through leaving the free camera, and a right button pressed meanwhile looks nowhere', () => {
    const t = setup();
    t.scene.scene().setPose!(FREE);
    t.run(300);
    t.press('b');
    t.to(640, 420);
    // A mouse with a button down sends no second pointerdown, only a move with both.
    t.glue.lookMove({ buttons: 3 }, { x: 640, y: 420 });
    t.to(700, 400);
    expect(t.inner.director.cameraShot().pose!.yaw).toBe(FREE.yaw);
    expect(t.scene.leaveFreeCamera()).toBe(true);           // Esc
    t.run(1000, () => t.expectHeld('b'));
    expect(t.inner.director.isFree()).toBe(false);
    t.release();
    expect(t.onObjectClick).toHaveBeenCalledTimes(1);
  });
});

describe('a cast, all the way', () => {
  /** Follow a card frame by frame: drawn once, and no change of space moves it. */
  const track = (t: T, id: Id) => {
    let last = t.drawn(id), side = t.where(id);
    const sides = [side];
    return {
      sides,
      /** Do something that takes no time. */
      now: (act: () => void): void => {
        act();
        t.glue.tick(0);
        const at = t.drawn(id);
        expect(Math.hypot(at.x - last.x, at.y - last.y), 'it does not jump').toBeLessThan(1);
        last = at;
        const next = t.where(id);
        if (next !== side) sides.push(side = next);
      },
      run: (ms: number): void => t.run(ms, () => {
        last = t.drawn(id);
        const next = t.where(id);
        if (next !== side) sides.push(side = next);
      }),
    };
  };

  it.each(VIEWS)('goes from the hand to the pile and the battlefield, seen from %s', (_, look) => {
    const t = setup();
    look(t);
    t.run(1000);
    t.press('b');
    t.to(800, 750);
    const path = track(t, 'b');
    t.to(800, 400);
    path.run(16);
    path.now(() => t.release());
    path.run(80);                              // the answer takes a moment
    path.now(() => t.scene.present(table(s => { s.stack = [spell('b')]; }, without('b')), cast('b')));
    path.run(1000);
    expect(t.actor('b').pos).toEqual(MIDDLE);
    path.now(() => t.scene.present(
      table(s => { s.players[0]!.battlefield.push(mkPerm('p1', mkCard('b', ['CREATURE'], { id: 'b' }))); }, without('b')),
      [move('b', 'stack', 'battlefield', 'resolve')]));
    path.run(1000);
    expect(path.sides).toEqual(['screen', 'table', 'screen', 'table']);
    expect(t.actor('b').stanceNow).toEqual({ height: 0, yaw: 0, pitch: -Math.PI / 2 });
    expect(t.onObjectClick).toHaveBeenCalledTimes(1);
  });

  it('lays a land down over the others, square to me, from any side', () => {
    for (const seat of [0, 2]) {
      const t = setup();
      t.scene.focusSeat(seat);
      t.run(1000);
      t.press('b');
      t.to(800, 400);
      t.release();
      t.run(80);
      t.scene.present(
        table(s => { s.players[0]!.battlefield.push(mkPerm('p1', mkCard('b', ['LAND'], { id: 'b' }))); }, without('b')),
        [move('b', 'hand', 'battlefield', 'play')]);
      const b = t.actor('b');
      let height = b.stanceNow.height;
      expect(height).toBeGreaterThan(500);
      while (b.animating) {
        expect(b.pose()).toMatchObject({ layer: 0, leaving: 3 });
        expect(b.back).toBeDefined();              // it turns over when seen from a far seat
        const { x, y } = t.drawn('b');
        expect(t.inner.world.pick({ x, y })).toEqual({ kind: 'card', key: b.key });   // there is what is seen
        t.glue.tick(16);
        expect(b.stanceNow.height).toBeLessThan(height);
        height = b.stanceNow.height;
      }
      expect(b.pose()).toMatchObject({ height: 0, yaw: 0, pitch: -Math.PI / 2, layer: 0 });
      expect(b.pose()).not.toHaveProperty('leaving');
      expect(b.yawNow).toBeCloseTo(0, 9);
    }
  });

  const FROM_AFAR: ScenePose = { eye: inRoom({ x: 658, y: 1100, z: 200 }), yaw: Math.PI, pitch: -0.87, fovY: 0.87 };
  it.each<(typeof VIEWS)[number]>([
    ...VIEWS.filter(([view]) => ['the whole table', 'my seat', 'a free pose'].includes(view)),   // it is in sight there
    ['a free pose across the table', t => t.scene.scene().setPose!(FROM_AFAR)],
  ])('goes from the command zone the same way, seen from %s', (_, look) => {
    const t = setup();
    look(t);
    t.run(1000);
    const boss = t.actor('boss');
    const on = t.drawn('boss');
    expect(on.x > 0 && on.x < VP.w && on.y > 0 && on.y < LINE, `the commander is in view: ${JSON.stringify(on)}`).toBe(true);
    /** Of its middle: where it lies it is slanted. */
    const width = (): number => {
      const [tl, tr, br, bl] = t.inner.world.cardQuad(boss.key)!;
      return Math.hypot(tr.x + br.x - tl.x - bl.x, tr.y + br.y - tl.y - bl.y) / 2;
    };
    const lying = width();
    t.press('boss');
    const { x, y } = t.glue.pointer!;
    t.to(x + 40, y);
    const lifted = t.drawn('boss');
    expect(Math.hypot(lifted.x - x - 40, lifted.y - y)).toBeLessThan(1e-6);
    if (!t.inner.director.isFree()) expect(Math.abs(width() / lying - 1)).toBeLessThan(0.02);
    for (const at of [{ x: 800, y: 760 }, { x: 800, y: 700 }, { x: 800, y: 300 }]) {   // both sides of the line
      t.to(at.x, at.y);
      const seen = t.drawn('boss');
      expect(Math.hypot(seen.x - at.x, seen.y - at.y)).toBeLessThan(1e-6);
      expect(seen.w).toBeCloseTo(lifted.w, 6);
      expect(boss.alpha).toBe(1);
    }
    const path = track(t, 'boss');
    path.now(() => t.release());
    expect(t.onObjectClick.mock.calls).toEqual([['boss']]);
    path.run(80);
    path.now(() => t.scene.present(
      table(s => { s.players[0]!.commandZone = []; s.stack = [spell('boss', COMMANDER)]; }), cast('boss', 'command')));
    path.run(1000);
    expect(boss.pos).toEqual(MIDDLE);
    path.now(() => t.scene.present(
      table(s => { s.players[0]!.commandZone = []; s.players[0]!.battlefield.push(mkPerm('p1', COMMANDER)); }),
      [move('boss', 'stack', 'battlefield', 'resolve')]));
    path.run(1000);
    expect(path.sides).toEqual(['table']);
    expect(t.actor('boss')).toBe(boss);
  });

  it('puts the commander back when it is let go below the line', () => {
    const t = setup();
    t.scene.focusSeat(2);
    t.run(1000);
    const boss = t.actor('boss');
    const { alpha } = boss;
    const home = { ...boss.placement };
    t.press('boss');
    t.to(800, 650);
    expect(boss.alpha).toBe(1);
    t.release();
    expect(boss.alpha).toBe(alpha);
    t.run(400);
    expect(boss.pos).toEqual({ x: home.x, y: home.y });
    expect(boss.placement.layer ?? 0).toBe(0);
    expect(boss.stanceNow).toEqual({ height: 0, yaw: 0, pitch: -Math.PI / 2 });
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });

  it('puts a commander back on top of its partner', () => {
    const t = setup();
    const partner = { ...COMMANDER, id: 'mate', name: 'Mate' };
    t.scene.present(table(s => { s.players[0]!.commandZone = [COMMANDER, partner]; }));
    t.scene.focusSeat(0);
    t.run(1000);
    const { x, y } = t.drawn('boss');
    const there = (): string[] => t.inner.world.cardsAt({ x, y });
    const [boss, mate] = [t.actor('boss').key, t.actor('mate').key];
    expect(there()).toEqual([mate, boss]);
    // The partner leaves only a rim of it to press, at the bottom right.
    const rim = t.inner.world.cardQuad(boss)![2];
    t.glue.pointer = { x: rim.x - 0.3, y: rim.y - 0.3 };
    t.fire('boss', 'pointerdown');
    t.to(800, 650);
    expect(there()).toEqual([mate]);
    t.release();
    t.run(400);
    expect(there()).toEqual([boss, mate]);
  });
});

it('a card of the battlefield is moved lying down, and is not held as a hand card is', () => {
  const t = setup();
  const bear = t.actor('p1-bear');
  t.press('p1-bear');
  const { x, y } = t.glue.pointer!;
  t.to(x + 60, LINE + 40);         // low enough to be behind the hand's row
  expect(t.glue.drag!.moved).toBe(true);
  expect(bear.pos.x).toBeGreaterThan(bear.placement.x - 1);
  expect(bear.stanceNow).toEqual({ height: MOVE_LIFT, yaw: 0, pitch: -Math.PI / 2 });
  expect(bear.placement.layer ?? 0).toBe(0);
  expect((t.glue.screenActors as unknown as Container).mask ?? null).toBeNull();
  t.to(x + 60, y - 10);
  t.release();
  t.run(MOVE_FALL_MS + 16);
  expect(bear.stanceNow.height).toBe(0);
});

it('the table comes to rest after a drag', () => {
  const t = setup();
  t.press('b');
  t.to(800, 500);
  t.run(100);
  t.release();
  t.run(1500);
  expect(t.scene.scene().animating).toBe(false);
  const paint = vi.spyOn(t.scene as unknown as { paint(): void }, 'paint');
  t.run(200);
  expect(paint).not.toHaveBeenCalled();
});
