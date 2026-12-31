// The room around the 3D table without a GPU: what it is made of, where that is, that the
// free camera cannot leave it, and that it goes away whole. What it looks like is checked
// in a browser (scripts/shoot.mjs).

import { describe, expect, it, vi } from 'vitest';
import { FlatMaterial, getAttributeData, Light, Mesh3D, View3D, type BaseMaterial3D, type Container3D, type Geometry3D } from '@pixi/3d';
import { Texture, TextureSource } from 'pixi.js';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import { poseOf } from '../src/camera/pose';
import { LYING } from '../src/camera/stance';
import type { Point, Size } from '../src/layout/types';
import { WORLD } from '../src/layout/world';
import type { CardPose } from '../src/render/card-pose';
import { FILL, LAMP, lightAt, Room, type RoomImages } from '../src/render/world3d/room';
import { EYE_BOUNDS, ROOM, SHADE_Y, TABLE_BODY } from '../src/render/world3d/room-bounds';
import { LOCAL_LIGHTS } from '../src/render/world3d/room-models';
import { World3D } from '../src/render/world3d/World3D';
import type { FurnitureModel } from '../src/scene/furniture';
import { FROZEN, lyingCorners, seenFrom } from './frozen-view';
import { standInCanvas } from './scene-harness';

standInCanvas();

const VP: Size = { w: 1600, h: 900 };
const image = (w = 200, h = 280): Texture => new Texture({ source: new TextureSource({ width: w, height: h }) });
const roomImages = (): RoomImages => ({ floor: image(), wall: image() });

const meshesUnder = (root: Container3D): Mesh3D[] => {
  const meshes: Mesh3D[] = [];
  root.traverse(node => { if (node instanceof Mesh3D) meshes.push(node); });
  return meshes;
};
const lightsUnder = (root: Container3D): Light[] => {
  const lights: Light[] = [];
  root.traverse(node => { if (node instanceof Light) lights.push(node); });
  return lights;
};
/** The box around a mesh in the room, in whole units. */
const boxOf = (mesh: Mesh3D) => {
  const box = mesh.getLocalBounds().applyMatrix4(mesh.getGlobalTransform());
  const round = ({ x, y, z }: { x: number; y: number; z: number }) => [x, y, z].map(n => Math.round(n) + 0);
  return { min: round(box.min), max: round(box.max) };
};
/** The way each triangle's visible side faces: where it runs counterclockwise from. */
const facings = ({ geometry }: Mesh3D): number[][] => {
  const { positions: p, indices } = geometry as unknown as { positions: Float32Array; indices: Uint32Array };
  const seen = new Map<string, number[]>();
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map(k => p.subarray(indices[i + k]! * 3, indices[i + k]! * 3 + 3)) as [Float32Array, Float32Array, Float32Array];
    const u = [0, 1, 2].map(k => b[k]! - a[k]!) as [number, number, number], v = [0, 1, 2].map(k => c[k]! - a[k]!) as [number, number, number];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const unit = n.map(m => Math.round(m / Math.hypot(...n)) + 0);
    seen.set(String(unit), unit);
  }
  return [...seen.values()];
};

function build() {
  const view = new View3D({ width: VP.w, height: VP.h });
  const images = roomImages();
  const room = new Room({ parent: view.root, images, now: () => 0 });
  const named = (label: string): Mesh3D[] => meshesUnder(room.root).filter(m => m.label === label);
  return { view, images, room, named, meshes: meshesUnder(room.root) };
}

describe('Room', () => {
  it('has a table whose top is just under the felt and reaches past all of it', () => {
    const [body, ...more] = build().named('table');
    expect(more).toEqual([]);
    const { min, max } = boxOf(body!);
    expect([min[1], max[1]]).toEqual([-62, -2]);
    expect(TABLE_BODY).toEqual({ top: -2, bottom: -62, rim: 14 });
    expect([min[0], min[2], max[0], max[2]]).toEqual([-14, -14, WORLD.w + 14, WORLD.h + 14]);
  });

  it('stands it on four legs, from the floor into the table, inside its edge', () => {
    const boxes = build().named('leg').map(boxOf);
    expect(boxes).toHaveLength(4);
    for (const { min, max } of boxes) {
      expect(min[1]).toBe(ROOM.floorY);
      expect(max[1]).toBe(TABLE_BODY.bottom);
      expect(min[0]).toBeGreaterThan(0);
      expect(min[2]).toBeGreaterThan(0);
      expect(max[0]).toBeLessThan(WORLD.w);
      expect(max[2]).toBeLessThan(WORLD.h);
    }
    const middles = boxes.map(({ min, max }) => [Math.sign(min[0]! + max[0]! - WORLD.w), Math.sign(min[2]! + max[2]! - WORLD.h)]);
    expect(new Set(middles.map(String)).size).toBe(4);
  });

  it('is closed: a floor, a ceiling and four walls at its bounds, each facing in', () => {
    const { named } = build();
    const { minX, maxX, minZ, maxZ, floorY, ceilingY } = ROOM;
    const [floor] = named('floor'), [ceiling] = named('ceiling');
    expect(boxOf(floor!)).toEqual({ min: [minX, floorY, minZ], max: [maxX, floorY, maxZ] });
    expect(facings(floor!)).toEqual([[0, 1, 0]]);
    expect(boxOf(ceiling!)).toEqual({ min: [minX, ceilingY, minZ], max: [maxX, ceilingY, maxZ] });
    expect(facings(ceiling!)).toEqual([[0, -1, 0]]);
    const walls = named('wall').map(m => ({ ...boxOf(m), facing: facings(m) }));
    expect(walls).toHaveLength(4);
    expect(walls).toEqual(expect.arrayContaining([
      { min: [minX, floorY, minZ], max: [maxX, ceilingY, minZ], facing: [[0, 0, 1]] },
      { min: [minX, floorY, maxZ], max: [maxX, ceilingY, maxZ], facing: [[0, 0, -1]] },
      { min: [minX, floorY, minZ], max: [minX, ceilingY, maxZ], facing: [[1, 0, 0]] },
      { min: [maxX, floorY, minZ], max: [maxX, ceilingY, maxZ], facing: [[-1, 0, 0]] },
    ]));
  });

  it('holds every place the eye can be, at a preset too', () => {
    const inside = ({ x, y, z }: { x: number; y: number; z: number }): boolean => x > ROOM.minX && x < ROOM.maxX
      && y > ROOM.floorY && y < ROOM.ceilingY && z > ROOM.minZ && z < ROOM.maxZ;
    expect(inside({ x: EYE_BOUNDS.minX, y: EYE_BOUNDS.minY, z: EYE_BOUNDS.minZ })).toBe(true);
    expect(inside({ x: EYE_BOUNDS.maxX, y: EYE_BOUNDS.maxY, z: EYE_BOUNDS.maxZ })).toBe(true);
    for (const v of [TABLE_VIEW, ...[0, 1, 2, 3].map(seatView)]) expect(inside(poseOf(camera(v, VP), VP).eye)).toBe(true);
  });

  it('has a table and legs seen from every side', () => {
    const { named } = build();
    for (const mesh of [...named('table'), ...named('leg')]) {
      expect(facings(mesh)).toHaveLength(6);
      expect(facings(mesh)).toEqual(expect.arrayContaining([[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1]]));
    }
  });

  it('is solid and not lit, so that it hides what is behind it and costs little', () => {
    const { meshes, room } = build();
    for (const { material } of meshes) {
      expect(material).toBeInstanceOf(FlatMaterial);
      expect(material.alphaMode).toBe('opaque');
      expect(material.vertexColors).toBe(true);
      expect([material.state.depthTest, material.state.depthMask]).toEqual([true, true]);
    }
    expect(lightsUnder(room.root)).toEqual([]);
  });

  it('is colored by the light where each corner is', () => {
    const { geometry } = build().named('floor')[0]!;
    const positions = getAttributeData(geometry, 'aPosition', 3), colors = getAttributeData(geometry, 'aColor', 4);
    const at = 40 * 73 + 11;   // any corner of its grid
    const [x, y, z] = positions.subarray(at * 3, at * 3 + 3);
    const want = lightAt({ x: x!, y: y!, z: z! }, { x: 0, y: 1, z: 0 });
    [...colors.subarray(at * 4, at * 4 + 4)].forEach((c, i) => expect(c).toBeCloseTo([...want, 1][i]!, 6));
  });

  it('has a ceiling lit warmly around the lamp\'s mount, and dark away from it', () => {
    const { geometry } = build().named('ceiling')[0]!;
    const positions = getAttributeData(geometry, 'aPosition', 3), colors = getAttributeData(geometry, 'aColor', 4);
    const corners = [...Array(positions.length / 3).keys()].map(i => ({
      far: Math.hypot(positions[3 * i]! - LAMP.x, positions[3 * i + 2]! - LAMP.z), red: colors[4 * i]!, blue: colors[4 * i + 2]!,
    })).sort((a, b) => a.far - b.far);
    const mount = corners[0]!;
    expect(mount.far).toBeLessThan(150);
    expect(mount.red).toBeGreaterThan(2 * mount.blue);
    corners.reduce((a, b) => { expect(b.red).toBeLessThanOrEqual(a.red + 1e-6); return b; });
    const away = corners.filter(c => c.far > 3000);
    expect(away.length).toBeGreaterThan(100);
    for (const { red } of away) expect(red).toBeLessThan(mount.red / 10);
  });

  it('frees each mesh, material, geometry and image it made once, and nothing else', () => {
    const { room, meshes, images, view } = build();
    const ours = new Set<Mesh3D | BaseMaterial3D | Geometry3D | Texture>([
      ...meshes, ...meshes.map(m => m.material), ...meshes.map(m => m.geometry), ...Object.values(images)]);
    const sources = Object.values(images).map((t: Texture) => t.source);
    const spies = [...ours].map(thing => vi.spyOn(thing, 'destroy'));
    room.destroy();
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    expect(sources.map(source => source.destroyed)).toEqual([true, true]);
    expect(view.root.destroyed).toBe(false);
    expect(view.root.children).not.toContain(room.root);
  });
});

describe('lightAt', () => {
  const up = { x: 0, y: 1, z: 0 };
  const bright = (x: number, y: number, z: number, n = up): number => lightAt({ x, y, z }, n).reduce((a, b) => a + b);
  const floor = (x: number, z: number): number => bright(x, ROOM.floorY, z);

  it('hangs over the middle of the table, above the highest eye', () => {
    expect([LAMP.x, LAMP.z]).toEqual([WORLD.w / 2, WORLD.h / 2]);
    expect(LAMP.y).toBeGreaterThan(EYE_BOUNDS.maxY);
    expect(LAMP.y).toBeLessThan(SHADE_Y);   // where the lamp's shade begins
  });

  it('leaves the floor under the table dark, is brightest around it, and fades to the walls', () => {
    const under = floor(LAMP.x, LAMP.z), around = floor(LAMP.x, WORLD.h + 882), corner = floor(ROOM.minX, ROOM.minZ);
    expect(around).toBeGreaterThan(3 * under);
    expect(around).toBeGreaterThan(2 * corner);
    expect(corner).toBeGreaterThan(0);
  });

  it('is a real amount of light everywhere, at the lamp itself too', () => {
    const normals = [up, { x: 0, y: -1, z: 0 }, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: -1 }, { x: 0.6, y: 0.8, z: 0 }];
    const near = [-8, -1, 0, 1, 8].map(d => LAMP.y + d);
    for (const x of [ROOM.minX, LAMP.x - 5, LAMP.x, ROOM.maxX]) for (const z of [ROOM.minZ, LAMP.z, LAMP.z + 5, ROOM.maxZ]) {
      for (const y of [ROOM.floorY, 0, ...near, ROOM.ceilingY]) for (const n of normals) {
        for (const c of lightAt({ x, y, z }, n)) {
          expect(Number.isFinite(c)).toBe(true);
          expect(c).toBeGreaterThanOrEqual(0);
          expect(c).toBeLessThan(((LAMP.y - ROOM.floorY) / 200) ** 2 + 1);
        }
      }
    }
  });

  it('is the same on all four sides', () => {
    for (const [dx, dz] of [[1500, 0], [0, 1900], [2000, 1300]] as const) {
      const all = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([a, b]) => floor(LAMP.x + a! * dx, LAMP.z + b! * dz));
      for (const one of all) expect(one).toBeCloseTo(all[0]!, 10);
    }
  });

  it('is brighter and warm on the wall by its lamps, and cool by the window', () => {
    const [lamp, , pane] = LOCAL_LIGHTS;
    const into = { x: 1, y: 0, z: 0 }, back = { x: -1, y: 0, z: 0 };
    const warmth = ([r, , b]: readonly number[]): number => r! / b!;
    const wall = (z: number, y = lamp!.at.y) => lightAt({ x: ROOM.minX, y, z }, into);
    const sum = (c: readonly number[]): number => c.reduce((a, b) => a + b);
    const { at, radius } = lamp!;
    expect(sum(wall(at.z))).toBeGreaterThan(1.2 * sum(wall(at.z - radius)));
    expect(warmth(wall(at.z))).toBeGreaterThan(warmth(wall(at.z - radius)));
    const by = lightAt({ x: ROOM.maxX, y: pane!.at.y, z: pane!.at.z }, back);
    const same = lightAt({ x: ROOM.minX, y: pane!.at.y, z: pane!.at.z }, into);   // the door's side: no light near
    expect(sum(by)).toBeGreaterThan(1.2 * sum(same));
    expect(warmth(by)).toBeLessThan(warmth(same));
  });

  it('fills the room enough to make out what the lamp does not reach', () => {
    expect(FILL.strength).toBe(0.38);
  });

  it('reaches a side turned away from it only as fill', () => {
    const out = bright(WORLD.w + 14, -30, LAMP.z, { x: 1, y: 0, z: 0 });
    expect(out).toBeGreaterThan(0);
    expect(out).toBeLessThan(FILL.strength * 3);
    expect(bright(LAMP.x, TABLE_BODY.top, LAMP.z)).toBeGreaterThan(5 * out);
  });
});

describe('World3D in its room', () => {
  const model = (over: Partial<FurnitureModel> = {}): FurnitureModel =>
    ({ shapes: [], labels: [], placardShapes: [], placardLabels: [], ...over });
  const pose: CardPose = {
    x: 600, y: 700, rotation: 0.4, facing: 0, scale: 0.5, restScale: 0.5, lift: 0, stretch: { x: 1, y: 1 }, ...LYING, layer: 0,
    texture: image(), tint: 0xffffff, alpha: 1, fade: 1, flash: 0,
    chrome: { counters: false, tapped: true, faceDown: false, pt: '2/2' },
  };
  function mount() {
    const view3d = new View3D({ width: VP.w, height: VP.h });
    const images = roomImages();
    const roomBakes = vi.fn(() => images);
    const world = new World3D({
      bakeFelt: () => image(WORLD.w, WORLD.h), roomImages: roomBakes, labelTexture: () => image(40, 10),
      bake: () => ({ texture: image(8, 8), rect: { x: -20, y: -20, w: 40, h: 40 } }),
      resolution: () => 1, now: () => 0, lookHeld: () => false,
    }, () => view3d);
    return { world, view3d, images, roomBakes };
  }
  const PRESETS = [TABLE_VIEW, ...[0, 1, 2, 3].map(seatView)].map(v => camera(v, VP));

  it('builds the room once, with the first table', () => {
    const { world, view3d, roomBakes } = mount();
    expect(roomBakes).not.toHaveBeenCalled();
    world.setFurniture(model());
    world.setFurniture(model());
    expect(roomBakes).toHaveBeenCalledTimes(1);
    expect(meshesUnder(view3d.root).filter(m => m.label === 'floor')).toHaveLength(1);
  });

  it.each(PRESETS.map((p, i) => [i, p] as const))('leaves the table and its cards where the view shows them at preset %i', (i, preset) => {
    const { world, view3d } = mount();
    const seen = seenFrom(FROZEN['1600x900'][i]!);
    const near = (got: Point, want: Point, within: number): void =>
      expect(Math.hypot(got.x - want.x, got.y - want.y)).toBeLessThan(within);
    world.setFurniture(model());
    world.setCamera({ preset }, VP);
    world.putCard('a', pose);
    world.setCardOrder(['a']);
    world.frame(16);
    for (const p of [{ x: 0, y: 0 }, { x: 700, y: 900 }, { x: WORLD.w, y: WORLD.h }]) near(world.toScreen(p), seen.toScreen(p), 1e-6);
    const want = lyingCorners(pose).map(seen.toScreen);
    const quad = world.cardQuad('a')!;
    const face = (view3d.root.children.filter(c => c instanceof Mesh3D) as Mesh3D[])
      .find(m => (m.material as FlatMaterial).textures.baseColor === pose.texture)!;
    const drawn = [[-0.5, 0.5], [0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]]
      .map(([x, y]) => view3d.worldToScreen(face.toGlobal({ x: x!, y: y!, z: 0 }))!);
    want.forEach((p, k) => { near(quad[k]!, p, 1e-6); near(drawn[k]!, p, 0.5); });
  });

  it('tests all that lies on the felt against the room, the placards too', () => {
    const { world, view3d } = mount();
    const fill = { color: 1, alpha: 1 }, rect = { x: 100, y: 200, w: 300, h: 50 };
    world.setCamera({ preset: PRESETS[0]! }, VP);
    world.setFurniture(model({ shapes: [{ rect, fill }], placardShapes: [{ rect, fill }] }));
    world.putCard('a', pose);
    world.frame(16);
    const flat = view3d.root.children.filter(c => c instanceof Mesh3D) as Mesh3D[];
    expect(flat.length).toBeGreaterThan(4);
    for (const { material, position } of flat) {
      expect(material.state.depthTest).toBe(true);
      expect(material.state.depthMask).toBe(false);
      expect(position.y).toBeGreaterThan(TABLE_BODY.top);
    }
  });

  it('takes the room with it, and leaves the cards\' own images', () => {
    const { world, images } = mount();
    world.setFurniture(model());
    world.putCard('a', pose);
    const spies = Object.values(images).map(t => vi.spyOn(t, 'destroy'));
    world.destroy();
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    expect(pose.texture.destroyed).toBe(false);
  });
});
