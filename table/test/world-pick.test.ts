// What is under a point on the table: the shared geometry, the 2D renderer's answer
// from it, and the scene's.

import { View3D } from '@pixi/3d';
import { Texture, TextureSource } from 'pixi.js';
import type { GameState, Id, PromptStoreState } from '@night/core';
import { describe, expect, it, vi } from 'vitest';
import { camera, TABLE_VIEW, worldToScreen } from '../src/camera/camera';
import { poseOf, project, type CameraPose } from '../src/camera/pose';
import { LYING } from '../src/camera/stance';
import { spotToWorld } from '../src/layout/board-rect';
import type { Point } from '../src/layout/types';
import { seatLayouts, WORLD } from '../src/layout/world';
import type { CardPose } from '../src/render/card-pose';
import { cardQuad, pickCard, pointInQuad, type Quad } from '../src/render/world/geometry';
import { World2D } from '../src/render/world/World2D';
import { World3D } from '../src/render/world3d/World3D';
import type { Projector } from '../src/scene/interaction';
import { mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { cardFace, mountScene, standInCanvas } from './scene-harness';

standInCanvas();

const FACE = { w: 200, h: 280 };

const pose = (over: Partial<CardPose> = {}): CardPose => ({
  x: 0, y: 0, rotation: 0, facing: 0, scale: 1, restScale: 1, lift: 0, stretch: { x: 1, y: 1 }, ...LYING, layer: 0,
  texture: Texture.WHITE, tint: 0xffffff, alpha: 1, fade: 1, flash: 0,
  chrome: { counters: [], tapped: false, faceDown: false }, ...over,
});

describe('a card\u2019s quad', () => {
  const FLAT: Projector = { toScreen: p => p, scaleAt: () => 1 };

  it('is its projected corners, from the top left clockwise', () => {
    const half: Projector = { toScreen: p => ({ x: p.x / 2, y: p.y / 2 }), scaleAt: () => 0.5 };
    expect(cardQuad(pose({ x: 1000, y: 1000, scale: 2, lift: 100 }), FACE, half))
      .toEqual([{ x: 400, y: 310 }, { x: 600, y: 310 }, { x: 600, y: 590 }, { x: 400, y: 590 }]);
  });

  it('holds a point in a tapped card, but not in the corner the upright card would cover', () => {
    const upright = cardQuad(pose(), FACE, FLAT);
    const tapped = cardQuad(pose({ rotation: Math.PI / 2 }), FACE, FLAT);
    const corner = { x: 90, y: 130 };
    const side = { x: 130, y: 90 };
    expect([pointInQuad(corner, upright), pointInQuad(corner, tapped)]).toEqual([true, false]);
    expect([pointInQuad(side, upright), pointInQuad(side, tapped)]).toEqual([false, true]);
  });

  it('turns with a card that is easing its half turn', () => {
    const quad = cardQuad(pose({ facing: Math.PI / 2 }), { w: 200, h: 100 }, FLAT);
    expect([pointInQuad({ x: 0, y: 80 }, quad), pointInQuad({ x: 80, y: 0 }, quad)]).toEqual([true, false]);
  });

  it('holds nothing when the card has no size', () => {
    expect(pointInQuad({ x: 5, y: 5 }, cardQuad(pose(), { w: 0, h: 0 }, FLAT))).toBe(false);
  });

  it('is found under a point from the top of the order down', () => {
    const at = (x: number): Quad => cardQuad(pose({ x }), FACE, FLAT);
    const quads = new Map([['a', at(0)], ['b', at(100)]]);
    expect(pickCard({ x: 50, y: 0 }, ['a', 'b'], quads)).toBe('b');
    expect(pickCard({ x: 50, y: 0 }, ['b', 'a'], quads)).toBe('a');
    expect(pickCard({ x: 50, y: 0 }, ['a', 'b', 'not drawn'], quads)).toBe('b');
    expect(pickCard({ x: 500, y: 0 }, ['a', 'b'], quads)).toBeUndefined();
  });
});

describe('World2D.pick', () => {
  const VP = { w: 1920, h: 1080 };
  const mount = () => {
    const world = new World2D(() => Texture.WHITE);
    world.setCamera({ preset: camera(TABLE_VIEW, VP) }, VP);
    return world;
  };
  const texture = cardFace();

  it('finds the last of 30 stacked tokens, and the one below once it is gone', () => {
    const world = mount();
    const at = { x: 1000, y: 1000 };
    for (let i = 0; i < 30; i++) world.putCard(`t${i}`, pose({ texture, x: at.x + i * 3, y: at.y }));
    const p = world.toScreen(at);
    expect(world.pick(p)).toEqual({ kind: 'card', key: 't29' });
    world.removeCard('t29');
    expect(world.pick(p)).toEqual({ kind: 'card', key: 't28' });
    expect(world.cardQuad('t29')).toBeUndefined();
  });

  it('goes by the order given, also when that comes before the cards', () => {
    const world = mount();
    world.setCardOrder(['a', 'b', 'c']);
    for (const key of ['c', 'a', 'b']) world.putCard(key, pose({ texture, x: 1000, y: 1000 }));
    const p = world.toScreen({ x: 1000, y: 1000 });
    expect(world.pick(p)).toEqual({ kind: 'card', key: 'c' });
    world.setCardOrder(['b', 'c', 'a']);
    expect(world.pick(p)).toEqual({ kind: 'card', key: 'a' });
  });

  it('gives the table point where there is no card, and nothing off the table', () => {
    const world = mount();
    world.putCard('a', pose({ texture, x: 1000, y: 1000 }));
    for (const at of [{ x: 40, y: 60 }, { x: WORLD.w - 40, y: WORLD.h - 60 }]) {
      const hit = world.pick(world.toScreen(at));
      expect(hit?.kind).toBe('felt');
      const got = (hit as { at: Point }).at;
      expect(got.x).toBeCloseTo(at.x, 6);
      expect(got.y).toBeCloseTo(at.y, 6);
    }
    expect(world.pick(world.toScreen({ x: -20, y: 1000 }))).toBeUndefined();
    expect(world.pick(world.toScreen({ x: 1000, y: WORLD.h + 20 }))).toBeUndefined();
  });
});

describe('World2D', () => {
  it('ignores the facing, which is the 3D table\u2019s', () => {
    const world = new World2D(() => Texture.WHITE);
    const texture = cardFace();
    world.putCard('a', pose({ texture, x: 1000, y: 1000 }));
    world.putCard('b', pose({ texture, x: 1000, y: 1000, facing: 1 }));
    expect(world.cardQuad('b')).toEqual(world.cardQuad('a'));
    expect(world.deep).toBe(false);
  });
});

describe('World3D.pick', () => {
  const VP = { w: 1600, h: 900 };
  const PRESET = camera(TABLE_VIEW, VP);
  const image = (w = 200, h = 280): Texture => new Texture({ source: new TextureSource({ width: w, height: h }) });
  const mount = () => {
    const world = new World3D({
      bakeFelt: () => image(), roomImages: () => ({ floor: image(), wall: image() }), labelTexture: () => image(8, 8),
      bake: () => ({ texture: image(8, 8), rect: { x: 0, y: 0, w: 8, h: 8 } }),
      resolution: () => 1, now: () => 0, lookHeld: () => false,
    }, () => new View3D({ width: VP.w, height: VP.h }));
    world.setCamera({ preset: PRESET }, VP);
    return world;
  };
  const texture = image();
  const AIR = { x: 1200, y: 900, height: 200 };
  const onScreen = (shot: CameraPose = poseOf(PRESET, VP)): Point =>
    project(shot, VP, { x: AIR.x, y: AIR.height, z: AIR.y })!;

  it('finds a card in the air over the one lying under it on the screen', () => {
    const world = mount();
    expect(world.deep).toBe(true);
    const p = onScreen();
    const under = world.toWorld(p)!;
    world.putCard('air', pose({ ...AIR, texture, layer: 1 }));
    world.putCard('table', pose({ ...under, texture }));   // later in the order
    expect(world.pick(p)).toEqual({ kind: 'card', key: 'air' });
    expect(world.cardsAt(p)).toEqual(['air', 'table']);
    // Not where it would lie if it were on the table.
    world.removeCard('table');
    expect(world.pick(world.toScreen({ x: AIR.x, y: AIR.y + 135 }))?.kind).toBe('felt');
    world.putCard('air', pose({ ...AIR, height: 0, texture }));   // laid down
    expect(world.pick(world.toScreen({ x: AIR.x, y: AIR.y + 135 }))).toEqual({ kind: 'card', key: 'air' });
  });

  it('finds the later of two in the air, but a higher layer before either', () => {
    const world = mount();
    const p = onScreen();
    for (const key of ['a', 'b']) world.putCard(key, pose({ ...AIR, texture, layer: 1 }));
    expect(world.cardsAt(p)).toEqual(['b', 'a']);
    world.setCardOrder(['b', 'a']);
    expect(world.pick(p)).toEqual({ kind: 'card', key: 'a' });
    world.putCard('b', pose({ ...AIR, texture, layer: 2 }));
    expect(world.cardsAt(p)).toEqual(['b', 'a']);
  });

  it('gives what is behind a hand card seen from behind', () => {
    const world = mount();
    const eye = { x: AIR.x, y: 500, z: AIR.y - 600 };
    const shot: CameraPose = { ...poseOf(PRESET, VP), eye, yaw: Math.PI, pitch: -0.4, viewOffset: { x: 0, y: 0 } };
    world.setCamera({ preset: PRESET, pose: shot }, VP);
    const p = onScreen(shot);
    const hand = pose({ ...AIR, texture, pitch: 0, layer: 2 });
    world.putCard('table', pose({ ...world.toWorld(p)!, texture }));
    world.putCard('hand', hand);
    expect(world.pick(p)).toEqual({ kind: 'card', key: 'table' });
    world.removeCard('table');
    expect(world.pick(p)?.kind).toBe('felt');
    world.putCard('hand', { ...hand, yaw: Math.PI });
    expect(world.pick(p)).toEqual({ kind: 'card', key: 'hand' });
    world.putCard('hand', { ...hand, layer: 1 });   // a pile card has no side to hide
    expect(world.pick(p)).toEqual({ kind: 'card', key: 'hand' });
  });

  it('finds a card easing its half turn where it is drawn', () => {
    const world = mount();
    world.putCard('a', pose({ texture: image(200, 100), x: 1000, y: 1000, facing: Math.PI / 2 }));
    expect(world.pick(world.toScreen({ x: 1000, y: 1080 }))).toEqual({ kind: 'card', key: 'a' });
    expect(world.pick(world.toScreen({ x: 1080, y: 1000 }))?.kind).toBe('felt');
  });
});

const creature = (id: Id, tapped = false) => mkPerm('p1', { ...mkCreature(id), id }, tapped);
/** `under` and `over` overlap, `over` on top; `tapped` lies apart. */
const board = (): GameState => mkState([
  mkPlayer('p1', 'You', {
    human: true, handSize: 0, commandZone: [], battlefield: [creature('under'), creature('over'), creature('tapped', true)],
  }),
  mkPlayer('p2', 'Ana', { handSize: 0, commandZone: [], battlefield: [] }),
], 'p1');
const SPOTS = {
  under: { seat: 'p1', u: 0.2, v: 0.4 }, over: { seat: 'p1', u: 0.22, v: 0.4 }, tapped: { seat: 'p1', u: 0.8, v: 0.4 },
};
const targeting = (...candidates: Id[]) => ({
  selected: [], inflight: false, cantPay: [],
  pending: { kind: 'chooseTargets', promptId: 1, message: '', min: 1, max: 1, candidates },
} as unknown as PromptStoreState);

function table() {
  const t = mountScene(cardFace());
  t.scene.setSpots(SPOTS, 0);
  t.scene.present(board());
  t.settle();
  const inner = t.scene as unknown as { dropTargetAt(p: Point, sourceId: Id): Id | undefined };
  const at = (id: keyof typeof SPOTS): Point =>
    worldToScreen(t.inner.director.cameraPreset(), spotToWorld(seatLayouts(board()), SPOTS[id])!);
  const box = (id: Id) => t.scene.scene().actors.find(a => a.objectId === id)!.screen!;
  return { ...t, at, box, drop: (p: Point, source: Id = 'x') => inner.dropTargetAt(p, source) };
}

describe('where a drag is dropped', () => {
  it('is the first card there in the order they came, not the top one', () => {
    const t = table();
    expect([...t.inner.actors.keys()].filter(k => k in SPOTS)).toEqual(['under', 'over', 'tapped']);
    expect(t.drop(t.at('over'))).toBe('under');
    expect(t.drop(t.at('over'), 'under')).toBe('over');
    t.scene.setPrompt(targeting('over'));
    expect(t.drop(t.at('over'))).toBe('over');
  });

  it('is a card anywhere in the box around it', () => {
    const t = table();
    const b = t.box('tapped');
    expect(t.drop({ x: b.left + 1, y: b.top + 1 })).toBe('tapped');
    expect(t.drop({ x: b.left - 1, y: b.top - 1 })).toBe('p1');   // my quadrant
  });
});

describe('the pointer on the table', () => {
  /** As Pixi reports it, on the one view that listens for every card. */
  function pointer() {
    const t = table();
    const calls = { onObjectClick: vi.fn(), onFocusSeat: vi.fn(), onInspect: vi.fn() };
    Object.assign(t.scene, calls);
    const { view } = t.inner.world;
    const fire = (type: string, global: Point, button = 0): void => {
      view.emit(type as 'pointerdown', { button, buttons: 1, pointerId: 1, pointerType: 'mouse', global } as never);
    };
    const click = (from: Point, to = from): void => { fire('pointerdown', from); fire('pointertap', to); };
    const felt = worldToScreen(t.inner.director.cameraPreset(), spotToWorld(seatLayouts(board()), { seat: 'p1', u: 0.5, v: 0.4 })!);
    return { ...t, ...calls, view, fire, click, felt };
  }

  it('clicks the top card, only when pressed and let go on it', () => {
    const t = pointer();
    t.scene.setPrompt(targeting('under', 'over', 'tapped'));
    t.click(t.at('over'));
    expect(t.onObjectClick.mock.calls).toEqual([['over']]);
    t.click(t.at('over'), t.at('tapped'));
    t.click(t.at('over'), t.felt);
    t.click(t.felt, t.at('over'));
    expect(t.onObjectClick).toHaveBeenCalledTimes(1);
    expect(t.onFocusSeat).not.toHaveBeenCalled();
    t.click(t.felt);
    expect(t.onFocusSeat).toHaveBeenCalledTimes(1);
  });

  it('inspects the card right-clicked', () => {
    const t = pointer();
    t.fire('pointerdown', t.at('tapped'), 2);
    t.fire('rightclick', t.at('tapped'), 2);
    expect(t.onInspect.mock.calls.map(c => c[0])).toEqual(['tapped']);
  });

  it('is a hand over a card with something to click, wherever it came from', () => {
    const t = pointer();
    t.scene.setPrompt(targeting('tapped'));
    const cursors = (['tapped', 'over'] as const).map(id => { t.fire('pointermove', t.at(id)); return t.view.cursor; });
    t.fire('pointermove', t.felt);
    expect([...cursors, t.view.cursor]).toEqual(['pointer', 'default', 'default']);
  });

  it('is reported as the harness\u2019s pick, and answers a press only on the table', () => {
    const t = pointer();
    const { pickAt } = t.scene.scene();
    expect([t.at('over'), t.at('tapped'), t.felt].map(p => pickAt!(p))).toEqual(['over', 'tapped', undefined]);
    const off = { x: 1, y: 1 };
    expect(t.view.hitArea!.contains(t.felt.x, t.felt.y)).toBe(true);
    expect(t.view.hitArea!.contains(off.x, off.y)).toBe(false);
  });
});

it('a card is drawn by the table while it lies there, and by itself in my hand, and answers in both', () => {
  const t = mountScene(cardFace());
  const onInspect = vi.fn();
  t.scene.onInspect = onInspect;
  const card = { ...mkCreature('Rover'), id: 'rover' };
  const at = (zone: 'hand' | 'battlefield'): GameState => {
    const state = mkState([
      mkPlayer('p1', 'You', {
        human: true, handSize: 0, commandZone: [], battlefield: zone === 'hand' ? [] : [mkPerm('p1', card)],
      }),
      mkPlayer('p2', 'Ana', { handSize: 0, commandZone: [], battlefield: [] }),
    ], 'p1');
    state.me.hand = zone === 'hand' ? [card] : [];
    return state;
  };
  for (const [i, zone] of (['battlefield', 'hand', 'battlefield', 'hand'] as const).entries()) {
    t.scene.present(at(zone));
    t.settle();
    const actor = t.inner.actors.get('rover')!;
    const onTable = zone === 'battlefield';
    expect(t.inner.world.cardQuad('rover') !== undefined).toBe(onTable);
    expect(actor.view.parent !== null).toBe(!onTable);
    const { left, top, width, height } = t.boundsOf(actor);
    const global = { x: left + width / 2, y: top + height / 2 };
    expect(t.scene.scene().pickAt!(global)).toBe('rover');
    for (const type of ['pointerdown', 'rightclick']) {
      t.emit(actor, type, { button: 2, buttons: 2, pointerId: 1, pointerType: 'mouse', global });
    }
    expect(onInspect).toHaveBeenCalledTimes(i + 1);
  }
});

it('the harness is told where the table is on the screen by what draws it', () => {
  const t = mountScene(cardFace());
  t.scene.present(board());
  t.settle();
  const preset = t.inner.director.cameraPreset();
  const { camera: seen, toScreen } = t.scene.scene();
  for (const p of [{ x: 0, y: 0 }, { x: 1700, y: 1234 }]) expect(toScreen!(p)).toEqual(worldToScreen(preset, p));
  expect(seen).toStrictEqual({ view: 'seat:0', x: preset.x, y: preset.y, scale: preset.scale });
});
