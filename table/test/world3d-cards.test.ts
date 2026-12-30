// The cards of the 3D world renderer without a GPU: where each piece lies, what it is
// painted with and in what order, and when its pictures are made and freed. What it looks
// like is checked in a browser (scripts/shoot.mjs).

import { View3D, type FlatMaterial, type Mesh3D } from '@pixi/3d';
import { Texture, TextureSource } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import type { Point, Size } from '../src/layout/types';
import { TAP_ANGLE } from '../src/layout/world';
import type { CardChrome, CardPose } from '../src/render/card-pose';
import { World2D } from '../src/render/world/World2D';
import { cardTransform3d, chromeAnchor, rasterStep } from '../src/render/world3d/cards';
import { ORDER } from '../src/render/world3d/surfaces';
import { World3D } from '../src/render/world3d/World3D';
import { standInCanvas } from './scene-harness';

standInCanvas();

const VP: Size = { w: 1600, h: 900 };
const FACE: Size = { w: 200, h: 184 };
const image = (w = FACE.w, h = FACE.h): Texture => new Texture({ source: new TextureSource({ width: w, height: h }) });
const bare: CardChrome = { counters: [], tapped: false, faceDown: false };

const pose = (over: Partial<CardPose> = {}): CardPose => ({
  x: 600, y: 700, rotation: 0, facing: 0, scale: 0.5, restScale: 0.5, lift: 0, stretch: { x: 1, y: 1 },
  texture: image(), tint: 0xffffff, alpha: 1, fade: 1, flash: 0, chrome: bare, ...over,
});

function mount() {
  const view3d = new View3D({ width: VP.w, height: VP.h });
  const baked: { texture: Texture; resolution: number }[] = [];
  const ratio = { now: 1 };
  const world = new World3D({
    bakeFelt: () => image(),
    labelTexture: () => image(8, 8),
    // A 40×20 plate in the card's bottom right corner.
    bake: (_, resolution) => {
      const texture = image(8, 8);
      baked.push({ texture, resolution });
      return { texture, rect: { x: FACE.w / 2 - 40, y: FACE.h / 2 - 20, w: 40, h: 20 } };
    },
    resolution: () => ratio.now,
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

describe('chromeAnchor', () => {
  it.each([0, TAP_ANGLE])('is the card’s own bottom right, so half a turn puts it across the middle (turned %s)', rotation => {
    const near = chromeAnchor(pose({ rotation }), FACE);
    const far = chromeAnchor(pose({ rotation, facing: Math.PI }), FACE);
    expect(far.x).toBeCloseTo(2 * 600 - near.x, 9);
    expect(far.y).toBeCloseTo(2 * 700 - near.y, 9);
    expect(near.y).toBeGreaterThan(700);
  });

  it('is the bottom right of an upright card', () => {
    expect(chromeAnchor(pose({ lift: 10 }), FACE)).toEqual({ x: 650, y: 736 });
  });
});

describe('a card', () => {
  const poses: [string, Partial<CardPose>][] = [
    ['upright', {}], ['tapped', { rotation: TAP_ANGLE }], ['lifted and squashed', { lift: 40, stretch: { x: 1.1, y: 0.8 } }],
  ];

  it.each(poses)('is drawn on the 2D pixels, and picked there: %s', (_, over) => {
    const { world, drawn, corner } = mount();
    const flat = new World2D(() => Texture.WHITE);
    flat.setCamera({ preset: camera(TABLE_VIEW, VP) }, VP);
    world.frame(0);
    for (const facing of [0, Math.PI]) {
      const p = pose({ ...over, facing });
      world.putCard('a', p);
      flat.putCard('a', p);
      const quad = flat.cardQuad('a')!;
      expect(world.cardQuad('a')).toEqual(quad);
      const { mesh } = drawn()[0]!;
      // Its own top left, top right, bottom right, bottom left; half a turn swaps them.
      const own = [corner(mesh, -1, 1), corner(mesh, 1, 1), corner(mesh, 1, -1), corner(mesh, -1, -1)];
      own.forEach((c, i) => near(c, quad[(i + (facing === 0 ? 0 : 2)) % 4]!));
      const inside = world.toScreen({ x: p.x, y: p.y - p.lift });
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
      chrome: { ...bare, pt: '2/2', counters: ['+1/+1'], tapped: true },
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

  /** The picture of a 40×20 plate in the card's own bottom right corner, put on a card. */
  const badgeOf = (over: Partial<CardPose>) => {
    const t = mount();
    t.world.frame(0);
    const p = pose({ ...over, chrome: { ...bare, pt: '2/2' } });
    t.world.putCard('a', p);
    const { mesh } = t.drawn()[1]!;
    const middle = t.world.toScreen({ x: p.x, y: p.y });
    return {
      ...t, p, mesh, scale: p.scale * t.world.scaleAt({ x: p.x, y: p.y }), middle,
      tl: t.corner(mesh, -1, 1), tr: t.corner(mesh, 1, 1), br: t.corner(mesh, 1, -1), bl: t.corner(mesh, -1, -1),
    };
  };

  it.each([0, Math.PI])('has its badge in its own bottom right corner, upright (facing %s)', facing => {
    const { world, p, scale, tl, tr, br, bl } = badgeOf({ facing });
    // The badge's outer corner: on a turned card, the one I see at its top left.
    near(facing === 0 ? br : tl, world.toScreen(chromeAnchor(p, FACE)));
    // Square to the screen, at the size the 2D badge has: 40×20 at the card's scale.
    near(tr, { x: tl.x + 40 * scale, y: tl.y }, 0.01);
    near(bl, { x: tl.x, y: tl.y + 20 * scale }, 0.01);
  });

  it.each([0, Math.PI])('tapped, has its badge where the 2D table does, in the card’s own frame (facing %s)', facing => {
    const { mesh, corner, middle, scale } = badgeOf({ rotation: TAP_ANGLE, facing });
    // 2D turns the plate's place (80, 82 from the middle) about the card's middle.
    const x = 80 * scale, y = 82 * scale;
    const cos = Math.cos(TAP_ANGLE + facing), sin = Math.sin(TAP_ANGLE + facing);
    near(corner(mesh, 0, 0), { x: middle.x + x * cos - y * sin, y: middle.y + x * sin + y * cos }, 0.01);
    // It leans with the tap, and never stands on its head.
    const l = corner(mesh, -1, 0), r = corner(mesh, 1, 0);
    expect(Math.atan2(r.y - l.y, r.x - l.x)).toBeCloseTo(TAP_ANGLE, 5);
  });
});

describe('an attachment’s badges', () => {
  it.each([0, Math.PI])('stay on its own corner, under its host (facing %s)', facing => {
    const { world, drawn, corner } = mount();
    world.frame(0);
    world.setCardOrder(['aura', 'host']);
    // Tucked under the host, its top edge past the host's as seen in their facing.
    const aura = pose({ y: 700 - 24 * Math.cos(facing), facing, tint: 0xaa, chrome: { ...bare, counters: ['1 lore'] } });
    world.putCard('host', pose({ facing, tint: 0xbb }));
    world.putCard('aura', aura);
    expect(drawn().map(d => d.material.baseColor)).toEqual([0xaa, 0xffffff, 0xbb]);
    // The stand-in picture lies in the bottom right; pinned by the top right, it keeps
    // that distance from it, in the card's own frame.
    const top = world.toScreen({ x: aura.x + 50 * Math.cos(facing), y: aura.y - 46 * Math.cos(facing) });
    const scale = 0.5 * world.scaleAt({ x: aura.x, y: aura.y });
    near(corner(drawn()[1]!.mesh, 0, 0),
      { x: top.x - 20 * scale * Math.cos(facing), y: top.y + (FACE.h - 10) * scale * Math.cos(facing) }, 0.01);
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
    const chrome = { ...bare, pt: '1/1', counters: ['1'], tapped: true };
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
    expect(baked[1]!.resolution).toBeCloseTo(0.5 * world.scaleAt({ x: 600, y: 700 }), 3);
    expect(baked[0]!.texture.destroyed).toBe(true);
  });

  it('is made again for a new pixel ratio', () => {
    const { world, baked, ratio } = mount();
    world.putCard('a', pose({ chrome }));
    for (let i = 0; i < 4; i++) world.frame(16);
    expect(baked).toHaveLength(2);   // in passing, then at rest
    ratio.now = 2;
    world.frame(16);
    expect(baked).toHaveLength(3);
    expect(baked[2]!.resolution / baked[1]!.resolution).toBeCloseTo(2, 2);
  });

  it('is drawn pixel for pixel on whole pixels at rest', () => {
    const { world, drawn, corner } = mount();
    world.putCard('a', pose({ x: 613, chrome }));
    for (let i = 0; i < 3; i++) world.frame(16);
    const tl = corner(drawn()[1]!.mesh, -1, 1);
    near(tl, { x: Math.round(tl.x), y: Math.round(tl.y) }, 0.01);
  });

  it('of a resting card stays put and sharp while another card moves', () => {
    const { world, baked, drawn, corner } = mount();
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
    const tl = corner(drawn()[2]!.mesh, -1, 1);
    near(tl, { x: Math.round(tl.x), y: Math.round(tl.y) }, 0.01);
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

  it('is made at twice the size for a tapped card, whose badge is drawn at a slant', () => {
    const sizes = [0, TAP_ANGLE].map(rotation => {
      const { world, baked } = mount();
      world.putCard('a', pose({ rotation, chrome }));
      for (let i = 0; i < 3; i++) world.frame(16);
      return baked.at(-1)!.resolution;
    });
    expect(sizes[1]! / sizes[0]!).toBeCloseTo(2, 2);
  });

  it('of a tapped card rests with its middle in the middle of a pixel, so all read alike', () => {
    const { world, drawn, corner } = mount();
    world.putCard('a', pose({ x: 613, rotation: TAP_ANGLE, chrome }));
    for (let i = 0; i < 3; i++) world.frame(16);
    const c = corner(drawn()[1]!.mesh, 0, 0);
    near(c, { x: Math.floor(c.x) + 0.5, y: Math.floor(c.y) + 0.5 }, 0.01);
  });

  it('on the move is never coarser than the screen, nor much finer', () => {
    for (const s of [0.13, 0.2, 0.5, 0.77, 1, 2.3]) {
      expect(rasterStep(s) / s).toBeGreaterThan(0.9999);
      expect(rasterStep(s) / s).toBeLessThan(1.2);
    }
  });
});

describe('at a seat view', () => {
  it('a far card’s badge still ends on its own corner', () => {
    const { world, drawn, corner } = mount();
    world.setCamera({ preset: camera(seatView(2), VP) }, VP);
    world.frame(0);
    const p = pose({ x: 1800, y: 300, facing: Math.PI, chrome: { ...bare, pt: '2/2' } });
    world.putCard('a', p);
    near(corner(drawn()[1]!.mesh, -1, 1), world.toScreen(chromeAnchor(p, FACE)));
  });
});
