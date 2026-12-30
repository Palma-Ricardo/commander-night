// Quick Tap on the canvas: what presses do while Q is held, and the look a queued
// tap wears until the state confirms it.

import { describe, expect, it, vi } from 'vitest';
import type { GameEvent, GameState, Permanent, PromptStoreState } from '@night/core';
import { TAP_ANGLE } from '../src/layout/world';
import type { CardActor } from '../src/render/CardActor';
import { mkCard, mkPerm, mkPlayer, mkState } from './helpers';
import { mountScene, standInCanvas } from './scene-harness';

standInCanvas();

const island = (id: string): Permanent =>
  mkPerm('p1', mkCard('Island', ['LAND'], { id, supertypes: ['Basic'], subtypes: ['Island'] }));
const bear = mkPerm('p1', mkCard('Bear', ['CREATURE'], { id: 'bear', power: '2', toughness: '2' }));
const theirs = mkPerm('p2', mkCard('Forest', ['LAND'], { id: 'theirs' }));
const lands = ['i1', 'i2', 'i3'];

const board = (tapped: string[] = []): GameState => mkState([
  mkPlayer('p1', 'You', {
    human: true, handSize: 0, battlefield: [bear, ...lands.map(id => ({ ...island(id), tapped: tapped.includes(id) }))],
  }),
  mkPlayer('p2', 'Ana', { handSize: 0, battlefield: [theirs] }),
], 'p1');

const promptStore = (pending: object): PromptStoreState =>
  ({ selected: [], inflight: false, cantPay: [], pending } as unknown as PromptStoreState);
const priority = promptStore({
  kind: 'priority', promptId: 1, message: '', canPass: true,
  playable: Object.fromEntries(lands.map(id => [id, [{ kind: 'mana', text: 'Add {U}' }]])),
});

function setup(prompt = priority) {
  const t = mountScene();
  const onObjectClick = vi.fn();
  const onPointTarget = vi.fn();
  const onFocusSeat = vi.fn();
  Object.assign(t.scene, { onObjectClick, onPointTarget, onFocusSeat });
  t.scene.present(board());
  t.scene.setPrompt(prompt);
  t.settle();
  const actor = (id: string): CardActor => [...t.inner.actors.values()].find(a => a.objectId === id)!;
  const fire = (type: string, id: string, buttons = 1): void => {
    const b = t.boundsOf(actor(id));
    const global = { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    t.emit(actor(id), type, { button: 0, buttons, pointerType: 'mouse', global });
  };
  const click = (id: string): void => { fire('pointerdown', id); fire('pointertap', id, 0); };
  /** How far the card is drawn turned, from its projected top edge. */
  const turn = (id: string): number => {
    const [tl, tr] = t.inner.world.cardQuad(actor(id).key)!;
    return Math.atan2(tr.y - tl.y, tr.x - tl.x);
  };
  /** A tap on the felt, at the bear's spot in my quadrant. */
  const felt = (): void => {
    const b = t.boundsOf(actor('bear'));
    (t.scene as unknown as { handleFeltTap(e: unknown): void })
      .handleFeltTap({ global: { x: b.left + b.width / 2, y: b.top + b.height / 2 } });
  };
  return { ...t, actor, fire, click, turn, felt, onObjectClick, onPointTarget, onFocusSeat };
}

describe('Quick Tap selection', () => {
  it('finds each basic in a place of its own, and moves none of them', () => {
    const t = setup();
    const places = () => lands.map(id => t.actor(id).pos.x);
    const before = places();
    expect(new Set(before).size).toBe(lands.length);
    t.scene.beginQuickTapSelect();
    t.settle();
    expect(places()).toEqual(before);
  });

  it('collects clicked and swept permanents of mine, once each', () => {
    const t = setup();
    t.scene.beginQuickTapSelect();
    t.click('i2');
    t.fire('pointerover', 'i3', 0);     // just passing over
    t.fire('pointerdown', 'bear');
    t.fire('pointerover', 'i1');        // sweeping
    t.fire('pointerover', 'i2');
    t.fire('pointerover', 'theirs');
    expect(t.scene.endQuickTapSelect()).toEqual(['i2', 'bear', 'i1']);
    expect(t.scene.endQuickTapSelect()).toEqual([]);
  });

  it.each([
    ['a target pick', { kind: 'chooseTargets', promptId: 1, message: '', min: 1, max: 1, candidates: ['i1', 'theirs'] }],
    ['an attack declaration', {
      kind: 'priority', promptId: 1, message: '', playable: {}, canPass: true,
      combat: { role: 'attackers', candidates: ['i1'], declared: [] },
    }],
  ])('answers nothing and arms no drag during %s', (_, pending) => {
    const t = setup(promptStore(pending));
    t.scene.beginQuickTapSelect();
    for (const id of ['i1', 'bear', 'theirs']) t.click(id);
    expect((t.scene as unknown as { drag?: unknown }).drag).toBeUndefined();
    t.scene.endQuickTapSelect();
    expect(t.onObjectClick).not.toHaveBeenCalled();
    t.click('i1');                      // and clicks work again afterwards
    expect(t.onObjectClick).toHaveBeenCalledWith('i1');
  });

  it('swallows a press that outlives Q', () => {
    const t = setup();
    t.scene.beginQuickTapSelect();
    t.fire('pointerdown', 'i1');
    t.scene.endQuickTapSelect();
    t.fire('pointertap', 'i1', 0);
    expect(t.onObjectClick).not.toHaveBeenCalled();
  });

  it.each([['starts no drag', 'theirs', undefined], ['could be dragged', 'i1', 'move']])(
    'swallows a press that began before Q, on a card that %s', (_, id, drag) => {
      const t = setup();
      t.fire('pointerdown', id);
      expect((t.scene as unknown as { drag?: { mode: string } }).drag?.mode).toBe(drag);
      t.scene.beginQuickTapSelect();
      expect(t.scene.endQuickTapSelect()).toEqual([]);
      t.fire('pointertap', id, 0);
      expect(t.onObjectClick).not.toHaveBeenCalled();
      t.click(id);                      // the next click counts again
      expect(t.onObjectClick.mock.calls).toEqual([[id]]);
    });

  it('keeps the camera still', () => {
    const t = setup();
    t.scene.beginQuickTapSelect();
    t.felt();
    expect(t.onFocusSeat).not.toHaveBeenCalled();
    t.scene.endQuickTapSelect();
    t.felt();
    expect(t.onFocusSeat).toHaveBeenCalledTimes(1);
  });
});

describe('a queued tap', () => {
  const tapEvent = (objectId: string): GameEvent => ({ k: 'tap', objectId, forMana: true });

  it('turns every queued card at once, and back when the queue is dropped', () => {
    const t = setup();
    const rest = t.turn('i1');
    t.scene.setPendingTaps(['i1', 'i2']);
    t.settle();
    expect(t.turn('i1') - rest).toBeGreaterThan(TAP_ANGLE * 0.7);
    expect(t.turn('i2')).toBeCloseTo(t.turn('i1'), 1);
    expect(t.turn('i3')).toBeCloseTo(rest, 1);
    t.scene.setPendingTaps([]);
    t.settle();
    expect(t.turn('i1')).toBeCloseTo(rest);
  });

  it('becomes the real tap without turning again', () => {
    const t = setup();
    t.scene.setPendingTaps(['i1', 'i2']);
    t.settle();
    const overshoot = vi.spyOn(t.actor('i1'), 'overshoot');
    const shown = t.turn('i1');
    t.scene.present(board(['i1']), [tapEvent('i1')]);
    t.scene.setPendingTaps(['i2']);
    for (let i = 0; i < 60; i++) {
      t.inner.director.tick(16);
      expect(t.turn('i1')).toBeCloseTo(shown, 1);
    }
    expect(overshoot).not.toHaveBeenCalled();
    expect(t.actor('i1').tapPending).toBe(false);
    expect(t.actor('i2').tapPending).toBe(true);
  });

  it('keeps its look when the queue moves on before the table reaches the confirming state', () => {
    const t = setup();
    t.scene.setPendingTaps(['i1']);
    t.settle();
    (t.scene as unknown as { latestState: GameState }).latestState = board(['i1']);
    t.scene.setPendingTaps([]);
    expect(t.actor('i1').tapPending).toBe(true);
    t.scene.present(board(['i1']), [tapEvent('i1')]);
    t.settle();
    expect(t.actor('i1').tapPending).toBe(false);
  });

  it('leaves an ordinary tap its animation', () => {
    const t = setup();
    const overshoot = vi.spyOn(t.actor('i1'), 'overshoot');
    t.scene.present(board(['i1']), [tapEvent('i1')]);
    t.settle();
    expect(overshoot).toHaveBeenCalled();
  });
});
