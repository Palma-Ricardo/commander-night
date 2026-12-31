// An ability on the stack is an object of its own: it shows its source's card, but a
// prompt names it by its own id, and it is not the source.

import type { FederatedPointerEvent } from 'pixi.js';
import type { Card, GameEvent, GameState, Id, PromptStoreState, StackItem } from '@night/core';
import { stackObjectId } from '@night/core/state/selectors';
import { describe, expect, it, vi } from 'vitest';
import type { CardActor } from '../src/render/CardActor';
import { layoutKeyed } from '../src/scene/keys';
import { promptSpreadsStack, promptWantsStack } from '../src/scene/prompt-objects';
import { mkCard, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { mountScene, standInCanvas } from './scene-harness';

standInCanvas();

const VP = { w: 1920, h: 1080 };
const wolf = mkPerm('p1', { ...mkCreature('Wolf'), id: 'wolf' }, true);
const ability = (id: Id, card: Card = wolf, targets: Id[] = ['p2']): StackItem =>
  ({ id, controllerId: 'p1', kind: 'ability', text: ['Howl'], card, targets });
const spell = (id: Id, targets: Id[] = []): StackItem =>
  ({ id: `stk-${id}`, controllerId: 'p1', kind: 'spell', text: [], card: mkCard(id, ['INSTANT'], { id }), targets });

/** Two howls from the one wolf, unless told otherwise. */
const table = (stack: StackItem[] = [ability('howl-1'), ability('howl-2')], battlefield = [wolf]): GameState => ({
  ...mkState([
    mkPlayer('p1', 'You', { human: true, handSize: 0, battlefield, commandZone: [] }),
    mkPlayer('p2', 'Ana', { handSize: 0, battlefield: [], commandZone: [] }),
  ], 'p1', { stack }),
  me: { playerId: 'p1', hand: [] },
});
const prompt = (pending?: object): PromptStoreState => ({
  selected: [], inflight: false, cantPay: [], pending: pending && { promptId: 1, message: '', ...pending },
} as unknown as PromptStoreState);
const asking = (...candidates: Id[]): PromptStoreState =>
  prompt({ kind: 'chooseTargets', min: 1, max: 1, required: true, candidates });
const wolfUsable = prompt({ kind: 'priority', canPass: true, playable: { wolf: [{ kind: 'ability', text: 'Howl' }] } });

function setup(state = table()) {
  const t = mountScene();
  t.scene.present(state);
  t.scene.setPrompt(prompt());
  t.scene.showTable();
  t.settle();
  const inner = t.scene as unknown as {
    pointer?: { x: number; y: number };
    handleActorOver(a: unknown, e: unknown): void;
    actorByObject(id: Id): unknown;
    world: { effects: { pingRipple: (...a: unknown[]) => void } };
    tether: (...a: unknown[]) => void;
    stackMirrors: Map<string, CardActor>;
  };
  const actor = (key: string) => t.inner.actors.get(key)!;
  /** The card of the pile on the screen, which is what a player clicks and points at. */
  const mirror = (key: string) => inner.stackMirrors.get(key)!;
  const centre = (a: CardActor) => {
    const { left, top, width, height } = t.boundsOf(a);
    return { x: left + width / 2, y: top + height / 2 };
  };
  const click = (key: string, button = 0) => {
    mirror(key).view.emit(button === 2 ? 'rightclick' : 'pointertap',
      { button, pointerType: 'mouse', global: centre(mirror(key)) } as FederatedPointerEvent);
  };
  /** Where the cards of that pile are, bottom first. */
  const pile = () => t.scene.scene().actors.filter(a => a.zone === 'stack').map(a => mirror(a.key).pos.x);
  return { ...t, view: inner, actor, mirror, centre, click, pile };
}

describe('stackObjectId', () => {
  it('is an ability\'s own id, and a spell\'s card', () => {
    expect(stackObjectId(ability('howl'))).toBe('howl');
    expect(stackObjectId({ id: 'bare', kind: 'ability', text: [] })).toBe('bare');
    expect(stackObjectId(spell('shock'))).toBe('shock');
  });
});

describe('the prompt rules', () => {
  const stack = [ability('howl-1'), ability('howl-2')];

  it('spread and want the pile for an ability by its own id', () => {
    expect(promptSpreadsStack(asking('howl-1'), stack)).toBe(true);
    expect(promptWantsStack(asking('howl-1'), stack)).toBe(true);
  });

  it('leave it alone for the source, which is on the felt', () => {
    expect(promptSpreadsStack(asking('wolf'), stack)).toBe(false);
    expect(promptWantsStack(asking('wolf'), stack)).toBe(false);
    expect(promptSpreadsStack(wolfUsable, stack)).toBe(false);
  });

  it('still go by a spell\'s card', () => {
    expect(promptSpreadsStack(asking('shock'), [spell('shock')])).toBe(true);
    expect(promptWantsStack(asking('shock'), [spell('shock')])).toBe(true);
  });
});

describe('two abilities of one permanent', () => {
  it('ring, spread and answer a click each as itself', () => {
    const t = setup();
    const clicked = vi.fn();
    t.scene.onObjectClick = clicked;
    const [a, b] = t.pile();
    t.scene.setPrompt(asking('howl-1', 'howl-2'));
    t.settle();
    expect(t.scene.highlights().sort()).toEqual(['howl-1', 'howl-2']);
    const [spreadA, spreadB] = t.pile();
    expect(spreadB! - spreadA!).toBeGreaterThan(b! - a!);
    t.click('howl-1');
    t.click('howl-2');
    expect(clicked.mock.calls).toEqual([['howl-1'], ['howl-2']]);
  });

  it('do not ring or act as their source', () => {
    const t = setup();
    t.scene.setPrompt(wolfUsable);
    t.settle();
    const on = (a: CardActor) => a.view.cursor === 'pointer';
    expect([t.actor('wolf'), t.actor('howl-1'), t.actor('howl-2')].map(on)).toEqual([true, false, false]);
    expect([t.mirror('howl-1'), t.mirror('howl-2')].map(on)).toEqual([false, false]);
  });

  it('stay two actors when their source is gone from the table', () => {
    const state = table(undefined, []);
    const links = new Map([['howl-1', 'wolf'], ['howl-2', 'wolf']]);
    expect([...layoutKeyed(state, {}, VP, links).keys()].filter(k => k !== undefined && /howl|wolf/.test(k)))
      .toEqual(['howl-1', 'howl-2']);
  });

  it('leave one at a time, and the other stays the same card', () => {
    const t = setup();
    const first = t.actor('howl-1');
    t.scene.present(table([ability('howl-1')]), [{ k: 'step', activePlayerId: 'p1' }]);
    t.settle();
    expect(t.actor('howl-1')).toBe(first);
    expect(t.actor('howl-2')).toBeUndefined();
    expect(t.actor('wolf').placement.zone).toBe('battlefield');
  });

  it('are not touched when their source dies', () => {
    const t = setup();
    const die = vi.spyOn(t.actor('howl-1'), 'die');
    const died: GameEvent = { k: 'move', objectId: 'wolf', from: 'battlefield', to: 'exile', verb: 'destroy' };
    t.scene.present(table(undefined, []), [died]);
    t.settle();
    expect(die).not.toHaveBeenCalled();
    expect(t.pile()).toHaveLength(2);
  });
});

describe('reading an ability on the stack', () => {
  it('right-click inspects it, with its source\'s card', () => {
    const t = setup();
    const inspected = vi.fn();
    t.scene.onInspect = inspected;
    t.click('howl-2', 2);
    expect(inspected).toHaveBeenCalledWith('howl-2', wolf);
  });

  it('a ping on it goes to its source, which has a place on the felt', () => {
    const t = setup();
    const a = t.actor('howl-2');
    t.view.pointer = t.centre(t.mirror('howl-2'));
    t.view.handleActorOver(a, { pointerType: 'mouse', buttons: 0 });
    expect(t.scene.pingTargetAtPointer()).toEqual({ card: 'wolf' });
  });

  it('the top one draws its arrows from its source and to its target', () => {
    const t = setup();
    const tether = vi.spyOn(t.view, 'tether');
    t.scene.present(table([ability('howl-1'), ability('howl-2')]), [
      { k: 'stackLink', stackId: 'howl-2', objectId: 'wolf' }]);
    t.settle();
    tether.mockClear();
    t.scene.setStackHidden(true);
    t.scene.setStackHidden(false);
    t.settle();
    const [source, target] = tether.mock.calls.slice(-2);
    expect(source!.slice(1, 3)).toEqual([t.centre(t.actor('wolf')), t.centre(t.mirror('howl-2'))]);
    expect(target![1]).toEqual(t.centre(t.mirror('howl-2')));
  });

  it('a spell aimed at it points at it, not at its source', () => {
    const t = setup(table([ability('howl-1'), ability('howl-2'), spell('stifle', ['howl-1'])]));
    const tether = vi.spyOn(t.view, 'tether');
    t.scene.setStackHidden(true);
    t.scene.setStackHidden(false);
    t.settle();
    expect(tether.mock.lastCall![2]).toEqual(t.centre(t.mirror('howl-1')));
  });
});

describe('the pointer on an ability on the stack', () => {
  const bear = mkPerm('p2', { ...mkCreature('Bear'), id: 'bear' }, true);
  /** Two howls with the same text, of the wolf and of another like it, with a spell on them. */
  const twin = mkPerm('p1', { ...mkCreature('Wolf'), id: 'twin' }, true);
  const state = table([ability('howl-1'), ability('howl-2', twin), spell('shock')], [wolf, twin, bear]);
  type Table = ReturnType<typeof setup>;
  /** The arrows with the pointer on the middle of a drawing, or on none. No event told of a source. */
  const lines = (t: Table, key?: string, drawing: 'table' | 'screen' = 'screen'): unknown[][] => {
    const tether = vi.spyOn(t.view, 'tether');
    t.view.pointer = key === undefined ? { x: 2, y: 2 } : middle(t, key, drawing);
    if (key !== undefined) t.view.handleActorOver(t.actor(key), { pointerType: 'mouse', buttons: 0 });
    t.inner.director.tick(16);
    t.inner.director.tick(16);
    const calls = tether.mock.calls.map(([, from, to]) => [from, to]);
    tether.mockRestore();
    return calls;
  };
  /** A point of an item that no other covers: near the left edge, where only older ones reach. */
  const middle = (t: Table, key: string, drawing: 'table' | 'screen') => {
    const { left, top, width, height } = t.boundsOf(drawing === 'screen' ? t.mirror(key) : t.actor(key));
    return { x: left + width * (drawing === 'screen' ? 0.05 : 0.15), y: top + height / 2 };
  };

  it.each(['table', 'screen'] as const)('draws an arrow from that drawing of it to its own source: %s', drawing => {
    const t = setup(state);
    expect(lines(t)).toEqual([]);
    for (const [key, source] of [['howl-1', 'wolf'], ['howl-2', 'twin']] as const) {
      const from = t.centre(drawing === 'screen' ? t.mirror(key) : t.actor(key));
      expect(lines(t, key, drawing).at(-1), key).toEqual([from, t.centre(t.actor(source))]);
    }
    expect(lines(t).at(-1)).toBeUndefined();
  });

  it('draws one for the item on top too, once', () => {
    const t = setup(table([ability('howl-1'), ability('howl-2', twin, [])], [wolf, twin]));
    expect(lines(t, 'howl-2')).toEqual([[t.centre(t.mirror('howl-2')), t.centre(t.actor('twin'))]]);
    // With its link known the standing arrow is there already.
    const linked = setup(table([ability('howl-1')], [wolf, twin]));
    linked.scene.present(table([ability('howl-1'), ability('howl-2', twin, [])], [wolf, twin]),
      [{ k: 'stackLink', stackId: 'howl-2', objectId: 'twin' }]);
    linked.settle();
    expect(lines(linked, 'howl-2')).toEqual([[linked.centre(linked.actor('twin')), linked.centre(linked.mirror('howl-2'))]]);
  });

  it('draws none for a spell, nor when the source is gone', () => {
    const t = setup(state);
    expect(lines(t, 'stk-shock')).toEqual([]);
    const orphan = setup(table([ability('howl-1'), ability('howl-2'), spell('shock')], []));
    expect(lines(orphan, 'howl-1')).toEqual([]);
  });

  it('draws one to a source that lies in a graveyard now', () => {
    const buried = table([ability('howl-1'), spell('shock')], []);
    buried.players[0]!.graveyard = [wolf];
    const t = setup(buried);
    expect(t.actor('wolf').placement.zone).toBe('graveyard');
    expect(lines(t, 'howl-1')).toEqual([[t.centre(t.mirror('howl-1')), t.centre(t.actor('wolf'))]]);
  });

  it('draws none to a source in my hand', () => {
    const held = mkCard('cycler', ['INSTANT'], { id: 'cycler' });
    const mine = table([ability('howl-1', held), spell('shock')]);
    mine.me.hand = [held];
    expect(lines(setup(mine), 'howl-1')).toEqual([]);
  });
});
