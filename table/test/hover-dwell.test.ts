// Resting the pointer on a card opens its preview after HOVER_DWELL_MS, and Alt opens
// it at once. Time is the scene's own dt.

import type { Card, GameState, Id, Permanent, PromptStoreState } from '@night/core';
import type { Texture } from 'pixi.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Point } from '../src/layout/types';
import type { CardActor } from '../src/render/CardActor';
import { closeBrowse, toggleBrowse } from '../src/scene/carousel-store';
import type { ScreenAnchor } from '../src/scene/interaction';
import { HOVER_DWELL_MS } from '../src/tuning';
import { mkCard, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { cardFace, mountScene, standInCanvas } from './scene-harness';

standInCanvas();
afterEach(closeBrowse);

const bear = mkPerm('p1', { ...mkCreature('Bear'), id: 'bear' });
const elk = mkPerm('p1', { ...mkCreature('Elk'), id: 'elk' });
const wolf = mkPerm('p2', { ...mkCreature('Wolf'), id: 'wolf' });
const shock = mkCard('Shock', ['INSTANT'], { id: 'shock' });
const inHand = { ...mkCreature('Held'), id: 'held' };

const board = (mine: Permanent[] = [bear, elk], hand: Card[] = [inHand]): GameState => {
  const state = mkState([
    mkPlayer('p1', 'You', { human: true, handSize: hand.length, battlefield: mine, commandZone: [] }),
    mkPlayer('p2', 'Ana', { handSize: 2, battlefield: [wolf], commandZone: [] }),
  ], 'p1', { stack: [{ id: 's1', controllerId: 'p2', kind: 'spell', text: [], card: shock }] });
  state.me.hand = hand;
  return state;
};
const NOTHING_ASKED = { selected: [], inflight: false, cantPay: [] } as unknown as PromptStoreState;
const HOME = {
  bear: { seat: 'p1', u: 0.2, v: 0.4 }, elk: { seat: 'p1', u: 0.8, v: 0.4 }, wolf: { seat: 'p2', u: 0.5, v: 0.4 },
};

function setup(face?: Texture) {
  const t = mountScene(face);
  const seen = vi.fn((_id: Id | undefined, _anchor?: ScreenAnchor) => {});
  t.scene.onObjectHover = seen;
  let panel: ScreenAnchor | undefined;
  t.scene.getPreviewRect = () => panel;
  t.scene.setSpots(HOME, 0);
  t.scene.present(board());
  t.scene.setPrompt(NOTHING_ASKED);
  t.settle();
  const scene = t.scene as unknown as {
    pointer?: Point; buttonHeld: boolean; hoveredKey?: string; drag?: { mode: string; moved: boolean };
    setAltHeld(held: boolean): void; handlePointerDown(): void; handleWheel(e: unknown): void;
    endDrag(e: unknown): void; inspectActor(a: CardActor): void;
  };
  const actor = (id: Id): CardActor => [...t.inner.actors.values()].find(a => a.objectId === id)!;
  const center = (a: CardActor): Point => {
    const b = a.space === 'world' ? t.boundsOf(a) : a.hitBounds();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  };
  const fire = (type: string, a: CardActor, buttons = 0): void => {
    t.emit(a, type, { button: 0, buttons, pointerType: 'mouse', global: scene.pointer });
  };
  let on: CardActor | undefined;
  /** Move the pointer, as Pixi reports it: out of the old card, over the new. */
  const moveTo = (to: Id | CardActor | Point): void => {
    const a = typeof to === 'string' ? actor(to) : 'view' in to ? to : undefined;
    if (on !== undefined) fire('pointerout', on);
    scene.pointer = a !== undefined ? center(a) : to as Point;
    on = a;
    if (a !== undefined) fire('pointerover', a);
  };
  /** Frames of 10 ms. */
  const run = (ms: number): void => { for (let i = 0; i < ms; i += 10) t.inner.director.tick(10); };
  /** What is previewed now. */
  const open = (): Id | undefined => seen.mock.lastCall?.[0];
  const click = (): void => { scene.handlePointerDown(); scene.buttonHeld = false; };
  const wheel = (): void => scene.handleWheel({ deltaY: 100, deltaX: 0, preventDefault() {} });
  return {
    ...t, seen, inScene: scene, click, wheel, actor, center, fire, moveTo, run, open,
    setPanel: (r: ScreenAnchor | undefined) => { panel = r; },
  };
}
const FELT: Point = { x: 2, y: 2 };

describe('resting on a card', () => {
  it('takes 60 ms', () => {
    const t = setup();
    t.moveTo('bear');
    t.run(50);
    expect(t.seen).not.toHaveBeenCalled();
    t.run(10);
    expect(t.open()).toBe('bear');
  });

  it('opens its preview once, after the delay', () => {
    const t = setup();
    t.moveTo('bear');
    t.run(HOVER_DWELL_MS - 10);
    expect(t.seen).not.toHaveBeenCalled();
    t.run(20);
    t.run(1000);
    expect(t.seen).toHaveBeenCalledTimes(1);
    expect(t.open()).toBe('bear');
  });

  it('opens a card on the stack too', () => {
    const t = setup();
    t.moveTo('shock');
    t.run(HOVER_DWELL_MS);
    expect(t.open()).toBe('shock');
  });

  it('opens a card in the carousel too', () => {
    const t = setup();
    const state = board();
    state.players[1]!.graveyard = [mkCard('Bolt', ['INSTANT'], { id: 'bolt' })];
    toggleBrowse({ playerId: 'p2', zone: 'graveyard' });
    t.scene.present(state);
    t.settle();
    const { carouselActors } = t.scene as unknown as { carouselActors: Map<Id, CardActor> };
    t.moveTo([...carouselActors.values()][0]!);
    t.run(HOVER_DWELL_MS);
    expect(t.open()).toBe('bolt');
  });

  it('starts over on another card', () => {
    const t = setup();
    t.moveTo('bear');
    t.run(HOVER_DWELL_MS - 10);
    t.moveTo('elk');
    t.run(HOVER_DWELL_MS - 10);
    expect(t.seen).not.toHaveBeenCalled();
    t.run(10);
    expect(t.seen.mock.calls.map(c => c[0])).toEqual(['elk']);
  });

  it('starts over after the wheel', () => {
    const t = setup();
    t.moveTo('bear');
    t.run(HOVER_DWELL_MS - 10);
    t.wheel();
    t.run(HOVER_DWELL_MS - 10);
    expect(t.seen).not.toHaveBeenCalled();
    t.run(10);
    expect(t.open()).toBe('bear');
  });

  it('opens nothing more on a pressed card until the pointer has left it', () => {
    const t = setup();
    t.moveTo('bear');
    t.run(HOVER_DWELL_MS - 10);
    t.click();
    t.run(1000);
    t.wheel();
    t.run(1000);
    expect(t.seen).not.toHaveBeenCalled();
    t.moveTo(FELT);
    t.run(10);
    t.moveTo('bear');
    t.run(HOVER_DWELL_MS - 10);
    expect(t.seen).not.toHaveBeenCalled();
    t.run(10);
    expect(t.open()).toBe('bear');
  });

  it('opens nothing for a card just dropped under the pointer', () => {
    const t = setup(cardFace());      // of a card's size: it settles on the grid, a little off the pointer
    t.scene.onMoveCard = () => Promise.resolve();   // so it stays where it is dropped
    t.moveTo('bear');
    t.inScene.handlePointerDown();
    t.fire('pointerdown', t.actor('bear'), 1);
    t.inScene.pointer = { x: t.inScene.pointer!.x + 60, y: t.inScene.pointer!.y };
    t.run(50);
    expect(t.inScene.drag).toMatchObject({ mode: 'move', moved: true });
    t.inScene.endDrag({ clientX: t.inScene.pointer.x, clientY: t.inScene.pointer.y });
    t.inScene.buttonHeld = false;
    t.run(1000);
    expect(t.scene.pingTargetAtPointer()).toEqual({ card: 'bear' });   // still under it
    expect(t.seen).not.toHaveBeenCalled();
  });

  it('is for the mouse alone: a pen raises and opens nothing', () => {
    const t = setup();
    const restOn = (id: Id, pointerType: string): void => {
      const a = t.actor(id);
      const event = { button: 0, buttons: 0, pointerType, global: t.center(a) };
      t.inScene.pointer = event.global;
      t.emit(a, 'pointerover', event);
      t.run(HOVER_DWELL_MS);
      expect(t.inScene.hoveredKey).toBe(id === 'held' && pointerType === 'mouse' ? 'held' : undefined);
      t.emit(a, 'pointerout', event);
    };
    restOn('held', 'pen');
    restOn('bear', 'pen');
    expect(t.seen).not.toHaveBeenCalled();
    restOn('held', 'mouse');
    restOn('bear', 'mouse');
    expect(t.open()).toBe('bear');
  });

  it('never opens while a button is down', () => {
    const t = setup();
    t.moveTo('bear');
    t.inScene.handlePointerDown();
    t.run(1000);
    expect(t.seen).not.toHaveBeenCalled();
  });

  it('opens nothing for a card dragged across others', () => {
    const t = setup();
    t.moveTo('bear');
    t.fire('pointerdown', t.actor('bear'), 1);
    t.inScene.pointer = t.center(t.actor('elk'));
    t.run(10);
    expect(t.inScene.drag).toMatchObject({ mode: 'move', moved: true });
    t.fire('pointerover', t.actor('elk'), 1);
    t.run(1000);
    expect(t.seen).not.toHaveBeenCalled();
  });

  it('opens nothing for a card that is gone', () => {
    const t = setup();
    t.moveTo('bear');
    t.run(HOVER_DWELL_MS - 10);
    t.scene.present(board([elk]));
    t.run(1000);
    expect(t.seen).not.toHaveBeenCalled();
  });

  it('counts anew for the card that is under a still pointer once the first slid away', () => {
    const t = setup();
    t.moveTo('bear');
    t.run(HOVER_DWELL_MS - 10);
    t.scene.setSpots({ ...HOME, bear: HOME.elk, elk: HOME.bear }, 0);
    t.run(HOVER_DWELL_MS - 10);
    expect(t.seen).not.toHaveBeenCalled();
    t.run(20);
    expect(t.seen.mock.calls.map(c => c[0])).toEqual(['elk']);
  });

  it('leaves my hand to its lift', () => {
    const t = setup();
    t.moveTo('held');
    t.run(1000);
    expect(t.inScene.hoveredKey).toBe(t.actor('held').key);
    expect(t.seen).not.toHaveBeenCalled();
  });

  it('never opens a face-down card', () => {
    const t = setup();
    t.moveTo([...t.inner.actors.values()].find(a => a.placement.zone === 'hand' && a.space === 'world')!);
    t.run(1000);
    expect(t.seen).not.toHaveBeenCalled();
  });

  it('opens nothing more for a card just inspected', () => {
    const t = setup();
    t.moveTo('bear');
    t.inScene.inspectActor(t.actor('bear'));
    t.run(1000);
    expect(t.seen).not.toHaveBeenCalled();
  });
});

describe('an open preview', () => {
  const opened = () => {
    const t = setup();
    t.moveTo('bear');
    t.run(HOVER_DWELL_MS);
    expect(t.open()).toBe('bear');
    return t;
  };

  it('closes a moment after the pointer leaves', () => {
    const t = opened();
    t.moveTo(FELT);
    t.run(100);
    expect(t.open()).toBe('bear');
    t.run(100);
    expect(t.open()).toBeUndefined();
  });

  it('stays while the pointer is on the panel, whatever card is behind it', () => {
    const t = opened();
    const { x, y } = t.center(t.actor('elk'));
    t.setPanel({ left: x - 100, top: y - 100, width: 200, height: 200 });
    t.moveTo('elk');
    t.run(1000);
    t.inScene.setAltHeld(true);
    t.inScene.setAltHeld(false);
    t.run(10);
    expect(t.seen).toHaveBeenCalledTimes(1);
    t.setPanel(undefined);
    t.run(HOVER_DWELL_MS);
    expect(t.open()).toBe('elk');
  });

  it('closes on a press, and stays closed', () => {
    const t = opened();
    t.click();
    expect(t.open()).toBeUndefined();
    t.run(1000);
    expect(t.open()).toBeUndefined();
  });

  it('closes when its card is gone', () => {
    const t = opened();
    t.scene.present(board([elk]));
    t.run(1000);
    expect(t.open()).toBeUndefined();
  });
});

describe('Alt', () => {
  it('opens at once, and closes on release', () => {
    const t = setup();
    t.moveTo('bear');
    t.inScene.setAltHeld(true);
    expect(t.open()).toBe('bear');
    t.run(HOVER_DWELL_MS - 10);
    t.inScene.setAltHeld(false);
    expect(t.open()).toBeUndefined();
  });

  it('opens a pressed card at once', () => {
    const t = setup();
    t.moveTo('bear');
    t.click();
    t.inScene.setAltHeld(true);
    expect(t.open()).toBe('bear');
    t.run(1000);
    t.inScene.setAltHeld(false);
    expect(t.open()).toBeUndefined();
  });

  it('released after a long enough rest leaves the preview open', () => {
    const t = setup();
    t.moveTo('bear');
    t.inScene.setAltHeld(true);
    t.run(HOVER_DWELL_MS);
    t.inScene.setAltHeld(false);
    t.run(1000);
    expect(t.seen).toHaveBeenCalledTimes(1);
    expect(t.open()).toBe('bear');
  });

  it('pressed and released over a rested preview changes nothing', () => {
    const t = setup();
    t.moveTo('bear');
    t.run(HOVER_DWELL_MS);
    t.inScene.setAltHeld(true);
    t.run(50);
    t.inScene.setAltHeld(false);
    t.run(50);
    expect(t.seen).toHaveBeenCalledTimes(1);
    expect(t.open()).toBe('bear');
  });
});
