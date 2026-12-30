// Dragging a hand card on the live scene: sideways reorders the hand, here only;
// above the cast line a castable card is still cast.

import type { FederatedPointerEvent } from 'pixi.js';
import type { GameState, Id, PromptStoreState } from '@night/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { layoutHandFan } from '../src/layout/screen';
import { carouselStore, setHandOffset } from '../src/scene/carousel-store';
import { CAST_THRESHOLD, DRAG_HOME_MS, DRAG_SLOP_PX } from '../src/tuning';
import { mkCard, mkPerm, mkPlayer, mkState } from './helpers';
import { mountScene, standInCanvas } from './scene-harness';

standInCanvas();

let now = 0;
beforeEach(() => { now = 1000; vi.spyOn(performance, 'now').mockImplementation(() => now); });
afterEach(() => { vi.restoreAllMocks(); setHandOffset(0); });

const table = (...hand: Id[]): GameState => ({
  ...mkState([
    mkPlayer('p1', 'You', { human: true, handSize: hand.length }), mkPlayer('p2', 'Ana', { handSize: 0 }),
  ], 'p1'),
  me: { playerId: 'p1', hand: hand.map(id => mkCard(id, ['SORCERY'], { id })) },
});

const asking = (pending?: object, more: object = {}): PromptStoreState =>
  ({ selected: [], inflight: false, cantPay: [], pending, ...more } as unknown as PromptStoreState);
const priority = { kind: 'priority', promptId: 1, message: '', canPass: true, playable: { b: [{ kind: 'cast', text: 'Cast' }] } };
const PRIORITY = asking(priority);       // b is castable, the others are not
const DISCARD = asking({ kind: 'chooseTargets', promptId: 2, message: '', min: 1, max: 1, candidates: ['a', 'b', 'c', 'd'] });
const PAY = asking({ kind: 'payMana', promptId: 3, message: '', sources: ['d'] });
const CARD_W = layoutHandFan(4, 0, { w: 1920, h: 1080 }).cardW;
const BOARD_Y = 1080 * (1 - CAST_THRESHOLD) - 50;

function setup(prompt = PRIORITY, start: Id[] = ['a', 'b', 'c', 'd']) {
  const t = mountScene();
  const onObjectClick = vi.fn();
  const onMoveCard = vi.fn();
  const onInspect = vi.fn();
  const onReorderHand = vi.fn((order: Id[]) => t.scene.setHandOrder(order));   // as the store does
  Object.assign(t.scene, { onObjectClick, onMoveCard, onInspect, onReorderHand });
  t.scene.present(table(...start));
  t.scene.setPrompt(prompt);
  t.settle();
  const scene = t.scene as unknown as {
    pointer: { x: number; y: number }; drag?: { key: string; mode: string }; endDrag(e: unknown): void; cancelDrag(): void;
    screenActors: { children: unknown[] };
  };
  const actor = (id: Id) => t.inner.actors.get(id)!;
  const tick = (ms = 16): void => { now += ms; t.inner.director.tick(ms); };
  const inRow = () => [...t.inner.actors.values()].filter(a => a.space === 'screen' && a.placement.zone === 'hand');
  /** The hand left to right, by where each card is going, or for one held over the table,
   *  by the place that is kept for it. Any other card on the table is not in the hand. */
  const shown = (): Id[] => [...t.inner.actors.values()]
    .filter(a => a.placement.zone === 'hand' && a.placement.ownerId === 'p1'
      && (a.space === 'screen' || scene.drag?.key === a.key))
    .sort((x, y) => x.placement.x - y.placement.x).map(a => a.key);
  const stacked = (): Id[] => inRow()
    .sort((x, y) => scene.screenActors.children.indexOf(x.view) - scene.screenActors.children.indexOf(y.view))
    .map(a => a.key);
  const slots = start.map(id => actor(id).placement.x);
  const fire = (type: string, id: Id, pointerType = 'mouse'): void => {
    actor(id).view.emit(type as 'pointerdown', {
      button: 0, buttons: 1, pointerType, global: scene.pointer,
    } as unknown as FederatedPointerEvent);
  };
  /** `grab`: how far right of its center the card is taken. */
  const press = (id: Id, pointerType?: string, grab = 0): void => {
    const { x, y } = actor(id).pos;
    scene.pointer = { x: x + grab, y };
    fire('pointerdown', id, pointerType);
  };
  const to = (x: number, y = scene.pointer.y): void => { scene.pointer = { x, y }; tick(); };
  /** Pixi's tap comes before the scene's own pointerup, as in the browser. */
  const release = (id: Id, pointerType?: string): void => {
    fire('pointertap', id, pointerType);
    scene.endDrag({ clientX: scene.pointer.x, clientY: scene.pointer.y });
  };
  const expectHome = (id: Id): void => {
    tick(DRAG_HOME_MS);
    tick();
    expect(actor(id).pos.x).toBeCloseTo(actor(id).placement.x, 3);
    expect(actor(id).pos.y).toBeCloseTo(actor(id).placement.y, 3);
  };
  const hovered = (): Id | undefined => (t.scene as unknown as { hoveredKey?: Id }).hoveredKey;
  return {
    ...t, hovered, inScene: scene, actor, tick, shown, stacked, slots, fire, press, to, release, expectHome,
    onObjectClick, onMoveCard, onInspect, onReorderHand,
  };
}
type T = ReturnType<typeof setup>;

const expectUntouched = (t: T): void => {
  expect(t.onReorderHand).not.toHaveBeenCalled();
  expect(t.shown()).toEqual(['a', 'b', 'c', 'd']);
};

describe('dragging a hand card sideways', () => {
  it.each([
    ['a non-castable card two slots left', 'd', 1, ['a', 'd', 'b', 'c']],
    ['a castable card to the right end', 'b', 3, ['a', 'c', 'd', 'b']],
    ['a card to the left end', 'c', 0, ['c', 'a', 'b', 'd']],
  ] as [string, Id, number, Id[]][])('moves %s, and sends nothing', (_, id, slot, want) => {
    const t = setup();
    t.press(id);
    t.to(t.slots[slot]!);
    t.release(id);
    expect(t.onReorderHand.mock.calls).toEqual([[want]]);
    expect(t.shown()).toEqual(want);
    expect(t.stacked()).toEqual(want);
    t.expectHome(id);
    expect(t.onObjectClick).not.toHaveBeenCalled();
    expect(t.onMoveCard).not.toHaveBeenCalled();
  });

  it('sorts a hand too long for the row by a pen as by a mouse, and scrolls nothing', () => {
    const ids = Array.from({ length: 24 }, (_, i) => `h${i}`);
    const t = setup(PRIORITY, ids);
    t.press('h5', 'pen');
    t.to(t.slots[2]!);
    expect(carouselStore.getState().handOffset).toBe(0);
    t.release('h5', 'pen');
    expect(t.onReorderHand.mock.calls).toEqual([[['h0', 'h1', 'h5', 'h2', 'h3', 'h4', ...ids.slice(6)]]]);
  });

  it('shows where the card would land, under the pointer all the while', () => {
    const t = setup();
    t.press('d');
    t.to(t.slots[0]! + 5);
    expect(t.shown()).toEqual(['d', 'a', 'b', 'c']);
    expect(t.actor('d').pos).toEqual(t.inScene.pointer);
    t.to(t.slots[2]!);
    expect(t.shown()).toEqual(['a', 'b', 'd', 'c']);
    t.to(t.slots[2]!, BOARD_Y);
    expect(t.shown()).toEqual(['a', 'b', 'c', 'd']);
    expect(t.onReorderHand).not.toHaveBeenCalled();
  });

  it('goes by how far the card was dragged, not by where it was grabbed', () => {
    for (const side of [-0.45, 0.45]) {
      const t = setup();
      const pitch = t.slots[1]! - t.slots[0]!;
      t.press('b', 'mouse', side * CARD_W);
      t.to(t.inScene.pointer.x + pitch);
      expect(t.shown()).toEqual(['a', 'c', 'b', 'd']);
      t.release('b');
      expect(t.onReorderHand.mock.calls).toEqual([[['a', 'c', 'b', 'd']]]);
    }
  });

  it('lands under the pointer when the hand is scrolled meanwhile', () => {
    const ids = Array.from({ length: 24 }, (_, i) => `h${i}`);
    const t = setup(PRIORITY, ids);
    const pitch = t.slots[1]! - t.slots[0]!;
    t.press('h2');
    t.to(t.inScene.pointer.x + 10);
    setHandOffset(3 * pitch);
    t.scene.setLogInset(1);       // re-lays the hand, as the mounted scene does on a scroll
    t.scene.setLogInset(0);
    t.tick();
    t.release('h2');
    expect(t.shown().indexOf('h2')).toBe(5);
  });

  it('builds on the last order, and a card drawn meanwhile joins at the right', () => {
    const t = setup();
    t.press('d');
    t.to(t.slots[0]!);
    t.release('d');
    t.expectHome('d');
    t.scene.present(table('new', 'a', 'b', 'c', 'd'));
    t.settle();
    expect(t.shown()).toEqual(['d', 'a', 'b', 'c', 'new']);
    t.press('new');
    t.to(t.actor('d').placement.x);
    t.release('new');
    expect(t.onReorderHand).toHaveBeenLastCalledWith(['new', 'd', 'a', 'b', 'c']);
  });

  it('keeps the held card on top when the table changes under it', () => {
    const t = setup();
    t.press('a');
    t.to(t.slots[1]!);
    t.scene.present(table('a', 'b', 'c', 'd', 'e'));
    t.settle();
    expect(t.stacked().at(-1)).toBe('a');
  });

  it.each([
    ['nothing asked', asking()],
    ['an answer on its way', asking(priority, { inflight: true })],
    ['a yes/no question', asking({ kind: 'confirm', promptId: 4, message: '' })],
    ['a payment the card has no part in', PAY],
  ])('works with %s', (_, prompt) => {
    const t = setup(prompt);
    t.press('b');
    t.to(t.slots[0]!);
    t.release('b');
    expect(t.shown()).toEqual(['b', 'a', 'c', 'd']);
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });
});

describe('a hand card that stays where it is', () => {
  it('writes nothing when dropped on its own slot', () => {
    const t = setup();
    t.press('b');
    t.to(t.slots[3]!);
    t.to(t.slots[1]! + 10);
    t.release('b');
    expectUntouched(t);
    expect(t.stacked()).toEqual(['a', 'b', 'c', 'd']);
    t.expectHome('b');
  });

  it.each([-0.45, 0.45])('stays when grabbed near an edge, nudged and put back (%s of its width)', side => {
    for (const [dx, dy] of [[8, 0], [-8, 0], [0, 8]] as const) {
      const t = setup();
      t.press('c', 'mouse', side * CARD_W);
      t.to(t.inScene.pointer.x + dx, t.inScene.pointer.y + dy);
      expectUntouched(t);
      t.release('c');
      expectUntouched(t);
    }
  });

  it('is neither cast nor inspected by a pen that wanders past the slop', () => {
    const t = setup();
    t.press('b', 'pen');
    t.to(t.inScene.pointer.x, t.inScene.pointer.y - DRAG_SLOP_PX - 2);
    expect(t.inScene.drag?.mode).toBe('cast');
    t.release('b', 'pen');
    expect(t.onInspect).not.toHaveBeenCalled();
    expect(t.onObjectClick).not.toHaveBeenCalled();
    expectUntouched(t);
  });

  it.each(['mouse', 'pen'])('does nothing when it is castable and only clicked by a %s', pointerType => {
    const t = setup();
    t.press('b', pointerType);
    t.tick();
    t.release('b', pointerType);
    expect(t.onInspect).not.toHaveBeenCalled();
    expect(t.onObjectClick).not.toHaveBeenCalled();
    expectUntouched(t);
  });

  it('still clicks when it never leaves the slop', () => {
    const t = setup();
    t.press('d');
    t.to(t.inScene.pointer.x + DRAG_SLOP_PX - 1);
    t.release('d');
    expect(t.onObjectClick.mock.calls).toEqual([['d']]);
    expectUntouched(t);
  });

  it.each([['a discard', DISCARD, 'c'], ['a payment from hand', PAY, 'd']] as [string, PromptStoreState, Id][])(
    'keeps its click meaning during %s', (_, prompt, id) => {
      const t = setup(prompt);
      t.press(id);
      expect(t.inScene.drag).toBeUndefined();
      t.to(t.slots[0]!);
      t.release(id);
      expect(t.onObjectClick.mock.calls).toEqual([[id]]);
      expectUntouched(t);
    });

  it.each(['b', 'd'])('is neither moved nor picked when a discard is asked mid-drag (%s)', id => {
    const t = setup();
    t.press(id);
    t.to(t.slots[0]!);
    t.scene.setPrompt(DISCARD);
    t.release(id);
    expect(t.onObjectClick).not.toHaveBeenCalled();
    expectUntouched(t);
    t.expectHome(id);
  });

  it('goes home when the drag is cancelled', () => {
    for (const cancel of [(t: T) => t.inScene.cancelDrag(), (t: T) => t.scene.beginQuickTapSelect()]) {
      const t = setup();
      t.press('d');
      t.to(t.slots[0]!);
      cancel(t);
      t.release('d');
      expectUntouched(t);
      expect(t.stacked()).toEqual(['a', 'b', 'c', 'd']);
      t.expectHome('d');
    }
  });

  it('is let go when it leaves the hand mid-drag', () => {
    const t = setup();
    t.press('d');
    t.to(t.slots[0]!);
    t.scene.present(table('a', 'b', 'c'));
    t.settle();
    t.inScene.endDrag({ clientX: t.slots[0], clientY: t.inScene.pointer.y });
    expect(t.inScene.drag).toBeUndefined();
    expect(t.onReorderHand).not.toHaveBeenCalled();
    expect(t.shown()).toEqual(['a', 'b', 'c']);
  });
});

describe('a hand card released above the cast line', () => {
  it('is cast when castable, wherever it is sideways', () => {
    const t = setup();
    t.press('b');
    t.to(t.slots[3]!);
    t.to(t.slots[3]!, BOARD_Y);
    t.release('b');
    expect(t.onObjectClick.mock.calls).toEqual([['b']]);
    expectUntouched(t);
  });

  it('answers nothing when a discard was asked mid-drag', () => {
    const t = setup();
    t.press('b');
    t.to(t.slots[1]!, BOARD_Y);
    t.scene.setPrompt(DISCARD);
    t.release('b');
    expect(t.onObjectClick).not.toHaveBeenCalled();
    expectUntouched(t);
    t.expectHome('b');
  });

  it('just comes back when not castable', () => {
    const t = setup();
    t.press('d');
    t.to(t.slots[0]!, BOARD_Y);
    t.release('d');
    expect(t.onObjectClick).not.toHaveBeenCalled();
    expectUntouched(t);
    t.expectHome('d');
  });
});

describe('a raised hand card that leaves the hand under a still pointer', () => {
  it.each(['battlefield', 'graveyard'] as const)('settles on the %s', zone => {
    const t = setup();
    const { x, y } = t.actor('b').pos;
    t.inScene.pointer = { x, y };
    t.fire('pointerover', 'b');
    for (let i = 0; i < 30; i++) t.tick();
    expect(t.hovered()).toBe('b');
    const next = table('a', 'c', 'd');
    const me = next.players[0]!;
    const card = mkCard('b', ['SORCERY'], { id: 'b' });
    if (zone === 'graveyard') me.graveyard = [card];
    else me.battlefield = [...me.battlefield, mkPerm('p1', card)];
    t.scene.present(next);
    t.settle();
    const b = t.actor('b');
    expect(b.placement.zone).toBe(zone);
    expect(t.hovered()).toBeUndefined();
    expect(b.pose().scale).toBeCloseTo(b.placement.scale, 3);
    expect(b.pose().lift).toBeCloseTo(0, 3);
  });
});

it('a new order from the store re-lays the hand at once', () => {
  const t = setup();
  t.scene.setHandOrder(['d', 'c']);
  expect(t.shown()).toEqual(['d', 'c', 'a', 'b']);
  t.scene.setHandOrder([]);
  expect(t.shown()).toEqual(['a', 'b', 'c', 'd']);
});
