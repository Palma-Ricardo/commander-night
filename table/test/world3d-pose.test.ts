// The 3D world from a camera no preset reaches: everything is still drawn, and found,
// where the pose math (camera/pose.ts) says, upright tiles stand clear of the table, and
// what is behind the eye is nowhere.

import { View3D, type FlatMaterial, type Mesh3D } from '@pixi/3d';
import { Texture, TextureSource, type Container, type Text } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import { poseOf, project, type CameraPose } from '../src/camera/pose';
import type { Point, Size } from '../src/layout/types';
import { seatLayouts, TAP_ANGLE, WORLD } from '../src/layout/world';
import type { CardChrome, CardPose } from '../src/render/card-pose';
import { tableToWorld3d } from '../src/render/world3d/camera3d';
import { CLEAR } from '../src/render/world3d/surfaces';
import { World3D } from '../src/render/world3d/World3D';
import { buildFurniture, CommanderMemo, type BuiltFurniture, type FurnitureModel } from '../src/scene/furniture';
import { mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { cardFace, mountScene, standInCanvas } from './scene-harness';

standInCanvas();

const VP: Size = { w: 1600, h: 900 };
const FACE: Size = { w: 200, h: 184 };
const PRESET = camera(TABLE_VIEW, VP);
const image = (w = FACE.w, h = FACE.h): Texture => new Texture({ source: new TextureSource({ width: w, height: h }) });
const bare: CardChrome = { counters: [], tapped: false, faceDown: false };
const card = (over: Partial<CardPose> = {}): CardPose => ({
  x: 600, y: 700, rotation: 0, facing: 0, scale: 0.5, restScale: 0.5, lift: 0, stretch: { x: 1, y: 1 },
  texture: image(), tint: 0xffffff, alpha: 1, fade: 1, flash: 0, chrome: bare, ...over,
});

const TURNED: CameraPose = {
  eye: { x: 1900, y: 1400, z: 2600 }, yaw: 0.6, pitch: -0.5, fovY: 0.8, viewOffset: { x: 0.07, y: -0.11 },
};
/** Looking at the table's center from `out` away on the ground, turned by `yaw`. */
const around = (yaw: number, pitch: number, out = 1500): CameraPose => ({
  eye: {
    x: WORLD.w / 2 + Math.sin(yaw) * out, y: -Math.tan(pitch) * out, z: WORLD.h / 2 + Math.cos(yaw) * out,
  },
  yaw, pitch, fovY: 1, viewOffset: { x: 0, y: 0 },
});
/** Over the table's middle, level, looking at the far edge: the near half is behind it. */
const INSIDE: CameraPose = {
  eye: { x: WORLD.w / 2, y: 200, z: WORLD.h / 2 }, yaw: 0, pitch: -0.2, fovY: 1, viewOffset: { x: 0, y: 0 },
};

/** A 40×20 plate in the card's bottom right corner. */
const BADGE = { x: FACE.w / 2 - 40, y: FACE.h / 2 - 20, w: 40, h: 20 };

function mount(pose?: CameraPose) {
  const view3d = new View3D({ width: VP.w, height: VP.h });
  const labels = new Map<string, Texture>();
  const world = new World3D({
    bakeFelt: () => image(),
    labelTexture: (text: Text, resolution) => {
      const texture = image(Math.ceil(text.text.length * 8 * resolution), Math.ceil(20 * resolution));
      labels.set(text.text, texture);
      return texture;
    },
    bake: (_: Container) => ({ texture: image(8, 8), rect: BADGE }),
    resolution: () => 1,
  }, () => view3d);
  const look = (to: CameraPose | undefined): void => {
    world.setCamera({ preset: PRESET, ...(to !== undefined && { pose: to }) }, VP);
    world.frame(0);
  };
  look(pose);
  const drawn = (): Mesh3D[] => (view3d.root.children as unknown as Mesh3D[])
    .filter(c => 'renderOrder' in c && c.visible)
    .sort((a, b) => a.renderOrder - b.renderOrder);
  const showing = (texture: Texture): Mesh3D =>
    drawn().find(m => (m.material as FlatMaterial).textures.baseColor === texture)!;
  /** A corner of a tile in the room (−1 or 1 on each axis, y up). */
  const spot = (mesh: Mesh3D, sx: number, sy: number) => mesh.toGlobal({ x: sx / 2, y: sy / 2, z: 0 });
  const corner = (mesh: Mesh3D, sx: number, sy: number): Point => view3d.worldToScreen(spot(mesh, sx, sy))!;
  /** Top left, top right, bottom right, bottom left, as it reads. */
  const corners = (mesh: Mesh3D): Point[] =>
    [corner(mesh, -1, 1), corner(mesh, 1, 1), corner(mesh, 1, -1), corner(mesh, -1, -1)];
  const lowest = (mesh: Mesh3D): number =>
    Math.min(...[[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, y]) => spot(mesh, x!, y!).y));
  return { world, view3d, labels, look, drawn, showing, corner, corners, lowest };
}

const near = (a: Point, b: Point, within = 0.01): void => {
  expect(Math.hypot(a.x - b.x, a.y - b.y), `${JSON.stringify(a)} is at ${JSON.stringify(b)}`).toBeLessThan(within);
};
const onFelt = (pose: CameraPose, p: Point) => project(pose, VP, tableToWorld3d(p))!;
const turned = ({ x, y }: Point, a: number): Point =>
  ({ x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a) });
const model = (over: Partial<FurnitureModel>): FurnitureModel =>
  ({ shapes: [], labels: [], placardShapes: [], placardLabels: [], ...over });

describe('the camera at a pose', () => {
  it('says where a table point is as the 3D camera draws it, and back', () => {
    const { world, view3d } = mount(TURNED);
    for (const u of [0, 0.25, 0.5, 0.75, 1]) for (const v of [0, 0.25, 0.5, 0.75, 1]) {
      const p = { x: u * WORLD.w, y: v * WORLD.h };
      near(world.toScreen(p), view3d.worldToScreen(tableToWorld3d(p))!);
      expect(world.scaleAt(p)).toBeCloseTo(onFelt(TURNED, p).scale, 12);
      near(world.toWorld(world.toScreen(p))!, p, 1e-6);
    }
  });

  it('goes back to the preset it had when the pose is cleared', () => {
    const { world, view3d, look } = mount();
    world.setFurniture(model({
      shapes: [{ rect: { x: 100, y: 200, w: 300, h: 50 }, fill: { color: 1, alpha: 1 }, group: { key: 'g', pivot: { x: 250, y: 225 } } }],
      labels: [{ key: 'a', text: 'Ann', style: { fontSize: 20 }, ax: 0, ay: 0.5, anchor: { x: 120, y: 225 } }],
    }));
    world.frame(0);
    const { root } = view3d;
    const all = () => [...root.children, view3d.camera].map(c => c.getGlobalTransform().toArray().map(n => Math.round(n * 1e6) / 1e6 + 0));
    const before = all();
    look(TURNED);
    expect(all()).not.toEqual(before);
    look(undefined);
    expect(all()).toEqual(before);
  });
});

describe('picking at a pose', () => {
  const cards: Record<string, CardPose> = {
    plain: card(), tapped: card({ x: 900, rotation: TAP_ANGLE }), far: card({ x: 1800, y: 300, facing: Math.PI }),
    host: card({ x: 1300, y: 1100 }), aura: card({ x: 1300, y: 1060 }), lifted: card({ x: 1500, y: 700, lift: 40 }),
  };

  it('finds each card where it is drawn, the one on top first', () => {
    const { world, view3d } = mount(TURNED);
    world.setCardOrder(['plain', 'tapped', 'far', 'aura', 'host', 'lifted']);
    for (const [key, pose] of Object.entries(cards)) world.putCard(key, pose);
    // The aura shows only past the host's top edge.
    const seen = (key: string): Point =>
      key === 'aura' ? { x: 1300, y: 1060 - 40 } : { x: cards[key]!.x, y: cards[key]!.y - cards[key]!.lift };
    for (const key of Object.keys(cards)) {
      expect(world.pick(view3d.worldToScreen(tableToWorld3d(seen(key)))!)).toEqual({ kind: 'card', key });
    }
  });

  it('finds the bare felt, and nothing off the table or over the horizon', () => {
    const { world } = mount(INSIDE);
    const hit = world.pick(onFelt(INSIDE, { x: 1200, y: 300 }));
    expect(hit?.kind).toBe('felt');
    near((hit as { at: Point }).at, { x: 1200, y: 300 }, 1e-6);
    expect(world.pick(onFelt(INSIDE, { x: 1200, y: -20 }))).toBeUndefined();
    expect(world.pick({ x: 800, y: 5 })).toBeUndefined();
  });

  it('never finds a card behind the eye, which has no place on the screen', () => {
    const { world, drawn } = mount(INSIDE);
    const behind = card({ x: 1258, y: 1400, chrome: { ...bare, pt: '2/2' }, highlight: { color: 1, width: 1, pulse: 1, fill: 0 } });
    world.putCard('behind', behind);
    world.putCard('ahead', card({ x: 1258, y: 300 }));
    expect(world.cardQuad('behind')).toBeUndefined();
    expect(world.scaleAt(behind)).toBe(0);
    expect(world.cardQuad('ahead')).toBeDefined();
    for (let x = 0; x <= VP.w; x += 40) for (let y = 0; y <= VP.h; y += 20) {
      expect(world.pick({ x, y })).not.toEqual({ kind: 'card', key: 'behind' });
    }
    expect(drawn()).toHaveLength(2);   // the two faces: a card with no scale wears nothing
  });

  it('gives a card reaching past the eye the box of what is in front of it', () => {
    const { world } = mount(INSIDE);
    world.putCard('a', card({ x: 1258, y: 818 }));
    const quad = world.cardQuad('a')!;
    for (const p of quad) expect([p.x, p.y].every(Number.isFinite)).toBe(true);
    // Its far edge is in front, so that is where the box begins.
    expect(Math.min(...quad.map(p => p.y))).toBeCloseTo(onFelt(INSIDE, { x: 1258, y: 818 - 46 }).y, 6);
  });
});

describe('an upright label at a pose', () => {
  const poses: [string, CameraPose][] = [
    ['turned', TURNED], ['from the side, shallow', around(Math.PI / 2, -0.35)], ['from behind, steep', around(Math.PI, -1.3)],
  ];
  const anchor = { x: 1300, y: 760 };
  const spec = { key: 'count', text: 'GY 12', style: { fontSize: 20 }, ax: 0, ay: 0, anchor };

  it.each(poses)('stands clear of the table on the pixels it would cover there: %s', (_, pose) => {
    const { world, labels, showing, corners, lowest } = mount(pose);
    world.setFurniture(model({ labels: [spec] }));
    world.frame(0);
    const image = labels.get('GY 12')!;
    const tile = showing(image);
    expect(lowest(tile)).toBeGreaterThanOrEqual(CLEAR - 1e-3);
    const [tl, tr, br, bl] = corners(tile) as [Point, Point, Point, Point];
    near({ x: (tl.x + br.x) / 2, y: (tl.y + br.y) / 2 }, onFelt(pose, anchor));   // a lone one centers there
    near(tr, { x: tl.x + image.width, y: tl.y });
    near(bl, { x: tl.x, y: tl.y + image.height });
  });

  it('is not drawn behind the eye, and is again in front of it', () => {
    const { world, labels, look, showing } = mount(INSIDE);
    world.setFurniture(model({ labels: [{ ...spec, anchor: { x: 1258, y: 1400 } }] }));
    world.frame(0);
    expect(labels.size).toBe(0);
    look(TURNED);
    const tile = showing(labels.get('GY 12')!);
    expect(tile.visible).toBe(true);
    look(INSIDE);
    expect(tile.visible).toBe(false);
  });

  it('can be seen though its middle is over the horizon', () => {
    const level = { ...INSIDE, pitch: 0 };
    const { world, labels, showing, corners } = mount(level);
    const anchor = { x: 1258, y: -9000 };
    world.setFurniture(model({ labels: [{ ...spec, anchor, ay: 1, group: { key: 'g', pivot: { x: 1258, y: -8000 } } }] }));
    world.frame(0);
    expect(corners(showing(labels.get('GY 12')!))[0]!.y).toBeLessThan(VP.h / 2);
  });
});

describe('a badge at a pose', () => {
  it.each([['steep', around(Math.PI / 2, -1.2)], ['shallow', around(Math.PI / 2, -0.4)]])(
    'of a tapped far card sits at the card’s own corner: %s', (_, pose) => {
      const { world, drawn, corner, lowest } = mount(pose);
      const p = card({ x: 1500, y: 500, rotation: TAP_ANGLE, facing: Math.PI, chrome: { ...bare, pt: '2/2' } });
      world.putCard('a', p);
      const badge = drawn()[1]!;
      const turn = TAP_ANGLE + Math.PI;
      const own = turned({ x: FACE.w / 4, y: FACE.h / 4 }, turn);   // at half size
      const pin = onFelt(pose, { x: p.x + own.x, y: p.y + own.y });
      const scale = 0.5 * onFelt(pose, p).scale;
      const off = turned({ x: -20 * scale, y: -10 * scale }, turn + pose.yaw);
      near(corner(badge, 0, 0), { x: pin.x + off.x, y: pin.y + off.y });
      // It leans as it does at a preset, at the card's scale.
      const l = corner(badge, -1, 0), r = corner(badge, 1, 0);
      expect(Math.atan2(r.y - l.y, r.x - l.x)).toBeCloseTo(TAP_ANGLE, 4);
      expect(Math.hypot(r.x - l.x, r.y - l.y)).toBeCloseTo(40 * scale, 2);
      expect(lowest(badge)).toBeGreaterThanOrEqual(CLEAR - 1e-3);
    });
});

describe('a plate at a pose', () => {
  const state = mkState(['p1', 'p2', 'p3', 'p4'].map(id => mkPlayer(id, `Player ${id}`, { human: id === 'p1' })), 'p1');
  const seats = seatLayouts(state);
  const furniture = (): BuiltFurniture =>
    buildFurniture({ state, seats, commanders: new CommanderMemo(), prompt: undefined }, text => text.length * 8);

  it.each([0, Math.PI / 2, Math.PI])('is upright, and its text stays on it (yaw %s)', yaw => {
    const pose = around(yaw, -1);
    const { world, labels, drawn, showing, corners } = mount(pose);
    world.setFurniture(furniture());
    world.frame(0);
    for (const seat of seats) {
      const { x, y, w, h } = seat.nameplate;
      const middle = onFelt(pose, { x: x + w / 2, y: y + h / 2 });
      const tl = { x: middle.x - w / 2 * middle.scale, y: middle.y - h / 2 * middle.scale };
      const br = { x: middle.x + w / 2 * middle.scale, y: middle.y + h / 2 * middle.scale };
      const want = [tl, { x: br.x, y: tl.y }, br, { x: tl.x, y: br.y }];
      // Square to the screen about its middle, whichever way the table is turned.
      expect(drawn().some(m => corners(m).every((c, i) => Math.hypot(c.x - want[i]!.x, c.y - want[i]!.y) < 0.01))).toBe(true);
      for (const c of corners(showing(labels.get(seat.player.name)!))) {
        expect(c.x).toBeGreaterThan(tl.x);
        expect(c.x).toBeLessThan(br.x);
        expect(c.y).toBeGreaterThan(tl.y);
        expect(c.y).toBeLessThan(br.y);
      }
    }
  });

  it('covers the text of a plate behind it, and keeps its own on top', () => {
    const plate = (key: string, y: number, color: number) => {
      const group = { key, pivot: { x: 1300, y } };
      return {
        shape: { rect: { x: 1200, y: y - 20, w: 200, h: 40 }, fill: { color, alpha: 1 }, group },
        label: { key, text: key, style: { fontSize: 20 }, ax: 0.5, ay: 0.5, anchor: group.pivot, group },
      };
    };
    const [a, b] = [plate('a', 780, 0xaa), plate('b', 820, 0xbb)];
    /** The plates' colors and their text, bottom to top. */
    const order = (yaw: number) => {
      const { world, labels, drawn } = mount(around(yaw, -0.3));
      world.setFurniture(model({ placardShapes: [a.shape, b.shape], placardLabels: [a.label, b.label] }));
      world.frame(0);
      return drawn().slice(1).map(m => {
        const { textures, baseColor } = m.material as FlatMaterial;
        return [...labels].find(([, t]) => t === textures.baseColor)?.[0] ?? baseColor;
      });
    };
    expect(order(0)).toEqual([0xaa, 'a', 0xbb, 'b']);
    expect(order(Math.PI)).toEqual([0xbb, 'b', 0xaa, 'a']);
  });

  it('is not drawn when its middle is behind the eye', () => {
    const { world, drawn } = mount(INSIDE);
    const rect = { x: 1200, y: 1300, w: 100, h: 40 };
    world.setFurniture(model({
      shapes: [{ rect, fill: { color: 1, alpha: 1 }, stroke: { width: 1, color: 2, alpha: 1 }, group: { key: 'g', pivot: { x: 1250, y: 1320 } } }],
    }));
    world.frame(0);
    expect(drawn()).toHaveLength(1);   // the felt
  });
});

describe('an effect at a pose', () => {
  const nodes = (world: World3D) => world.effects.worldFx.children.map(c => c.visible);

  it('is not drawn while any of it is behind the eye', () => {
    const { world, look } = mount(INSIDE);
    const ahead = { x: 1258, y: 300 }, behind = { x: 1258, y: 1400 };
    world.effects.dustRing(ahead);
    world.effects.dustRing(behind);
    world.effects.attackArrow(behind, ahead);
    world.effects.ghost(image(), behind, behind, 0.5);
    world.frame(0);
    expect(nodes(world)).toEqual([true, false, false, false]);
    look(TURNED);
    expect(nodes(world)).toEqual([true, true, true, true]);
  });
});

describe('the scene at a pose', () => {
  /** p1's wolf is near me and its ability on the stack aims at p3's bear, far away. */
  const setup = () => {
    const state = mkState(['p1', 'p2', 'p3', 'p4'].map(id => mkPlayer(id, id, {
      human: id === 'p1', battlefield: [mkPerm(id, { ...mkCreature(), id: `${id}-bear` })],
    })), 'p1', {
      stack: [{ id: 'howl', controllerId: 'p1', kind: 'ability', text: ['Howl'], card: { ...mkCreature(), id: 'p1-bear' }, targets: ['p3-bear', 'p1'] }],
    });
    const t = mountScene(cardFace(), { renderer: '3d', world: mount().world });
    t.scene.present(state, [{ k: 'stackLink', stackId: 'howl', objectId: 'p1-bear' }]);
    t.scene.showTable();
    t.settle();
    const screenOf = (id: string) => t.scene.scene().actors.find(a => a.objectId === id)!.screen;
    return { ...t, screenOf };
  };
  const NEAR_SEAT = { x: 600, y: 1500 };
  /** Low and level just short of the far half: all of the near one is behind it. */
  const FAR_HALF: CameraPose = { ...INSIDE, eye: { x: WORLD.w / 2, y: 80, z: 790 }, pitch: 0 };

  it('shows the harness’s pose until it is cleared', () => {
    const t = setup();
    const before = t.scene.scene();
    expect(before.camera!.pose).toBeUndefined();
    const { eye, yaw, pitch, fovY } = INSIDE;
    before.setPose!({ eye, yaw, pitch, fovY });
    t.settle();
    expect(t.scene.scene().camera!.pose).toEqual({ eye, yaw, pitch, fovY });
    near(t.scene.scene().toScreen!({ x: 1200, y: 300 })!, project(INSIDE, { w: 1920, h: 1080 }, { x: 1200, y: 0, z: 300 })!);
    before.setPose!(undefined);
    t.settle();
    expect(t.scene.scene().camera).toEqual(before.camera);
  });

  it('gives what is behind the eye no box, no anchor and no arrow', () => {
    const t = setup();
    const tether = vi.spyOn(t.scene as unknown as { tether(...a: unknown[]): void }, 'tether');
    expect(t.screenOf('p1-bear')).toBeDefined();
    t.scene.scene().setPose!(FAR_HALF);
    tether.mockClear();
    t.inner.director.tick(16);
    expect(t.screenOf('p1-bear')).toBeUndefined();
    expect(t.scene.anchorFor('p1-bear')).toBeUndefined();
    expect(t.scene.scene().toScreen!(NEAR_SEAT)).toBeUndefined();
    expect(t.screenOf('p3-bear')).toBeDefined();
    expect(tether).toHaveBeenCalledTimes(1);   // to the far bear; not from mine, nor to my seat
    t.scene.scene().setPose!(undefined);
    tether.mockClear();
    t.inner.director.tick(16);
    expect(tether.mock.calls.length).toBeGreaterThan(1);
  });

  it('starts a card that leaves the table from behind the eye where it is going', () => {
    const t = setup();
    t.scene.scene().setPose!(FAR_HALF);
    t.settle();
    const actor = [...t.inner.actors.values()].find(a => a.objectId === 'p1-bear')!;
    const placement = { ...actor.placement, x: 800, y: 900, scale: 0.7 };
    (t.scene as unknown as { reproject(a: unknown, to: object): void }).reproject(actor, { space: 'screen', placement });
    expect({ ...actor.pos, scale: actor.scaleNow }).toMatchObject({ x: 800, y: 900, scale: 0.7 });
  });
});

it('a pose at a preset’s own place draws on the preset’s pixels', () => {
  const preset = camera(seatView(2), VP);
  const { world } = mount(poseOf(preset, VP));
  const flat = mount().world;
  flat.setCamera({ preset }, VP);
  for (const p of [{ x: 100, y: 100 }, { x: 1800, y: 400 }]) {
    near(world.toScreen(p), flat.toScreen(p), 1e-6);
    expect(world.scaleAt(p)).toBeCloseTo(flat.scaleAt(p), 9);
  }
});
