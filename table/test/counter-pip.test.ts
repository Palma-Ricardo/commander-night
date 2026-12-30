// The blue pip of a card with counters: where it is on the card, what the pointer meets
// there, and what a click on it does.

import { Graphics, Text, type Container } from 'pixi.js';
import type { GameState, Id, PromptStoreState } from '@night/core';
import { describe, expect, it, vi } from 'vitest';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import { poseOf, project, type CameraPose } from '../src/camera/pose';
import { corners, LYING } from '../src/camera/stance';
import type { Point } from '../src/layout/types';
import { TAP_ANGLE } from '../src/layout/world';
import { badges, PIP_BLUE, pipRect } from '../src/render/card-chrome';
import type { CardPose } from '../src/render/card-pose';
import { placed } from '../src/render/world3d/cards';
import { mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { cardFace, mountScene, standInCanvas, world3d } from './scene-harness';

standInCanvas();

const pose = (over: Partial<CardPose> = {}): CardPose => ({
  x: 1000, y: 1000, rotation: 0, facing: 0, scale: 0.5, restScale: 0.5, lift: 0, stretch: { x: 1, y: 1 }, ...LYING, layer: 0,
  texture: cardFace(), tint: 0xffffff, alpha: 1, fade: 1, flash: 0,
  chrome: { counters: true, tapped: false, faceDown: false }, ...over,
});

/** A point on a card on the screen, `across` and `down` from its middle in texture px, as
 *  the card itself is read. */
function pointOn(card: CardPose, shot: CameraPose, viewport: { w: number; h: number }, across: number, down: number): Point {
  const [tl, tr, , bl] = corners(placed(card));
  const { width, height } = card.texture;
  const u = across / width + 0.5, v = down / height + 0.5;
  const at = (k: 'x' | 'y' | 'z'): number => tl[k] + (tr[k] - tl[k]) * u + (bl[k] - tl[k]) * v;
  return project(shot, viewport, { x: at('x'), y: at('y'), z: at('z') })!;
}

describe('the pip', () => {
  const chrome = { counters: true, tapped: false, faceDown: false };

  it('is one blue dot with a white ring, against the middle of the right border and inside it', () => {
    const [pip, ...rest] = badges(chrome, 200, 184);
    expect(rest).toEqual([]);
    const drawn = pip!.make();
    const all = (node: Container): Container[] => [node, ...node.children.flatMap(c => all(c as Container))];
    expect(all(drawn).some(n => n instanceof Text)).toBe(false);
    const fills = all(drawn).flatMap(n => (n instanceof Graphics ? n.context.instructions : []))
      .map(i => (i.data as { style: { color: number } }).style.color);
    expect(PIP_BLUE).toBe(0x4aa3ff);
    expect(fills).toEqual([0xffffff, PIP_BLUE]);
    // 22 px across, and the 2 px ring around that.
    expect(pipRect(200)).toEqual({ x: 74, y: -13, w: 26, h: 26 });
    const holder = drawn.getLocalBounds();
    expect([drawn.x + holder.x, drawn.y + holder.y, holder.width, holder.height]).toEqual([74, -13, 26, 26]);
  });

  it('is not there without counters', () => {
    expect(badges({ ...chrome, counters: false }, 200, 184)).toEqual([]);
  });
});

describe('World3D.pick', () => {
  const VP = { w: 1600, h: 900 };
  const mount = (view = TABLE_VIEW) => {
    const world = world3d(VP.w, VP.h), preset = camera(view, VP);
    world.setCamera({ preset }, VP);
    const on = (card: CardPose, across: number, down = 0): Point => pointOn(card, poseOf(preset, VP), VP, across, down);
    return { world, on };
  };
  const PIP = { kind: 'card', key: 'a', part: 'counters' }, BODY = { kind: 'card', key: 'a' };
  const cards: [string, Partial<CardPose>][] = [
    ['mine', {}], ['a far seat’s', { y: 400, facing: Math.PI }], ['tapped', { rotation: TAP_ANGLE }],
    ['a far seat’s, tapped', { y: 400, facing: Math.PI, rotation: TAP_ANGLE }],
    ['landing', { stretch: { x: 1.16, y: 0.74 }, lift: 20 }],
    ['in the air', { height: 200, layer: 3, yaw: 0.3, pitch: -0.9, rotation: 0.2 }],
  ];

  it.each(cards)('finds the pip on the card’s own right border: %s', (_, over) => {
    const { world, on } = mount(seatView(0));
    const card = pose(over);
    world.putCard('a', card);
    // Near its edges, 26 px of the card's own scale; a landing card is stretched, its pip not.
    const { x: sx, y: sy } = card.stretch;
    for (const [across, down] of [[100 - 1 / sx, 0], [100 - 25 / sx, 0], [100 - 13 / sx, 12 / sy], [100 - 13 / sx, -12 / sy]] as const) {
      expect(world.pick(on(card, across, down))).toEqual(PIP);
    }
    for (const [across, down] of [[100 - 27 / sx, 0], [100 - 13 / sx, 14 / sy], [100 - 13 / sx, -14 / sy], [-90, 0], [0, 0]] as const) {
      expect(world.pick(on(card, across, down))).toEqual(BODY);
    }
  });

  it('puts it on my left of a far seat’s card, and at the bottom of a card turned right', () => {
    const { on } = mount();
    const middle = (card: CardPose): Point => on(card, 0), pip = (card: CardPose): Point => on(card, 87);
    const far = pose({ facing: Math.PI }), turned = pose({ rotation: Math.PI / 2 });
    expect(pip(far).x).toBeLessThan(middle(far).x);
    expect(pip(turned).y).toBeGreaterThan(middle(turned).y);
  });

  it('is of the card on top alone, and none without counters', () => {
    const { world, on } = mount();
    const card = pose();
    world.setCardOrder(['a', 'b']);
    world.putCard('a', card);
    world.putCard('b', pose({ chrome: { ...card.chrome, counters: false } }));
    expect(world.pick(on(card, 87))).toEqual({ kind: 'card', key: 'b' });
    world.removeCard('b');
    expect(world.pick(on(card, 87))).toEqual(PIP);
    world.putCard('a', pose({ chrome: { ...card.chrome, counters: false } }));
    expect(world.pick(on(card, 87))).toEqual(BODY);
  });
});

describe('a click on the pip', () => {
  const board = (): GameState => mkState([
    mkPlayer('p1', 'You', { human: true, handSize: 0, commandZone: [], battlefield: [
      { ...mkPerm('p1', { ...mkCreature('Beetle'), id: 'beetle' }), counters: [{ name: '+1/+1', count: 2 }] },
      mkPerm('p1', { ...mkCreature('Bear'), id: 'bear' }),
    ] }),
    mkPlayer('p2', 'Ana', { handSize: 0, commandZone: [], battlefield: [] }),
  ], 'p1');
  const asking = (pending: object): PromptStoreState =>
    ({ selected: [], inflight: false, cantPay: [], pending: { promptId: 1, message: '', ...pending } }) as unknown as PromptStoreState;
  const TARGET = asking({ kind: 'chooseTargets', min: 1, max: 1, candidates: ['beetle'] });
  const priority = (more: object = {}): PromptStoreState => asking({ kind: 'priority', canPass: true, playable: {}, ...more });

  function setup(prompt = TARGET) {
    const t = mountScene(cardFace());
    const calls = { onObjectClick: vi.fn(), onInspect: vi.fn(), onFocusSeat: vi.fn(), onPointTarget: vi.fn() };
    Object.assign(t.scene, calls);
    t.scene.setSpots({ beetle: { seat: 'p1', u: 0.3, v: 0.4 }, bear: { seat: 'p1', u: 0.7, v: 0.4 } }, 0);
    t.scene.present(board());
    t.scene.setPrompt(prompt);
    t.settle();
    const inner = t.scene as unknown as { drag?: { mode: string }; size: { w: number; h: number } };
    const on = (id: Id, across: number): Point => {
      const { preset, pose: free } = t.inner.director.cameraShot();
      return pointOn(t.inner.actors.get(id)!.pose(), free ?? poseOf(preset, inner.size), inner.size, across, 0);
    };
    const { view } = t.inner.world;
    const fire = (type: string, global: Point, button = 0): void => {
      view.emit(type as 'pointerdown', { button, buttons: 1, pointerId: 1, pointerType: 'mouse', global } as never);
    };
    const click = (from: Point, to = from): void => { fire('pointerdown', from); fire('pointertap', to); };
    const inspected = (): Id[] => calls.onInspect.mock.calls.map(c => c[0] as Id);
    return { ...t, ...calls, internals: inner, view, fire, click, inspected, pip: on('beetle', 87), body: on('beetle', 0), bear: on('bear', 87) };
  }

  it.each<[string, PromptStoreState]>([
    ['a target prompt for the card', TARGET],
    ['a mana payment it can make', asking({ kind: 'payMana', sources: ['beetle'], remaining: '{G}' })],
    ['a priority in which it can act', priority({ playable: { beetle: [{ kind: 'ability', text: 'Sting' }] } })],
    ['an attack it may join', priority({ combat: { role: 'attackers', candidates: ['beetle'], declared: [] } })],
  ])('opens the sheet and does nothing else: %s', (_, prompt) => {
    const t = setup(prompt);
    t.fire('pointerdown', t.pip);
    expect(t.internals.drag).toBeUndefined();
    expect(t.inspected()).toEqual([]);
    t.fire('pointertap', t.pip);
    expect(t.inspected()).toEqual(['beetle']);
    expect(t.onObjectClick).not.toHaveBeenCalled();
    t.click(t.body);   // beside it the card answers as ever
    expect(t.onObjectClick.mock.calls).toEqual([['beetle']]);
    expect(t.inspected()).toEqual(['beetle']);
  });

  it('cannot drag the card, which its body can', () => {
    const t = setup(priority());
    t.fire('pointerdown', t.pip);
    expect(t.internals.drag).toBeUndefined();
    t.fire('pointertap', t.pip);
    t.fire('pointerdown', t.body);
    expect(t.internals.drag?.mode).toBe('move');
  });

  it('needs the press and the release on the same pip', () => {
    const t = setup();
    t.click(t.pip, t.bear);
    t.click(t.pip, t.body);
    t.click(t.bear, t.pip);
    expect(t.inspected()).toEqual([]);
    expect(t.onObjectClick).not.toHaveBeenCalled();
    t.click(t.body, t.pip);   // the card's own click, that ended a little farther right
    expect(t.inspected()).toEqual([]);
    expect(t.onObjectClick.mock.calls).toEqual([['beetle']]);
  });

  it('still inspects the card once on a right-click', () => {
    const t = setup();
    for (const type of ['pointerdown', 'rightclick', 'pointertap']) t.fire(type, t.pip, 2);
    expect(t.inspected()).toEqual(['beetle']);
  });

  it('is Quick Tap’s while Q is held, also when Q is let go first', () => {
    const t = setup(priority());
    t.scene.beginQuickTapSelect();
    t.fire('pointerdown', t.pip);
    expect(t.scene.endQuickTapSelect()).toEqual(['beetle']);
    t.fire('pointertap', t.pip);
    expect(t.inspected()).toEqual([]);
    t.click(t.pip);
    expect(t.inspected()).toEqual(['beetle']);
  });

  it('is the player’s whose placard lies over it, when that is asked for', () => {
    const t = setup();
    (t.scene as unknown as { placardTargetAt(): Id }).placardTargetAt = () => 'p2';
    t.click(t.pip);
    expect(t.onObjectClick.mock.calls).toEqual([['p2']]);
    expect(t.inspected()).toEqual([]);
  });

  it('shows a hand over the pip, and not beside it', () => {
    const t = setup(priority());
    const cursors = [t.body, t.pip, t.body].map(p => { t.fire('pointermove', p); return t.view.cursor; });
    expect(cursors).toEqual(['default', 'pointer', 'default']);
  });

  it('shows no hand over the pip while Q is held, as a click there opens nothing', () => {
    const t = setup(priority());
    t.scene.beginQuickTapSelect();
    t.fire('pointermove', t.pip);
    expect(t.view.cursor).toBe('default');
    t.scene.endQuickTapSelect();
    t.fire('pointermove', t.pip);
    expect(t.view.cursor).toBe('pointer');
  });
});
