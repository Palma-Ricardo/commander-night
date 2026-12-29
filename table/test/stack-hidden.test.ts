// The stack pile tucked away past the right edge: its cards still exist and still fly
// there, and it comes back whenever a prompt needs something on it picked.

import type { FederatedPointerEvent } from 'pixi.js';
import type { Card, GameState, Id, PromptStoreState } from '@night/core';
import { describe, expect, it, vi } from 'vitest';
import { camera, TABLE_VIEW } from '../src/camera/camera';
import { stackAnchor, stackGutterWidth } from '../src/layout/screen';
import { HOVER_DWELL_MS } from '../src/tuning';
import { mkCard, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { mountScene, standInCanvas } from './scene-harness';

standInCanvas();

const VP = { w: 1920, h: 1080 };
const HIDDEN = stackAnchor(VP, 0, false);
const wolf = mkPerm('p2', { ...mkCreature('Wolf'), id: 'wolf' });
const shock = mkCard('Shock', ['INSTANT'], { id: 'shock' });
const growth = mkCard('Growth', ['INSTANT'], { id: 'growth' });

/** `cards` on the stack, bottom first, each aimed at the wolf. */
const table = (cards: Card[], hand: Card[] = []): GameState => ({
  ...mkState([
    mkPlayer('p1', 'You', { human: true, handSize: hand.length, battlefield: [], commandZone: [] }),
    mkPlayer('p2', 'Ana', { handSize: 0, battlefield: [wolf], commandZone: [] }),
  ], 'p1', {
    stack: cards.map(card => ({
      id: `stk-${card.id}`, controllerId: 'p1', kind: 'spell' as const, text: [], card, targets: ['wolf'],
    })),
  }),
  me: { playerId: 'p1', hand },
});
const asking = (candidates?: Id[]): PromptStoreState => ({
  selected: [], inflight: false, cantPay: [],
  pending: candidates && { kind: 'chooseTargets', promptId: 1, message: '', min: 1, max: 1, required: true, candidates },
} as unknown as PromptStoreState);

function setup(state: GameState, hidden = true) {
  const t = mountScene();
  t.scene.setStackHidden(hidden);
  t.scene.present(state);
  t.scene.setPrompt(asking());
  t.scene.showTable();
  t.settle();
  const inner = t.scene as unknown as {
    stackTethers: { bounds: { width: number } }; reducedMotion: boolean;
    pointer?: { x: number; y: number }; handlePointerDown(): void;
  };
  const card = (id: Id) => [...t.inner.actors.values()].find(a => a.objectId === id)!;
  /** Where the stack's cards are now, bottom first. */
  const pile = (): number[] => t.scene.scene().actors.filter(a => a.zone === 'stack').map(a => a.x);
  const arrows = (): boolean => inner.stackTethers.bounds.width > 0;
  return { ...t, view: inner, card, pile, arrows, shown: () => t.scene.scene().stackShown };
}

describe('hiding the stack pile', () => {
  it('slides it off the edge and back, and gives the camera its room', () => {
    const t = setup(table([shock, growth]), false);
    const home = t.pile();
    expect(t.shown()).toBe(true);
    expect(t.inner.director.cameraPreset()).toEqual(camera(TABLE_VIEW, VP, stackGutterWidth(VP, 2)));

    t.scene.setStackHidden(true);
    t.inner.director.tick(16);
    expect(t.shown()).toBe(false);
    expect(t.pile()[1]).toBeGreaterThan(home[1]!);
    expect(t.pile()[1]).toBeLessThan(HIDDEN.x);   // on its way
    t.settle();
    expect(t.pile()).toEqual([HIDDEN.x, HIDDEN.x]);
    expect(t.inner.director.cameraPreset()).toEqual(camera(TABLE_VIEW, VP));

    t.scene.setStackHidden(false);
    t.settle();
    expect(t.pile()).toEqual(home);
  });

  it('snaps under reduced motion', () => {
    const t = setup(table([shock]), false);
    t.view.reducedMotion = true;
    t.scene.setStackHidden(true);
    expect(t.pile()).toEqual([HIDDEN.x]);
  });

  it('draws the top item\'s arrows only while shown', () => {
    const t = setup(table([shock]));
    expect(t.arrows()).toBe(false);
    t.scene.setStackHidden(false);
    t.settle();
    expect(t.arrows()).toBe(true);
    t.scene.setStackHidden(true);
    t.settle();
    expect(t.arrows()).toBe(false);
  });

  it('gives DOM panels nothing off screen to stand beside', () => {
    const t = setup(table([shock]));
    expect(t.scene.anchorFor('shock')).toBeUndefined();
    expect(t.scene.anchorFor('wolf')).toBeDefined();
    t.scene.setStackHidden(false);
    expect(t.scene.anchorFor('shock')).toBeDefined();
  });
});

describe('a prompt with a candidate on the hidden stack', () => {
  it('shows the pile spread, and answering it hides the pile again', () => {
    const t = setup(table([shock, growth]));
    t.scene.setPrompt(asking(['shock']));
    t.settle();
    expect(t.shown()).toBe(true);
    const [a, b] = t.pile();
    expect((a! + b!) / 2).toBeCloseTo(VP.w / 2, 6);   // the clickable row, centered
    t.scene.setPrompt(asking());
    t.settle();
    expect(t.shown()).toBe(false);
    expect(t.pile()).toEqual([HIDDEN.x, HIDDEN.x]);
  });

  it('shows the pile for an ability wanted by its own id, not its source\'s', () => {
    const state = table([]);
    state.stack = [{ id: 'howl', controllerId: 'p2', kind: 'ability', text: [], card: wolf }];
    const t = setup(state);
    t.scene.setPrompt(asking(['howl']));
    t.settle();
    expect(t.shown()).toBe(true);
    expect(t.pile()).toEqual([VP.w / 2]);   // in the clickable row
    t.scene.setPrompt(asking());
    t.settle();
    expect(t.pile()).toEqual([HIDDEN.x]);
  });

  it('leaves it hidden when only the board is asked about', () => {
    const t = setup(table([shock]));
    t.scene.setPrompt(asking(['wolf']));
    t.settle();
    expect(t.shown()).toBe(false);
    expect(t.pile()).toEqual([HIDDEN.x]);
  });

  it.each([
    ['priority', { kind: 'priority', canPass: true, playable: { wolf: [{ kind: 'ability', text: 'Howl' }] } }],
    ['priority with only mana to tap for', { kind: 'priority', canPass: true, playable: { wolf: [{ kind: 'mana', text: 'Add {G}' }] } }],
    ['payMana', { kind: 'payMana', remaining: '{1}', sources: ['wolf'], canCancel: true }],
  ])('stays hidden on %s, though a usable permanent has an ability on the stack', (_name, pending) => {
    const state = table([]);
    state.stack = [{ id: 'howl', controllerId: 'p2', kind: 'ability', text: [], card: wolf }];
    const t = setup(state);
    t.scene.setPrompt({ ...asking(), pending: { promptId: 1, message: '', ...pending } } as unknown as PromptStoreState);
    t.settle();
    expect(t.shown()).toBe(false);
    expect(t.pile()).toEqual([HIDDEN.x]);
  });

  it('shows the pile when the prompt is there before the card is', () => {
    const t = setup(table([]));
    t.scene.setPrompt(asking(['shock']));
    expect(t.shown()).toBe(false);
    t.scene.present(table([shock]), [{ k: 'step', activePlayerId: 'p1' }]);
    t.settle();
    expect(t.shown()).toBe(true);
    expect(t.pile()).toEqual([VP.w / 2]);
  });
});

describe('a spell cast while the stack is hidden', () => {
  const cast = (t: ReturnType<typeof setup>): void => t.scene.present(table([shock]), [
    { k: 'move', objectId: 'shock', from: 'hand', to: 'stack', verb: 'cast' },
    { k: 'stackLink', stackId: 'stk-shock', objectId: 'shock' },
  ]);

  it('flies from the hand to the hidden point', () => {
    const t = setup(table([], [shock]));
    const actor = t.card('shock');
    const from = actor.pos.x;
    cast(t);
    t.inner.director.tick(16);
    expect(t.card('shock')).toBe(actor);
    expect(actor.pos.x).toBeGreaterThan(from);
    expect(actor.pos.x).toBeLessThan(HIDDEN.x);
    t.settle();
    expect(actor.pos).toMatchObject(HIDDEN);
  });

  it('still reaches the pile when it is shown mid-flight', () => {
    const t = setup(table([], [shock]));
    cast(t);
    t.inner.director.tick(16);
    t.scene.setStackHidden(false);
    t.settle();
    expect(t.card('shock').pos).toMatchObject(stackAnchor(VP));
  });
});

it('closes the preview of a stack card when the pile hides, even with the pointer on the panel', () => {
  const t = setup(table([shock]), false);
  const seen = vi.fn();
  t.scene.onObjectHover = seen;
  const { left, top, width, height } = t.card('shock').bounds();
  t.view.pointer = { x: left + width / 2, y: top + height / 2 };
  t.scene.getPreviewRect = () => ({ left, top, width, height });
  t.card('shock').view.emit('pointerover', { buttons: 0, pointerType: 'mouse' } as FederatedPointerEvent);
  for (let ms = 0; ms < HOVER_DWELL_MS; ms += 10) t.inner.director.tick(10);
  expect(seen.mock.lastCall?.[0]).toBe('shock');

  t.scene.setStackHidden(true);
  expect(seen.mock.lastCall).toEqual([undefined]);
  t.settle();
  expect(seen).toHaveBeenCalledTimes(2);   // and nothing opens it again on the way out
});
