// The cards of the 3D world renderer without a GPU: where each piece lies, what it is
// painted with and in what order, and when its pictures are made and freed. What it looks
// like is checked in a browser (scripts/shoot.mjs).

import { Container3D, Quaternion, Vector3, View3D, type FlatMaterial, type Mesh3D } from '@pixi/3d';
import { Texture, TextureSource } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import { poseOf } from '../src/camera/pose';
import { corners, LYING } from '../src/camera/stance';
import type { Point, Size } from '../src/layout/types';
import { TAP_ANGLE } from '../src/layout/world';
import type { CardChrome, CardPose } from '../src/render/card-pose';
import { cardTransform3d, placed, rasterStep } from '../src/render/world3d/cards';
import { ORDER } from '../src/render/world3d/surfaces';
import { World3D } from '../src/render/world3d/World3D';
import { FROZEN, lyingCorners, seenFrom } from './frozen-view';
import { standInCanvas } from './scene-harness';

standInCanvas();

const VP: Size = { w: 1600, h: 900 };
const FACE: Size = { w: 200, h: 184 };
const image = (w = FACE.w, h = FACE.h): Texture => new Texture({ source: new TextureSource({ width: w, height: h }) });
const bare: CardChrome = { counters: false, tapped: false, faceDown: false };

const pose = (over: Partial<CardPose> = {}): CardPose => ({
  x: 600, y: 700, rotation: 0, facing: 0, scale: 0.5, restScale: 0.5, lift: 0, stretch: { x: 1, y: 1 }, ...LYING, layer: 0,
  texture: image(), tint: 0xffffff, alpha: 1, fade: 1, flash: 0, chrome: bare, ...over,
});

function mount() {
  const view3d = new View3D({ width: VP.w, height: VP.h });
  const baked: { texture: Texture; resolution: number }[] = [];
  const ratio = { now: 1 };
  const world = new World3D({
    bakeFelt: () => image(),
    roomImages: () => ({ floor: image(), wall: image() }),
    labelTexture: () => image(8, 8),
    // A 40×20 plate in the card's bottom right corner.
    bake: (_, resolution) => {
      const texture = image(8, 8);
      baked.push({ texture, resolution });
      return { texture, rect: { x: FACE.w / 2 - 40, y: FACE.h / 2 - 20, w: 40, h: 20 } };
    },
    resolution: () => ratio.now, now: () => 0, lookHeld: () => false,
  }, () => view3d);
  world.setCamera({ preset: camera(TABLE_VIEW, VP) }, VP);
  /** What is drawn, bottom to top. */
  const drawn = () => (view3d.root.children as unknown as Mesh3D[])
    .filter(c => 'renderOrder' in c && c.visible)
    .sort((a, b) => a.renderOrder - b.renderOrder)
    .map(mesh => ({ mesh, order: mesh.renderOrder, material: mesh.material as FlatMaterial }));
  /** Where the 3D camera puts a corner of a tile (−1 or 1 on each axis, y up). */
  const corner = (mesh: Mesh3D, sx: number, sy: number): Point => {
    const p = mesh.toGlobal({ x: sx / 2, y: sy / 2, z: 0 });
    return view3d.worldToScreen(p)!;
  };
  return { world, view3d, baked, ratio, drawn, corner };
}

const near = (a: Point, b: Point, within = 0.5): void => {
  expect(Math.hypot(a.x - b.x, a.y - b.y), `${JSON.stringify(a)} is at ${JSON.stringify(b)}`).toBeLessThan(within);
};

/** A tile's corners in space, from the card's top left clockwise. By hand, since the
 *  library's matrices are of 32-bit floats, which are off by more than is asked here. */
const inSpace = ({ position: p, scale, quaternion: { x, y, z, w } }: Mesh3D) =>
  [[-1, 1], [1, 1], [1, -1], [-1, -1]].map(([sx, sy]) => {
    const c = new Vector3(sx! / 2 * scale.x, sy! / 2 * scale.y, 0).applyQuaternion(new Quaternion(x, y, z, w));
    return { x: p.x + c.x, y: p.y + c.y, z: p.z + c.z };
  });
type Spot = ReturnType<typeof inSpace>[number];
const apart = (a: Spot, b: Spot): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

describe('cardTransform3d', () => {
  it('turns the card by its rotation and its facing', () => {
    expect(cardTransform3d(pose({ rotation: TAP_ANGLE, facing: Math.PI })).yaw).toBe(TAP_ANGLE + Math.PI);
    expect(cardTransform3d(pose({ rotation: TAP_ANGLE })).yaw).toBe(TAP_ANGLE);
  });

  it('keeps the card on the felt, a lift sliding it away from me, sized by its texture', () => {
    expect(cardTransform3d(pose({ lift: 90, stretch: { x: 1.1, y: 0.9 } })))
      .toEqual({ x: 600, y: 0, z: 610, yaw: 0, sx: 200 * 0.5 * 1.1, sz: 184 * 0.5 * 0.9 });
  });
});

describe('a card', () => {
  const poses: [string, Partial<CardPose>][] = [
    ['upright', {}], ['tapped', { rotation: TAP_ANGLE }], ['lifted and squashed', { lift: 40, stretch: { x: 1.1, y: 0.8 } }],
  ];

  it.each(poses)('is drawn where the view shows its corners, and picked there: %s', (_, over) => {
    const { world, drawn, corner } = mount();
    const table = seenFrom(FROZEN['1600x900'][0]);
    world.frame(0);
    for (const facing of [0, Math.PI]) {
      const p = pose({ ...over, facing });
      world.putCard('a', p);
      // Its box keeps the order of a card that faces me; the card's own corners do not.
      const quad = world.cardQuad('a')!;
      expect(quad).toHaveLength(4);
      lyingCorners({ ...p, facing: 0 }).forEach((c, i) => near(quad[i]!, table.toScreen(c), 1e-6));
      const { mesh } = drawn()[0]!;
      const own = [corner(mesh, -1, 1), corner(mesh, 1, 1), corner(mesh, 1, -1), corner(mesh, -1, -1)];
      const want = lyingCorners(p);
      own.forEach((c, i) => near(c, table.toScreen(want[i]!)));
      const inside = table.toScreen({ x: p.x, y: p.y - p.lift });
      expect(world.pick(inside)).toEqual({ kind: 'card', key: 'a' });
    }
  });

  it('is found where it is drawn after the camera cuts to another view', () => {
    const { world } = mount();
    const p = pose({ texture: image() });
    const cut = camera(seatView(0), VP);
    // As the scene orders a tick: the camera, the frame, then the cards. The cut comes in
    // the frame that would have made the resting card's badges sharp.
    world.putCard('a', p);
    world.frame(16);
    world.setCamera({ preset: cut }, VP);
    world.frame(16);
    world.putCard('a', { ...p });
    const fresh = mount().world;
    fresh.setCamera({ preset: cut }, VP);
    fresh.putCard('a', p);
    expect(world.cardQuad('a')).toEqual(fresh.cardQuad('a'));
    expect(world.pick(world.toScreen(p))).toEqual({ kind: 'card', key: 'a' });
  });

  it('is tinted, and dimmed with its fade', () => {
    const { world, drawn } = mount();
    const texture = image();
    world.putCard('a', pose({ texture, tint: 0x8b8b8b, alpha: 0.5, fade: 0.5 }));
    const { material } = drawn()[0]!;
    expect([material.baseColor, material.alpha, material.textures.baseColor]).toEqual([0x8b8b8b, 0.25, texture]);
    const other = image();
    world.putCard('a', pose({ texture: other }));
    expect(material.textures.baseColor).toBe(other);
    expect([...world.texturesInUse()]).toEqual([other.source]);
  });

  it('has its glow and halo under the face, the flash and the badges over it', () => {
    const { world, drawn } = mount();
    const full = pose({
      alpha: 0.5, fade: 0.5, flash: 1, glow: { color: 0x111111, amount: 0.5 },
      highlight: { color: 0x222222, width: 1, pulse: 1, fill: 0.2 },
      chrome: { ...bare, pt: '2/2', counters: true, tapped: true },
    });
    world.putCard('a', full);
    expect(drawn().map(d => [d.material.baseColor, d.material.alpha])).toEqual([
      [0x111111, 0.25], [0x222222, 0.5],                       // the fade is the face's alone
      [0xffffff, 0.25], [0xffffff, 0.35],
      [0xffffff, 0.25], [0xffffff, 0.25], [0xffffff, 0.25],    // P/T, counters, tap
    ]);
    world.putCard('a', pose());
    expect(drawn()).toHaveLength(1);
  });
});

describe('the badges of a card', () => {
  const places: [string, Partial<CardPose>][] = [
    ['mine', {}], ['tapped', { rotation: TAP_ANGLE }], ['a far seat’s', { facing: Math.PI }],
    ['a far seat’s, tapped', { rotation: TAP_ANGLE, facing: Math.PI }],
    ['landing', { stretch: { x: 1.1, y: 0.8 } }],
    ['in the air', { layer: 3, height: 75, yaw: 0.4, pitch: -Math.PI / 12, rotation: 0.1 }],
  ];

  it.each(places)('lie on it, the P/T at its own bottom right corner: %s', (_, over) => {
    const { world, drawn } = mount();
    const p = pose({ ...over, chrome: { ...bare, pt: '2/2', tapped: true } });
    world.putCard('a', p);
    const own = corners(placed(p));
    const badges = drawn().slice(1).map(d => inSpace(d.mesh));
    expect(badges).toHaveLength(2);
    // The stand-in picture ends in the card's bottom right corner: 40×20 at the card's scale.
    expect(apart(badges[0]![2]!, own[2])).toBeLessThan(1e-6);
    const along = (a: Spot, b: Spot, by: number): Spot => {
      const f = by / apart(a, b);
      return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, z: a.z + (b.z - a.z) * f };
    };
    expect(apart(badges[0]![3]!, along(own[2], own[3], 40 * p.scale))).toBeLessThan(1e-6);
    expect(apart(badges[0]![1]!, along(own[2], own[1], 20 * p.scale))).toBeLessThan(1e-6);
    // The tap mark is pinned by the card's middle, and turned like it.
    const [tl, tr] = badges[1]!;
    const dir = (a: Spot, b: Spot) => ({ x: (b.x - a.x) / apart(a, b), y: (b.y - a.y) / apart(a, b), z: (b.z - a.z) / apart(a, b) });
    expect(apart(dir(tl!, tr!), dir(own[0], own[1]))).toBeLessThan(1e-6);
    // The picture's own middle is 80 across and 82 down from the card's, however it is stretched.
    const middle = (q: readonly Spot[]): Spot =>
      ({ x: (q[0]!.x + q[2]!.x) / 2, y: (q[0]!.y + q[2]!.y) / 2, z: (q[0]!.z + q[2]!.z) / 2 });
    const from = middle(own), across = dir(own[0], own[1]), down = dir(own[0], own[3]);
    const at = (k: 'x' | 'y' | 'z'): number => from[k] + p.scale * (80 * across[k] + 82 * down[k]);
    expect(apart(middle(badges[1]!), { x: at('x'), y: at('y'), z: at('z') })).toBeLessThan(1e-6);
  });
});

describe('an attachment’s badges', () => {
  it.each([0, Math.PI])('are at its own corner, under its host (facing %s)', facing => {
    const { world, drawn } = mount();
    world.setCardOrder(['aura', 'host']);
    // Tucked under the host, its top edge past the host's as seen in their facing.
    const aura = pose({ y: 700 - 24 * Math.cos(facing), facing, tint: 0xaa, chrome: { ...bare, pt: '1/1' } });
    world.putCard('host', pose({ facing, tint: 0xbb }));
    world.putCard('aura', aura);
    expect(drawn().map(d => d.material.baseColor)).toEqual([0xaa, 0xffffff, 0xbb]);
    expect(apart(inSpace(drawn()[1]!.mesh)[2]!, corners(placed(aura))[2])).toBeLessThan(1e-6);
  });
});

describe('the painter’s order', () => {
  it('is the scene’s, with every piece of a card over all of the card below', () => {
    const { world, drawn } = mount();
    const colors = { a: 0x0000aa, b: 0x0000bb, c: 0x0000cc };
    const put = (k: keyof typeof colors): void =>
      world.putCard(k, pose({ tint: colors[k], chrome: { ...bare, pt: '1/1' } }));
    const faces = (): number[] => drawn().map(d => d.material.baseColor as number);
    world.setCardOrder(['a', 'b', 'c']);
    put('c'); put('a'); put('b');
    const W = 0xffffff;
    expect(faces()).toEqual([0xaa, W, 0xbb, W, 0xcc, W]);
    world.setCardOrder(['c', 'a', 'b']);
    expect(faces()).toEqual([0xcc, W, 0xaa, W, 0xbb, W]);
    world.removeCard('c');
    put('c');   // not in the order any more: on top
    expect(faces()).toEqual([0xaa, W, 0xbb, W, 0xcc, W]);
    expect(new Set(drawn().map(d => d.order)).size).toBe(6);
  });

  it('keeps 500 full cards between the furniture and the placards', () => {
    const { world, drawn } = mount();
    const keys = Array.from({ length: 500 }, (_, i) => `k${i}`);
    world.setCardOrder(keys);
    const chrome = { ...bare, pt: '1/1', counters: true, tapped: true };
    for (const k of [keys[0]!, keys[499]!]) world.putCard(k, pose({ chrome }));
    const orders = drawn().map(d => d.order);
    expect(Math.min(...orders)).toBeGreaterThanOrEqual(ORDER.cards);
    expect(Math.max(...orders)).toBeLessThan(ORDER.placards);
  });
});

describe('a badge’s picture', () => {
  const chrome = { ...bare, pt: '1/1' };

  it('is shared by cards that show the same, and freed with the last of them', () => {
    const { world, baked } = mount();
    world.putCard('a', pose({ chrome }));
    world.putCard('b', pose({ chrome: { ...chrome } }));
    expect(baked).toHaveLength(1);
    world.removeCard('a');
    expect(baked[0]!.texture.destroyed).toBe(false);
    world.putCard('b', pose({ chrome: { ...chrome, pt: '2/2' } }));
    expect(baked.map(b => b.texture.destroyed)).toEqual([true, false]);
    world.destroy();
    expect(baked[1]!.texture.destroyed).toBe(true);
  });

  it('is made again once the camera rests, not while it moves', () => {
    const { world, baked } = mount();
    const p = pose({ chrome });
    /** One tick of the scene, the camera at `scale` times the whole-table view. */
    const tick = (scale: number, put: boolean): void => {
      const preset = camera(TABLE_VIEW, VP);
      world.setCamera({ preset: { ...preset, scale: preset.scale * scale } }, VP);
      world.frame(16);
      if (put) world.putCard('a', p);
    };
    tick(1, true);
    for (const s of [1.5, 2, 3]) tick(s, true);
    expect(baked).toHaveLength(1);
    tick(3, false);
    tick(3, false);
    tick(3, false);
    expect(baked).toHaveLength(2);
    expect(baked[1]!.resolution).toBe(rasterStep(2 * 0.5 * world.scaleAt({ x: 600, y: 700 })));
    expect(baked[0]!.texture.destroyed).toBe(true);
  });

  it('is made again for a new pixel ratio', () => {
    const { world, baked, ratio } = mount();
    world.putCard('a', pose({ chrome }));
    for (let i = 0; i < 4; i++) world.frame(16);
    expect(baked).toHaveLength(1);
    ratio.now = 2;
    world.frame(16);
    expect(baked).toHaveLength(2);
    expect(baked[1]!.resolution / baked[0]!.resolution).toBeCloseTo(2, 9);
  });

  it('is twice as fine as it is shown, like a label, in steps that cards at nearly one scale share', () => {
    const { world, baked } = mount();
    const ys = [700, 705];
    ys.forEach((y, i) => world.putCard(`${i}`, pose({ y, chrome })));
    for (let i = 0; i < 3; i++) world.frame(16);
    const [a, b] = ys.map(y => world.scaleAt({ x: 600, y }));
    expect(a).not.toBe(b);
    expect(baked.map(m => m.resolution)).toEqual([rasterStep(2 * 0.5 * a!)]);
  });

  it('of a resting card stays put and sharp while another card moves', () => {
    const { world, baked, drawn } = mount();
    const put = (x: number): void => {
      // As the scene does: new pose objects for every card, whichever of them moved.
      world.putCard('a', pose({ x: 613, texture, glow: { color: 1, amount: 1 }, chrome }));
      world.putCard('b', pose({ x, texture, chrome: moving }));
      world.frame(16);
    };
    const texture = image(), moving = { ...bare, pt: '9/9' };
    const badge = () => {
      const { mesh, material } = drawn()[2]!;
      const { position: p, scale: s } = mesh;
      return { at: [p.x, p.y, p.z, s.x, s.y], picture: material.textures.baseColor };
    };
    for (let i = 0; i < 3; i++) put(900 + i);   // `a` comes to rest though `b` does not
    const before = badge(), made = baked.length;
    for (let i = 3; i < 9; i++) {
      put(900 + i);
      expect(badge()).toEqual(before);
    }
    expect(badge().picture).toBe(before.picture);
    expect(baked).toHaveLength(made);
  });

  it('follows its own card, and the camera', () => {
    const { world, drawn } = mount();
    const texture = image();
    const rested = pose({ texture, chrome, highlight: { color: 1, width: 1, pulse: 1, fill: 0 } });
    const rest = (): void => {
      world.putCard('a', { ...rested });
      for (let i = 0; i < 3; i++) world.frame(16);
    };
    const look = () => JSON.stringify(drawn().map(({ mesh: { position: p, rotation: r, scale: s }, material: m }) =>
      [p.x, p.y, p.z, r.x, r.y, r.z, s.x, s.y, m.baseColor, m.alpha, m.textures.baseColor?.uid]));
    const changes: Partial<CardPose>[] = [
      { x: 640 }, { y: 720 }, { rotation: 0.1 }, { facing: Math.PI }, { scale: 0.6 }, { lift: 5 },
      { stretch: { x: 1.1, y: 1 } }, { texture: image() }, { tint: 0x111111 }, { alpha: 0.5 }, { fade: 0.5 },
      { flash: 0.5 }, { glow: { color: 1, amount: 1 } }, { highlight: { color: 2, width: 1, pulse: 1, fill: 0 } },
      { highlight: undefined }, { chrome: { ...chrome, pt: '3/3' } },
    ];
    for (const change of changes) {
      rest();
      const before = look();
      world.putCard('a', { ...rested, ...change });
      expect(look(), Object.keys(change).join()).not.toBe(before);
    }
    rest();
    const before = look();
    const preset = camera(TABLE_VIEW, VP);
    world.setCamera({ preset: { ...preset, scale: preset.scale * 1.5 } }, VP);
    rest();
    expect(look()).not.toBe(before);
  });

  it('is not made on a canvas that has no height yet, but once it has one', () => {
    const { world, drawn, baked } = mount();
    const flat = { w: VP.w, h: 0 };
    world.setCamera({ preset: camera(TABLE_VIEW, flat) }, flat);
    world.putCard('a', pose({ chrome: { ...bare, pt: '2/2' } }));
    world.frame(0);
    expect(world.scaleAt({ x: 600, y: 700 })).toBeNaN();
    expect(baked).toEqual([]);
    expect(drawn()).toHaveLength(1);   // the bare card
    world.setCamera({ preset: camera(TABLE_VIEW, VP) }, VP);
    for (let i = 0; i < 3; i++) world.frame(16);
    expect(drawn()).toHaveLength(2);
    expect(baked.length).toBeGreaterThan(0);
    for (const { resolution } of baked) expect(resolution).toBeGreaterThan(0);
  });

  it('on the move is never coarser than the screen, nor much finer', () => {
    for (const s of [0.13, 0.2, 0.5, 0.77, 1, 2.3]) {
      expect(rasterStep(s) / s).toBeGreaterThan(0.9999);
      expect(rasterStep(s) / s).toBeLessThan(1.2);
    }
  });
});

describe('a card off the table', () => {
  const STANDING: Partial<CardPose> = { height: 75, yaw: 0.4, pitch: -Math.PI / 12, rotation: 0.1, lift: 10, layer: 2 };
  it.each([0, 0.1, Math.PI / 2].flatMap(rotation => [[rotation, 0], [rotation, Math.PI]]))(
    'lies exactly as it did when it was turned by Euler angles (turned %s, facing %s)', (rotation, facing) => {
      const { world, drawn } = mount();
      const p = pose({ rotation: rotation!, facing: facing! });
      world.putCard('a', p);
      const old = new Container3D({
        position: { x: 600, y: 0, z: 700 }, rotation: { x: -Math.PI / 2, y: 0, z: -(rotation! + facing!) },
        scale: { x: FACE.w * p.scale, y: FACE.h * p.scale, z: 1 },
      });
      const now = [...drawn()[0]!.mesh.getGlobalTransform().toArray()];
      [...old.getGlobalTransform().toArray()].forEach((v, i) =>
        expect(Math.abs(now[i]! - v), `element ${i}`).toBeLessThan(1e-12));
    });

  it('stands where `corners` says', () => {
    const { world, drawn } = mount();
    const p = pose({ ...STANDING, facing: 0.3, stretch: { x: 1.1, y: 0.9 } });
    world.putCard('a', p);
    const want = corners({
      x: 600, y: 690, height: 75, yaw: 0.4, pitch: -Math.PI / 12, rotation: 0.4, w: 200 * 0.5 * 1.1, h: 184 * 0.5 * 0.9,
    });
    expect(placed(p)).toEqual(expect.objectContaining({ x: 600, y: 690, height: 75 }));
    inSpace(drawn()[0]!.mesh).forEach((c, i) =>
      expect(Math.hypot(c.x - want[i]!.x, c.y - want[i]!.y, c.z - want[i]!.z)).toBeLessThan(1e-6));
  });

  it('is on the screen where it is drawn, and its box is cut at the eye', () => {
    const { world, drawn, corner } = mount();
    world.frame(0);
    world.putCard('a', pose(STANDING));
    const { mesh } = drawn()[0]!;
    [corner(mesh, -1, 1), corner(mesh, 1, 1), corner(mesh, 1, -1), corner(mesh, -1, -1)]
      .forEach((c, i) => near(c, world.cardQuad('a')![i]!, 0.01));
    const preset = camera(TABLE_VIEW, VP);
    const eye = { x: 600, y: 75, z: 700 };
    const shot = { ...poseOf(preset, VP), eye, viewOffset: { x: 0, y: 0 } };
    // The eye is at the middle of a card lying in the air, looking along it.
    world.setCamera({ preset, pose: { ...shot, yaw: 0, pitch: 0 } }, VP);
    world.putCard('a', pose({ height: 60, layer: 1 }));
    const [tl, tr, br, bl] = world.cardQuad('a')!;
    expect([tl.y, tl.x, br.x, br.y]).toEqual([tr.y, bl.x, tr.x, bl.y]);
    expect(tl.y).toBeGreaterThan(VP.h / 2);
    world.putCard('a', pose({ height: 60, layer: 1, y: 900 }));
    expect(world.cardQuad('a')).toBeUndefined();
  });

  it('is drawn in the band of its layer, over the placards, and moves with it', () => {
    const { world, drawn } = mount();
    const FACE_PLACE = 2;
    const bands = [1000, 200000, 300000, 400000];
    ([0, 1, 2, 3] as const).forEach(layer => {
      world.putCard('a', pose({ layer }));
      expect(drawn().map(d => d.order)).toEqual([bands[layer]! + FACE_PLACE]);
    });
    expect(ORDER.pile).toBeGreaterThan(ORDER.placards);
  });

  it('keeps every piece in its own plane', () => {
    const { world, drawn } = mount();
    world.putCard('a', pose({
      ...STANDING, flash: 1, glow: { color: 1, amount: 1 }, highlight: { color: 2, width: 1, pulse: 1, fill: 0 },
      chrome: { ...bare, pt: '2/2' },
    }));
    const [tl, tr, , bl] = inSpace(drawn()[2]!.mesh);
    const of = (a: typeof tl, b: typeof tl) => ({ x: a!.x - b!.x, y: a!.y - b!.y, z: a!.z - b!.z });
    const u = of(tr, tl), v = of(bl, tl);
    const n = { x: u.y * v.z - u.z * v.y, y: u.z * v.x - u.x * v.z, z: u.x * v.y - u.y * v.x };
    const size = Math.hypot(n.x, n.y, n.z);
    expect(drawn()).toHaveLength(5);
    for (const { mesh } of drawn()) {
      for (const c of inSpace(mesh)) {
        const d = of(c, tl);
        expect(Math.abs(d.x * n.x + d.y * n.y + d.z * n.z) / size).toBeLessThan(1e-6);
      }
    }
    // The stand-in picture of a badge ends in the card's bottom right corner.
    expect(apart(inSpace(drawn()[2]!.mesh)[2]!, inSpace(drawn()[4]!.mesh)[2]!)).toBeLessThan(1e-6);
  });

  it('has a back, if given one, that is seen only from behind and reads the right way round', () => {
    const { world, view3d, drawn } = mount();
    const back = image();
    world.putCard('a', pose({ ...STANDING, tint: 0x8b8b8b, alpha: 0.5, fade: 0.5, back }));
    expect(drawn()).toHaveLength(2);
    const face = drawn().find(d => d.material.textures.baseColor !== back)!;
    const behind = drawn().find(d => d.material.textures.baseColor === back)!;
    expect([behind.material.baseColor, behind.material.alpha]).toEqual([0x8b8b8b, 0.25]);
    expect(behind.material.doubleSided).toBe(false);
    // The same rectangle with left and right changed over: so it looks the other way.
    const f = inSpace(face.mesh), b = inSpace(behind.mesh);
    [1, 0, 3, 2].forEach((at, i) =>
      expect(Math.hypot(b[i]!.x - f[at]!.x, b[i]!.y - f[at]!.y, b[i]!.z - f[at]!.z)).toBeLessThan(1e-6));
    expect([...world.texturesInUse()]).toContain(back.source);
    world.putCard('a', pose(STANDING));
    expect(drawn()).toHaveLength(1);
    expect([...world.texturesInUse()]).not.toContain(back.source);
    expect(view3d.root.children.some(c => (c as Mesh3D).material !== undefined
      && ((c as Mesh3D).material as FlatMaterial).textures.baseColor === back)).toBe(false);
  });

  it('is drawn again for a new height alone, and not for an equal pose', () => {
    const { world, drawn } = mount();
    const p = pose(STANDING);
    world.putCard('a', p);
    const { mesh } = drawn()[0]!;
    mesh.position.x = -1;   // a mark that drawing wipes out
    world.putCard('a', { ...p });
    expect(mesh.position.x).toBe(-1);
    world.putCard('a', { ...p, height: 76 });
    expect([mesh.position.x, mesh.position.y]).toEqual([600, 76]);
  });
});
