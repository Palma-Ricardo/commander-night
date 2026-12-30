// The 3D world from a camera no preset reaches: everything is still drawn, and found,
// where the pose math (camera/pose.ts) says, upright tiles stand clear of the table, and
// what is behind the eye is nowhere.

import { View3D, type FlatMaterial, type Mesh3D } from '@pixi/3d';
import type { PromptStoreState } from '@night/core';
import { Texture, TextureSource, type Container, type Text } from 'pixi.js';
import { describe, expect, it, vi } from 'vitest';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import { poseOf, project, tableToWorld3d, type CameraPose, type CameraShot } from '../src/camera/pose';
import { LYING } from '../src/camera/stance';
import type { Point, Size } from '../src/layout/types';
import { seatLayouts, TAP_ANGLE, WORLD } from '../src/layout/world';
import type { CardChrome, CardPose } from '../src/render/card-pose';
import { chromeAnchor } from '../src/render/world3d/cards';
import { CLEAR, RASTER_MAX_RATIO } from '../src/render/world3d/surfaces';
import { SETTLE_MS, World3D } from '../src/render/world3d/World3D';
import { buildFurniture, CommanderMemo, type BuiltFurniture, type FurnitureModel } from '../src/scene/furniture';
import { FROZEN, seenFrom } from './frozen-view';
import { mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { cardFace, mountScene, standInCanvas } from './scene-harness';

standInCanvas();

const VP: Size = { w: 1600, h: 900 };
const FACE: Size = { w: 200, h: 184 };
const PRESET = camera(TABLE_VIEW, VP);
const image = (w = FACE.w, h = FACE.h): Texture => new Texture({ source: new TextureSource({ width: w, height: h }) });
const bare: CardChrome = { counters: [], tapped: false, faceDown: false };
const card = (over: Partial<CardPose> = {}): CardPose => ({
  x: 600, y: 700, rotation: 0, facing: 0, scale: 0.5, restScale: 0.5, lift: 0, stretch: { x: 1, y: 1 }, ...LYING, layer: 0,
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
    roomImages: () => ({ floor: image(), wall: image() }),
    labelTexture: (text: Text, resolution) => {
      const texture = image(Math.ceil(text.text.length * 8 * resolution), Math.ceil(20 * resolution));
      labels.set(text.text, texture);
      return texture;
    },
    bake: (_: Container) => ({ texture: image(8, 8), rect: BADGE }),
    resolution: () => 1, now: () => 0, lookHeld: () => false,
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
  const spots = (mesh: Mesh3D) => [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([x, y]) => spot(mesh, x!, y!));
  const lowest = (mesh: Mesh3D): number =>
    Math.min(...spots(mesh).map(s => s.y));
  return { world, view3d, labels, look, drawn, showing, corner, corners, spots, lowest };
}

const near = (a: Point, b: Point, within = 0.01): void => {
  expect(Math.hypot(a.x - b.x, a.y - b.y), `${JSON.stringify(a)} is at ${JSON.stringify(b)}`).toBeLessThan(within);
};
/** Long enough for the camera to settle, and the text to be made sharp. */
const rest = (world: World3D): void => { for (let ms = 0; ms <= SETTLE_MS + 16; ms += 16) world.frame(16); };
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

  it('still has the preset’s scale to give, which caps how fine text is made', () => {
    const { world, look } = mount(TURNED);
    const preset = seenFrom(FROZEN['1600x900'][0]);
    for (const p of [{ x: 0, y: 0 }, { x: 700, y: 900 }, { x: WORLD.w, y: WORLD.h }]) {
      look(TURNED);
      expect(world.presetScaleAt(p)).toBeCloseTo(preset.scaleAt(p), 9);
      expect(Math.abs(world.scaleAt(p) - preset.scaleAt(p))).toBeGreaterThan(1e-3);
      look(undefined);
      expect(world.presetScaleAt(p)).toBeCloseTo(preset.scaleAt(p), 9);
    }
  });

  it('goes back to the preset it had when the pose is cleared', () => {
    const { world, view3d, look } = mount();
    world.setFurniture(model({
      shapes: [{ rect: { x: 100, y: 200, w: 300, h: 50 }, fill: { color: 1, alpha: 1 } }],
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
    host: card({ x: 1300, y: 1100 }), aura: card({ x: 1300, y: 1060 }), lifted: card({ x: 1500, y: 700, lift: 80 }),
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

  it('goes by a card’s own turned and lifted outline', () => {
    const { world, view3d } = mount(TURNED);
    world.putCard('tapped', cards.tapped!);
    world.putCard('lifted', cards.lifted!);
    const at = (p: Point) => world.pick(view3d.worldToScreen(tableToWorld3d(p))!);
    /** A place on the tapped card as it reads, from its middle, in half extents. */
    const on = (x: number, y: number): Point => {
      const off = turned({ x: 50 * x, y: 46 * y }, TAP_ANGLE);
      return { x: 900 + off.x, y: 700 + off.y };
    };
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      expect(at(on(0.97 * x, 0.97 * y)), `inside ${x},${y}`).toEqual({ kind: 'card', key: 'tapped' });
      expect(at(on(1.03 * x, 0.97 * y))?.kind, `past the side at ${x},${y}`).toBe('felt');
      expect(at(on(0.97 * x, 1.03 * y))?.kind, `past the end at ${x},${y}`).toBe('felt');
    }
    expect(at({ x: 1500, y: 700 - 80 + 45 })).toEqual({ kind: 'card', key: 'lifted' });
    expect(at({ x: 1500, y: 700 })?.kind).toBe('felt');   // where it would lie, unlifted
  });

  it('names every card at a point, the top one first', () => {
    const { world, view3d } = mount(TURNED);
    world.setCardOrder(['aura', 'host', 'plain']);
    for (const key of ['plain', 'host', 'aura']) world.putCard(key, cards[key]!);
    const at = (p: Point) => world.cardsAt(view3d.worldToScreen(tableToWorld3d(p))!);
    expect(at({ x: 1300, y: 1080 })).toEqual(['host', 'aura']);
    expect(at({ x: 1300, y: 1020 })).toEqual(['aura']);
    expect(at({ x: 1000, y: 200 })).toEqual([]);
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

describe('text furniture', () => {
  const state = mkState(['p1', 'p2', 'p3', 'p4'].map(id => mkPlayer(id, `Player ${id}`, { human: id === 'p1' })), 'p1');
  const seats = seatLayouts(state);
  const furniture = (): BuiltFurniture =>
    buildFurniture({ state, seats, commanders: new CommanderMemo(), prompt: undefined }, text => text.length * 8);

  const presets = [TABLE_VIEW, seatView(0), seatView(2)].map(v => camera(v, VP));
  const shots: [string, CameraShot][] = [
    ...presets.map((preset, i): [string, CameraShot] => [`preset ${i}`, { preset }]),
    ...[0, 1, 2, 4].map((n): [string, CameraShot] => [`pose turned ${n}/4`, { preset: PRESET, pose: around(n * Math.PI / 4, -1) }]),
  ];

  it.each(shots)('lies on the table where the layout has it, read from its own seat’s side: %s', (_, shot) => {
    const { world, labels, drawn, showing, corners, spots } = mount();
    world.setCamera(shot, VP);
    const built = furniture();
    world.setFurniture(built);
    world.frame(0);
    for (const m of drawn()) for (const s of spots(m)) expect(s.y).toBeCloseTo(0, 9);
    const at = (x: number, y: number): Point => world.toScreen({ x, y });
    for (const { nameplate, placard } of seats) for (const { x, y, w, h } of [nameplate, placard]) {
      const want = [at(x, y), at(x + w, y), at(x + w, y + h), at(x, y + h)];
      expect(drawn().some(m => corners(m).every((c, i) => Math.hypot(c.x - want[i]!.x, c.y - want[i]!.y) < 0.01))).toBe(true);
    }
    // The stand-in images are 8 a letter by 20, and as large on the table, but for rounding.
    for (const { text, anchor, ax, ay } of [...built.labels, ...built.placardLabels].filter(l => l.text.startsWith('Player'))) {
      const image = labels.get(text)!, scale = world.scaleAt(anchor);
      const w = image.width / (2 * scale), h = image.height / (2 * scale);   // twice as fine as shown
      const x = anchor.x - ax * w, y = anchor.y - ay * h;
      const { corner, nameplate: n } = seats.find(s => text.endsWith(s.player.id))!;
      /** A far seat's is turned half around the middle of its plate. */
      const put = (px: number, py: number): Point => (corner.bottom ? at(px, py) : at(2 * n.x + n.w - px, 2 * n.y + n.h - py));
      corners(showing(image)).forEach((c, i) => near(c, [put(x, y), put(x + w, y), put(x + w, y + h), put(x, y + h)][i]!, 1));
    }
  });

  it('of a far seat reads left to right from the far side, that of a near one from mine', () => {
    const reads = (yaw: number) => {
      const { world, labels, showing, corners } = mount(around(yaw, -1));
      world.setFurniture(furniture());
      world.frame(0);
      return seats.filter(({ player, corner }) => {
        const [tl, tr, br] = corners(showing(labels.get(player.name)!)) as [Point, Point, Point, Point];
        const upright = tl.x < tr.x && tr.y < br.y;
        if (corner.bottom === (yaw === 0)) expect(upright).toBe(true);
        return upright;
      }).map(s => s.player.id);
    };
    expect(reads(0)).toEqual(seats.filter(s => s.corner.bottom).map(s => s.player.id));
    expect(reads(Math.PI)).toEqual(seats.filter(s => !s.corner.bottom).map(s => s.player.id));
  });

  it('turns a chip of a far seat with its text, about the plate', () => {
    const { world, labels, showing, corners, drawn } = mount();
    const about = { x: 1300, y: 700 }, rect = { x: 1310, y: 690, w: 30, h: 20 };
    const label = { text: '12', style: { fontSize: 20 }, ax: 0.5, ay: 0.5 };
    world.setFurniture(model({
      placardShapes: [{ rect, fill: { color: 7, alpha: 1 }, turned: { about } }],
      placardLabels: [{ ...label, key: 'chip', anchor: { x: 1325, y: 700 }, turned: { about } }],
      labels: [{ ...label, key: 'pile', text: 'GY', anchor: { x: 1500, y: 700 }, turned: {} }],
    }));
    world.frame(0);
    const middle = (m: Mesh3D): Point => {
      const [a, , c] = corners(m) as [Point, Point, Point, Point];
      return { x: (a.x + c.x) / 2, y: (a.y + c.y) / 2 };
    };
    const chip = drawn().find(m => (m.material as FlatMaterial).baseColor === 7)!;
    near(corners(chip)[0]!, world.toScreen({ x: 1260, y: 690 }));
    near(middle(showing(labels.get('12')!)), middle(chip), 0.1);
    near(middle(showing(labels.get('GY')!)), world.toScreen({ x: 1500, y: 700 }), 0.1);   // with no plate, in place
  });

  it('is rastered at twice the size it has on the screen, near or far', () => {
    const { world, labels, look } = mount(around(0, -0.8));
    const label = { style: { fontSize: 20 }, ax: 0.5, ay: 0.5 };
    const anchors = { near: { x: 1300, y: 1500 }, far: { x: 1300, y: 100 } };
    world.setFurniture(model({ labels: Object.entries(anchors).map(([key, anchor]) => ({ ...label, key, text: key, anchor })) }));
    for (const pose of [around(0, -0.8), undefined, around(Math.PI, -0.8), around(0, -0.8, 1200)]) {
      look(pose);
      rest(world);
      for (const [key, anchor] of Object.entries(anchors)) {
        expect(labels.get(key)!.height).toBe(Math.ceil(20 * 2 * world.scaleAt(anchor)));
      }
    }
  });

  it('is never rastered finer than the cap, however near the eye is', () => {
    const { world, labels, look } = mount();
    const anchor = { x: 1300, y: 700 };
    const long = 'x'.repeat(100);
    world.setFurniture(model({
      labels: ['life', long].map(text => ({ key: text, text, style: { fontSize: 20 }, ax: 0.5, ay: 0.5, anchor })),
    }));
    world.frame(0);
    const base = 2 * world.scaleAt(anchor);
    look({ eye: { x: anchor.x, y: 30, z: anchor.y + 5 }, yaw: 0, pitch: -1.4, fovY: 1, viewOffset: { x: 0, y: 0 } });
    rest(world);
    expect(world.scaleAt(anchor)).toBeGreaterThan(10 * base);
    expect(labels.get('life')!.height).toBe(Math.ceil(20 * RASTER_MAX_RATIO * base));
    expect(labels.get(long)!.width).toBeGreaterThan(2000);
    expect(labels.get(long)!.width).toBeLessThanOrEqual(2048);
  });

  it('is not rastered again while it is off the screen', () => {
    const { world, labels, look } = mount(around(0, -0.8));
    const put = (text: string): void => world.setFurniture(model({
      labels: [{ key: 'count', text, style: { fontSize: 20 }, ax: 0.5, ay: 0.5, anchor: { x: 60, y: 1500 } }],
    }));
    put('GY 1');
    rest(world);
    const first = labels.get('GY 1')!;
    const beside: CameraPose = { ...around(0, -0.8), eye: { x: 2300, y: 500, z: 1900 } };
    look(beside);
    const p = world.toScreen({ x: 60, y: 1500 });
    expect(world.scaleAt({ x: 60, y: 1500 })).toBeGreaterThan(0);
    expect(p.x).toBeLessThan(-100);
    rest(world);
    put('GY 2');
    rest(world);
    expect(labels.get('GY 1')).toBe(first);
    expect(labels.has('GY 2')).toBe(false);
    look(around(0, -0.8));
    expect(labels.has('GY 2')).toBe(true);
  });

  it('is ordered as at a preset: under the cards, but the placards over them', () => {
    const { world, drawn, look } = mount();
    world.setFurniture(furniture());
    world.putCard('a', card({ chrome: { ...bare, pt: '2/2' } }));
    world.frame(0);
    const orders = () => drawn().map(m => [m.renderOrder, (m.material as FlatMaterial).baseColor]);
    const before = orders();
    look(TURNED);
    expect(orders()).toEqual(before);
  });

  it('is not drawn behind the eye, and is again in front of it', () => {
    const { world, labels, look, showing } = mount(INSIDE);
    world.setFurniture(model({
      labels: [{ key: 'count', text: 'GY 12', style: { fontSize: 20 }, ax: 0, ay: 0, anchor: { x: 1258, y: 1400 } }],
    }));
    world.frame(0);
    expect(labels.size).toBe(0);
    look(TURNED);
    const tile = showing(labels.get('GY 12')!);
    expect(tile.visible).toBe(true);
    look(INSIDE);
    expect(tile.visible).toBe(false);
  });
});

describe('a badge at a pose', () => {
  const PT = { x: 1, y: 1 };
  const views: [string, CameraPose][] = [
    ['ahead', around(0, -0.8)], ['turned an eighth', around(Math.PI / 4, -0.8)], ['from the side, steep', around(Math.PI / 2, -1.2)],
    ['from the side, shallow', around(Math.PI / 2, -0.4)], ['from behind', around(Math.PI, -0.8)],
  ];

  it.each(views)('is upright at my bottom right of the card, however either is turned: %s', (_, pose) => {
    for (const rotation of [0, TAP_ANGLE]) for (const facing of [0, Math.PI]) {
      const { world, drawn, corners, lowest } = mount(pose);
      const p = card({ x: 1500, y: 500, rotation, facing, chrome: { ...bare, pt: '2/2' } });
      world.putCard('a', p);
      const badge = drawn()[1]!;
      const [tl, tr, br, bl] = corners(badge) as [Point, Point, Point, Point];
      near(br, onFelt(pose, chromeAnchor(p, FACE, PT, pose.yaw)));
      const middle = onFelt(pose, p);
      expect(br.x).toBeGreaterThan(middle.x);
      expect(br.y).toBeGreaterThan(middle.y);
      const scale = 0.5 * middle.scale;
      near(tl, { x: br.x - 40 * scale, y: br.y - 20 * scale });
      near(tr, { x: br.x, y: tl.y });
      near(bl, { x: tl.x, y: br.y });
      expect(lowest(badge)).toBeGreaterThanOrEqual(CLEAR - 1e-3);
    }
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
    const t = mountScene(cardFace(), { world: mount().world });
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

describe('the pointer at a pose', () => {
  const SPOTS = { left: { seat: 'p1', u: 0.4, v: 0.4 }, right: { seat: 'p1', u: 0.52, v: 0.4 } };
  const creature = (id: string) => mkPerm('p1', { ...mkCreature(id), id });
  const setup = (pose?: CameraPose, candidates?: string[]) => {
    const state = mkState(['p1', 'p2', 'p3', 'p4'].map(id => mkPlayer(id, id, {
      human: id === 'p1', battlefield: id === 'p1' ? [creature('left'), creature('right')] : [],
    })), 'p1');
    const t = mountScene(cardFace(), { world: mount().world });
    t.scene.setSpots(SPOTS, 0);
    t.scene.present(state);
    t.scene.showTable();
    if (candidates !== undefined) t.scene.setPrompt({
      selected: [], inflight: false, cantPay: [],
      pending: { kind: 'chooseTargets', promptId: 1, message: '', min: 1, max: 1, candidates },
    } as unknown as PromptStoreState);
    t.settle();
    if (pose !== undefined) t.scene.scene().setPose!(pose);
    t.inner.director.tick(16);
    const inner = t.scene as unknown as {
      pointer?: Point; pointerOverKey?: string; lostCardAt?: Point;
      dropTargetAt(p: Point, sourceId: string): string | undefined;
      trackCard(key: string | undefined): void;
    };
    const actor = (id: string) => [...t.inner.actors.values()].find(a => a.objectId === id)!;
    const see = (p: Point): Point => t.scene.scene().toScreen!(p)!;
    return { ...t, hidden: inner, state, actor, see, seat: (id: string) => seatLayouts(state).find(s => s.player.id === id)! };
  };
  const holds = (b: { left: number; top: number; width: number; height: number }, p: Point): boolean =>
    p.x > b.left && p.x < b.left + b.width && p.y > b.top && p.y < b.top + b.height;
  /** Low and level over `left`, which so lies across the near plane, with `right` beside it. */
  const across = (t: ReturnType<typeof setup>): CameraPose => {
    const { x, y } = t.actor('left').pos;
    return { eye: { x: x - 14, y: 60, z: y + 38 }, yaw: -0.35, pitch: 0, fovY: 1.4, viewOffset: { x: 0, y: 0 } };
  };

  it('drops on the card drawn there, not on a neighbor whose box reaches over it', () => {
    const t = setup(around(Math.PI / 4, -0.8));
    const { x, y } = t.actor('right').pos;
    const reached = [-40, -20, 0, 20, 40].flatMap(dx => [-40, -20, 0, 20, 40].map(dy => t.see({ x: x + dx, y: y + dy })))
      .filter(p => holds(t.boundsOf(t.actor('left')), p));
    expect(reached.length).toBeGreaterThan(0);
    for (const p of reached) expect(t.hidden.dropTargetAt(p, 'x')).toBe('right');
    expect(t.hidden.dropTargetAt(t.see({ x, y }), 'right')).toBe('p1');   // the drag's own card, then the quadrant
  });

  it('drops on a card seen beside one that reaches behind the eye', () => {
    const t = setup();
    t.scene.scene().setPose!(across(t));
    t.inner.director.tick(16);
    const p = t.see(t.actor('right').pos);
    expect(holds(t.boundsOf(t.actor('left')), p)).toBe(true);
    expect(t.hidden.dropTargetAt(p, 'x')).toBe('right');
  });

  it.each(['placard', 'nameplate'] as const)('answers for a %s where it lies', kind => {
    const t = setup(around(Math.PI / 2, -0.8), ['p1']);
    const { x, y, w, h } = t.seat('p1')[kind];
    for (const u of [0.03, 0.97]) expect(t.hidden.dropTargetAt(t.see({ x: x + w * u, y: y + h / 2 }), 'x')).toBe('p1');
  });

  it('keeps a card’s hover while it is the one there, not all over its box', () => {
    const t = setup(around(Math.PI / 4, -0.8));
    const { left, top } = t.boundsOf(t.actor('left'));
    const hover = (p: Point): string | undefined => {
      t.hidden.trackCard(t.actor('left').key);
      t.hidden.pointer = p;
      t.inner.director.tick(16);
      return t.hidden.pointerOverKey;
    };
    expect(hover(t.see(t.actor('left').pos))).toBe(t.actor('left').key);
    expect(hover({ x: left + 2, y: top + 2 })).toBeUndefined();
  });

  it('anchors a panel to what the window shows of a card', () => {
    const t = setup();
    t.scene.scene().setPose!(across(t));
    t.inner.director.tick(16);
    const { width } = t.boundsOf(t.actor('left'));
    expect(width).toBeGreaterThan(1920);
    const a = t.scene.anchorFor('left')!;
    expect(a.left).toBeGreaterThanOrEqual(0);
    expect(a.top).toBeGreaterThanOrEqual(0);
    expect(a.left + a.width).toBeLessThanOrEqual(1920);
    expect(a.top + a.height).toBeLessThanOrEqual(1080);
    t.scene.scene().setPose!(around(Math.PI, -0.8, -4000));   // looking away from the table
    t.inner.director.tick(16);
    expect(t.scene.anchorFor('left')).toBeUndefined();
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
