// The furniture in the 3D table's room: where each piece stands, how the room's light is put
// into its colors, and what loading, a failed load and leaving do. The files are the real
// ones, read from disk; only their way here is a stand-in.

import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FlatMaterial, getAttributeData, loadGlb, Mesh3D, View3D, type Container3D, type Scene3DSource } from '@pixi/3d';
import { Assets, Texture, TextureSource } from 'pixi.js';
import { camera, seatView, TABLE_VIEW } from '../src/camera/camera';
import { poseOf, seatPose } from '../src/camera/pose';
import { seatQuadrantRect, WORLD } from '../src/layout/world';
import { LAMP, lightAt, Room, WAINSCOT } from '../src/render/world3d/room';
import { EYE_BOUNDS, ROOM, TABLE_BODY } from '../src/render/world3d/room-bounds';
import {
  boxOf, FURNITURE, LOCAL_LIGHTS, MODELS, MODELS_WAIT_MS, PANE, partsOf, SCALE, shaded, sharedFiles, urlOf, type ModelFiles, type ModelName, type Part,
} from '../src/render/world3d/room-models';
import { World3D } from '../src/render/world3d/World3D';
import { standInCanvas } from './scene-harness';

standInCanvas();
afterEach(() => { vi.restoreAllMocks(); });

const NAMES = Object.keys(MODELS) as ModelName[];
const placed = (model: ModelName) => FURNITURE.filter(p => p.model === model);
const CENTER = { x: WORLD.w / 2, z: WORLD.h / 2 };
const image = (): Texture => new Texture({ source: new TextureSource({ width: 200, height: 280 }) });
const read = (url: string): Promise<Scene3DSource> => {
  const bytes = readFileSync(new URL(`../public${url}`, import.meta.url));
  return loadGlb.load(`data:model/gltf-binary;base64,${bytes.toString('base64')}`, undefined, Assets.loader);
};

/** A file with one triangle, whose node hangs from another, each with a place of its own. */
const nested = (outer: object, inner: object, material = 'wood'): Promise<Scene3DSource> => {
  const bin = Buffer.alloc(84);
  [0, 0, 0, 0.1, 0, 0, 0, 0.1, 0, 0, 0, 1, 0, 0, 1, 0, 0, 1].forEach((n, i) => bin.writeFloatLE(n, 4 * i));
  [0, 1, 2].forEach((n, i) => bin.writeUInt32LE(n, 72 + 4 * i));
  const json = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }],
    nodes: [{ children: [1], ...outer }, { mesh: 0, ...inner }],
    materials: [{ name: material }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, material: 0 }] }],
    buffers: [{ byteLength: 84 }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 72 }, { buffer: 0, byteOffset: 72, byteLength: 12 }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [0.1, 0.1, 0] },
      { bufferView: 0, byteOffset: 36, componentType: 5126, count: 3, type: 'VEC3' },
      { bufferView: 1, componentType: 5125, count: 3, type: 'SCALAR' },
    ],
  };
  const text = Buffer.from(JSON.stringify(json)), padded = Buffer.concat([text, Buffer.alloc(-text.length & 3, ' ')]);
  const chunk = (type: number, body: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(body.length, 0);
    head.writeUInt32LE(type, 4);
    return Buffer.concat([head, body]);
  };
  const chunks = Buffer.concat([chunk(0x4e4f534a, padded), chunk(0x004e4942, bin)]);
  const head = Buffer.alloc(12);
  [0x46546c67, 2, 12 + chunks.length].forEach((n, i) => head.writeUInt32LE(n, 4 * i));
  return loadGlb.load(`data:model/gltf-binary;base64,${Buffer.concat([head, chunks]).toString('base64')}`, undefined, Assets.loader);
};
/** The corners of the triangles a part has, to the thousandth. */
const cornersOf = ({ positions, indices }: Part): number[][] =>
  [...Array(indices.length).keys()].map(i => [0, 1, 2].map(k => +positions[3 * indices[i]! + k]!.toFixed(3) + 0));

/** Where the eye is in the five standard views, a far seat's from its own side too. */
const standardEyes = () => [{ w: 1600, h: 900 }, { w: 844, h: 390 }, { w: 2560, h: 1080 }].flatMap(size => [
  poseOf(camera(TABLE_VIEW, size), size),
  ...[0, 1, 2, 3].flatMap(seat => {
    const preset = camera(seatView(seat as 0 | 1 | 2 | 3), size);
    return [poseOf(preset, size), seatPose(preset, size, 0), seatPose(preset, size, Math.PI)];
  }),
].map(({ eye }) => eye));

describe('where the furniture stands', () => {
  it('has a chair at each of the four seats, facing the table', () => {
    const out = seatQuadrantRect(0).w / 2;
    expect(placed('chair').map(({ x, z, turn }) => [x, z, turn])).toEqual([
      [CENTER.x - out, WORLD.h + 260, Math.PI], [CENTER.x - out, -260, 0],
      [CENTER.x + out, -260, 0], [CENTER.x + out, WORLD.h + 260, Math.PI]]);
  });

  it('knows where in its file each model is, and how large', async () => {
    for (const name of NAMES) {
      const { w, h, d, low = { x: 0, y: 0, z: -d } } = MODELS[name];
      const all = partsOf(await read(urlOf(name)), name).flatMap(cornersOf);
      const want = [low.x, low.y, low.z, low.x + w, low.y + h, low.z + d];
      [0, 1, 2].forEach(k => {
        expect(Math.abs(Math.min(...all.map(c => c[k]!)) - want[k]!), `${name} ${k}`).toBeLessThan(0.0015);
        expect(Math.abs(Math.max(...all.map(c => c[k]!)) - want[k + 3]!), `${name} ${k}`).toBeLessThan(0.0015);
      });
    }
  });

  it('keeps everything in the room', () => {
    for (const piece of FURNITURE) {
      const { min, max } = boxOf(piece);
      expect(min.x).toBeGreaterThanOrEqual(ROOM.minX);
      expect(max.x).toBeLessThanOrEqual(ROOM.maxX);
      expect(min.y).toBeGreaterThanOrEqual(ROOM.floorY);
      expect(max.y).toBeLessThanOrEqual(ROOM.ceilingY);
      expect(min.z).toBeGreaterThanOrEqual(ROOM.minZ);
      expect(max.z).toBeLessThanOrEqual(ROOM.maxZ);
    }
  });

  it('puts nothing but the table model in the table, and only the lamp over it', () => {
    const { rim, bottom } = TABLE_BODY;
    for (const piece of FURNITURE.filter(p => p.model !== 'lampSquareCeiling' && p.model !== 'tableCloth')) {
      const { min, max } = boxOf(piece);
      const over = max.x > -rim && min.x < WORLD.w + rim && max.z > -rim && min.z < WORLD.h + rim;
      // Only a chair is both under the table and higher than it, and then behind the edge:
      // see the next test.
      if (over && piece.model !== 'chair') expect(max.y).toBeLessThan(bottom);
    }
    expect(boxOf(placed('lampSquareCeiling')[0]!).min.y).toBeGreaterThan(EYE_BOUNDS.maxY);
    expect(boxOf(placed('lampSquareCeiling')[0]!).min.y).toBeGreaterThan(LAMP.y);
  });

  it('has a door in the middle of the west wall, from the floor up, and a lamp on each side of it', () => {
    const [door, ...more] = placed('doorway').map(boxOf);
    expect(more).toEqual([]);
    expect([door!.min.x, door!.min.y]).toEqual([ROOM.minX, ROOM.floorY]);
    expect((door!.min.z + door!.max.z) / 2).toBeCloseTo((ROOM.minZ + ROOM.maxZ) / 2, 6);
    const width = door!.max.z - door!.min.z;
    expect(width).toBeGreaterThan(door!.max.x - door!.min.x);   // it lies along the wall
    const lamps = placed('lampWall').map(boxOf);
    expect(lamps).toHaveLength(2);
    expect(lamps.map(l => Math.sign(l.min.z - CENTER.z))).toEqual([-1, 1]);
    for (const { min, max } of lamps) {
      expect(min.x).toBeCloseTo(ROOM.minX, 6);
      expect(Math.abs((min.z + max.z) / 2 - CENTER.z)).toBeCloseTo(1.5 * width, 6);
      expect((min.y + max.y) / 2 - ROOM.floorY).toBeCloseTo(0.72 * (door!.max.y - ROOM.floorY), 6);
    }
  });

  it('has a window in the middle of the east wall, over its paneling', () => {
    const [window, ...more] = placed('wallWindow').map(boxOf);
    expect(more).toEqual([]);
    expect(window!.max.x).toBeCloseTo(ROOM.maxX, 6);
    expect((window!.min.z + window!.max.z) / 2).toBeCloseTo((ROOM.minZ + ROOM.maxZ) / 2, 6);
    expect(window!.max.z - window!.min.z).toBeGreaterThan(window!.max.x - window!.min.x);
    expect(window!.min.y).toBeGreaterThan(ROOM.floorY + WAINSCOT);
  });

  it('has a bookcase in the middle of the south wall, facing the table, with its books in it', () => {
    const south = placed('bookcaseClosedWide').filter(p => p.z > CENTER.z);
    expect(south.map(({ x, y, turn }) => [x, y, turn])).toEqual([[(ROOM.minX + ROOM.maxX) / 2, ROOM.floorY, Math.PI]]);
    const box = boxOf(south[0]!);
    expect(box.max.z).toBeCloseTo(ROOM.maxZ, 6);
    const books = placed('books').filter(p => p.z > CENTER.z).map(boxOf);
    expect(books.length).toBeGreaterThan(4);
    for (const { min, max } of books) {
      expect(min.x).toBeGreaterThan(box.min.x);
      expect(max.x).toBeLessThan(box.max.x);
      expect(min.z).toBeGreaterThan(box.min.z);
      expect(max.z).toBeLessThan(box.max.z);
    }
  });

  it('has a light at each wall lamp and at the window, none of which reaches the table', () => {
    const pieces = [...placed('lampWall'), ...placed('wallWindow')].map(boxOf);
    expect(LOCAL_LIGHTS).toHaveLength(3);
    LOCAL_LIGHTS.forEach(({ at, radius }, i) => {
      const { min, max } = pieces[i]!;
      expect([at.y, at.z]).toEqual([(min.y + max.y) / 2, (min.z + max.z) / 2]);
      expect(at.x > ROOM.minX && at.x < ROOM.maxX).toBe(true);
      const dx = Math.max(-TABLE_BODY.rim - at.x, at.x - WORLD.w - TABLE_BODY.rim);
      expect(dx).toBeGreaterThan(radius);
    });
  });

  it('has the table model exactly where the room\'s own table stands', async () => {
    const [table, ...more] = placed('tableCloth');
    expect(more).toEqual([]);
    const { rim, top } = TABLE_BODY;
    const want = [-rim, ROOM.floorY, -rim, WORLD.w + rim, top, WORLD.h + rim];
    const { min, max } = boxOf(table!);
    [min.x, min.y, min.z, max.x, max.y, max.z].forEach((n, i) => expect(n).toBeCloseTo(want[i]!, 6));
    const { positions } = shaded(partsOf(await read(urlOf('tableCloth')), 'tableCloth'), [table!], () => [1, 1, 1]);
    [0, 1, 2].forEach(k => {
      const along = [...positions].filter((_, i) => i % 3 === k);
      expect(Math.min(...along)).toBeCloseTo(want[k]!, 0);
      expect(Math.max(...along)).toBeCloseTo(want[k + 3]!, 0);
    });
    expect(Math.max(...[...positions].filter((_, i) => i % 3 === 1))).toBeLessThan(-1);   // always under the felt
  });

  it('has no chair higher than the cloth hangs within the table\'s edge', async () => {
    const source = await read(urlOf('chair'));
    const { positions } = shaded(partsOf(source, 'chair'), placed('chair'), () => [1, 1, 1]);
    let highest = -Infinity, back = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      const [x, y, z] = positions.subarray(i, i + 3) as unknown as [number, number, number];
      back = Math.max(back, y);
      if (z > -TABLE_BODY.rim && z < WORLD.h + TABLE_BODY.rim && x > 0 && x < WORLD.w) highest = Math.max(highest, y);
    }
    const CLOTH_EDGE = 0.2297;   // the height of the cloth's lower edge in tableCloth.glb
    const cloth = ROOM.floorY + (TABLE_BODY.top - ROOM.floorY) * CLOTH_EDGE / MODELS.tableCloth.h;
    expect(highest).toBeLessThan(cloth);
    expect(back).toBeCloseTo(316, 0);
  });

  it('covers no part of the table in any of the five standard views', () => {
    for (const eye of standardEyes()) {
      for (const piece of placed('chair')) {
        const { min, max } = boxOf(piece);
        expect(eye.y).toBeGreaterThan(max.y);
        expect(eye.y).toBeLessThan(boxOf(placed('lampSquareCeiling')[0]!).min.y);
        // The shadow the back would throw on the felt's plane from the eye: its edge nearest
        // the table is where it is thrown closest to it.
        const far = piece.z < CENTER.z;
        const edge = far ? min.z + 0.05 * SCALE : max.z - 0.05 * SCALE;
        const thrown = eye.z + (edge - eye.z) * eye.y / (eye.y - max.y);
        if (far) expect(thrown).toBeLessThan(-TABLE_BODY.rim);
        else expect(thrown).toBeGreaterThan(WORLD.h + TABLE_BODY.rim);
      }
      // The bookcases are too high to look over, but the eye and the whole table are both
      // on the same side of them.
      for (const piece of [...placed('bookcaseClosedWide'), ...placed('books')]) {
        const { min, max } = boxOf(piece);
        if (piece.z < CENTER.z) expect(max.z).toBeLessThan(Math.min(eye.z, -TABLE_BODY.rim));
        else expect(min.z).toBeGreaterThan(Math.max(eye.z, WORLD.h + TABLE_BODY.rim));
      }
    }
  });
});

/** One triangle flat on the ground, a kit unit's hundredth on each side. */
const tri = (over: Partial<Part> = {}): Part => ({
  positions: new Float32Array([0, 0, 0, 0.01, 0, 0, 0, 0, -0.01]),
  normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
  indices: [0, 1, 2], color: [0.5, 0.25, 1], glows: false, ...over,
});

describe('partsOf', () => {
  it('puts each part where its nodes do, and turns its sides with it', async () => {
    const quarter = [0, Math.SQRT1_2, 0, Math.SQRT1_2];   // about y: z goes to x, x to -z
    const [part] = partsOf(await nested({ translation: [0.02, 0.03, -0.05] }, { rotation: quarter, scale: [1, 2, 1] }), 'chair');
    expect(cornersOf(part!)).toEqual([[0.02, 0.03, -0.05], [0.02, 0.03, -0.15], [0.02, 0.23, -0.05]]);
    expect([...part!.normals.subarray(0, 3)].map(n => +n.toFixed(4) + 0)).toEqual([1, 0, 0]);
  });

  it('has a side face straight out where a node stretches the piece', async () => {
    const eighth = [Math.sin(Math.PI / 8), 0, 0, Math.cos(Math.PI / 8)];   // about x, so that it faces half down
    const [part] = partsOf(await nested({ scale: [1, 2, 1] }, { rotation: eighth }), 'chair');
    const [x, y, z] = part!.normals;
    expect([x! + 0, y! / z!, Math.hypot(x!, y!, z!)].map(n => +n.toFixed(4))).toEqual([0, -0.5, 1]);
  });

  it('leaves out what reaches past the piece of the file we want', async () => {
    const [part] = partsOf(await nested({ translation: [0.15, 0, 0] }, {}), 'chair');
    expect(part!.indices).toHaveLength(0);
  });

  it('has a window without the kit\'s wall around it, its glass lit, and nine slats before it', async () => {
    const parts = partsOf(await read(urlOf('wallWindow')), 'wallWindow').filter(p => p.indices.length > 0);
    const panes = parts.filter(p => p.glows);
    expect(panes).toHaveLength(1);
    const span = (list: number[][], k: number): [number, number] => [Math.min(...list.map(c => c[k]!)), Math.max(...list.map(c => c[k]!))];
    const pane = cornersOf(panes[0]!), slats = cornersOf(parts.at(-1)!);
    expect(panes[0]!.color).toEqual(partsOf(await nested({}, {}, 'glass'), 'chair')[0]!.color);
    expect(PANE).toBe(0xbfd4ff);
    expect(slats).toHaveLength(9 * 12 * 3);
    expect(new Set(slats.map(c => c[1])).size).toBe(18);
    for (const k of [0, 1]) {
      expect(span(slats, k)[0]).toBeGreaterThanOrEqual(span(pane, k)[0]);
      expect(span(slats, k)[1]).toBeLessThanOrEqual(span(pane, k)[1]);
    }
    expect(span(slats, 2)[0]).toBeGreaterThan(span(pane, 2)[1]);
    expect(parts.at(-1)!.color).toEqual(parts.find(p => !p.glows)!.color);
    expect(parts.at(-1)!.glows).toBe(false);
  });

  it('has a color of its own for each material of the kit\'s that is not wood', async () => {
    const colorOf = async (material: string) => String(partsOf(await nested({}, {}, material), 'chair')[0]!.color);
    const known = await Promise.all(['wood', 'woodDark', 'metal', 'metalDark', '_defaultMat'].map(colorOf));
    expect(new Set(known).size).toBe(5);
    expect(await colorOf('no such')).toBe(known[0]);
  });
});

describe('shaded', () => {
  const at = { model: 'chair', x: 100, y: -500, z: 200, turn: Math.PI / 2 } as const;

  it('puts the corners where the piece stands, turned about its middle, and lights them there', () => {
    const light = vi.fn(() => [0.5, 0.5, 0.5] as [number, number, number]);
    const { positions, colors } = shaded([tri()], [at], light);
    // The file's corner is at the origin; the chair is .2 square, so its middle is at (.1, -.1).
    const near = [...positions].map(n => Math.round(n));
    expect(near).toEqual([100 + 280, -500, 200 + 280, 100 + 280, -500, 200 + 252, 100 + 252, -500, 200 + 280]);
    expect([...colors.subarray(0, 4)]).toEqual([0.25, 0.125, 0.5, 1]);
    const [where, normal] = light.mock.calls[0] as unknown as Parameters<typeof lightAt>;
    expect([where.x, where.y, where.z].map(Math.round)).toEqual(near.slice(0, 3));
    expect([normal.x, normal.y, normal.z].map(n => Math.round(n) + 0)).toEqual([0, 1, 0]);
  });

  it('turns the way a side faces with the piece', () => {
    const light = vi.fn(() => [1, 1, 1] as [number, number, number]);
    shaded([tri({ normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]) })], [at], light);
    const [, n] = light.mock.calls[0] as unknown as Parameters<typeof lightAt>;
    expect([n.x, n.y, n.z].map(v => Math.round(v) + 0)).toEqual([1, 0, 0]);
  });

  it('stretches a piece by its own scale on each axis, before it turns it', () => {
    const light = vi.fn(() => [1, 1, 1] as [number, number, number]);
    const slanted = tri({ normals: new Float32Array([0.6, 0.8, 0, 0.6, 0.8, 0, 0.6, 0.8, 0]) });
    const piece = { ...at, scale: { x: 1000, y: 2000, z: 3000 } };
    const { positions } = shaded([slanted], [piece], light);
    expect([...positions].map(n => Math.round(n))).toEqual([
      100 + 300, -500, 200 + 100, 100 + 300, -500, 200 + 90, 100 + 270, -500, 200 + 100]);
    // Its sides are leveled as it grows taller: by the inverse of its scale, and still 1 long.
    const [, n] = light.mock.calls[0] as unknown as Parameters<typeof lightAt>;
    expect(n.y / -n.z).toBeCloseTo((0.8 / 2000) / (0.6 / 1000), 6);
    expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 6);
    expect(boxOf(piece)).toEqual({
      min: { x: 100 - 300, y: -500, z: 200 - 100 }, max: { x: 100 + 300, y: -500 + 0.47 * 2000, z: 200 + 100 },
    });
  });

  it('lights the lamp by itself, whatever falls on it', () => {
    const { colors } = shaded([tri({ glows: true })], [at], () => [0, 0, 0]);
    const [r, g, b] = colors;
    expect(r).toBeGreaterThan(0.25);
    expect([g! / r!, b! / r!].map(n => +n.toFixed(4))).toEqual([0.5, 2]);
  });

  it('is darker toward the back of a bookcase', () => {
    const deep = tri({ positions: new Float32Array([0, 0, 0, 0.01, 0, 0, 0, 0, -0.1]) });
    const { colors } = shaded([deep], [{ model: 'bookcaseClosedWide', x: 0, y: 0, z: 0, turn: 0 }], () => [1, 1, 1]);
    expect(colors[0]).toBeCloseTo(0.5, 5);
    expect(colors[8]).toBeLessThan(0.4);
    const lit = shaded([{ ...deep, glows: true }], [{ model: 'bookcaseClosedWide', x: 0, y: 0, z: 0, turn: 0 }], () => [1, 1, 1]);
    expect(lit.colors[8]).toBeCloseTo(lit.colors[0]!, 5);   // what gives light is as bright there
  });

  it('cuts a large side up, so that light and shadow fall on it and not just on its corners', () => {
    const wide = tri({ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, -1]) });
    const { positions } = shaded([wide], [at], () => [1, 1, 1]);
    let area = 0;
    for (let i = 0; i < positions.length; i += 9) {
      const p = [0, 3, 6].map(k => [positions[i + k]!, positions[i + k + 2]!] as const);
      p.forEach(([x, z], k) => { const [u, v] = p[(k + 1) % 3]!; expect(Math.hypot(x - u, z - v)).toBeLessThanOrEqual(200.01); });
      const [a, b, c] = p as [readonly [number, number], readonly [number, number], readonly [number, number]];
      area += ((b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1])) / 2;   // up: counterclockwise seen from above
    }
    expect(area).toBeCloseTo(SCALE * SCALE / 2, -2);
  });

  it('has a chair lit from above and dark below', async () => {
    const parts = partsOf(await read(urlOf('chair')), 'chair');
    const { positions, colors } = shaded(parts, [placed('chair')[0]!], lightAt);
    /** How bright its level sides at a height are. */
    const level = (at: number): number[] => [...Array(positions.length / 9).keys()]
      .filter(t => [1, 4, 7].every(k => Math.abs(positions[t * 9 + k]! - at) < 1)).map(t => colors[t * 12]!);
    const top = Math.min(...level(ROOM.floorY + 0.47 * SCALE)), underSeat = Math.max(...level(ROOM.floorY + 0.19 * SCALE));
    expect(top).toBeGreaterThan(2 * underSeat);
    expect(underSeat).toBeGreaterThan(0);
  });
});

describe('the chairs\' backs', () => {
  type Point = readonly [number, number, number];
  /** Each triangle of the four chairs: its corners, the way it faces and its corners' red. */
  const sides = async () => {
    const [part, ...more] = partsOf(await read(urlOf('chair')), 'chair');
    expect(more).toEqual([]);
    const { positions, colors } = shaded([part!], placed('chair'), lightAt);
    return { red: part!.color[0], list: [...Array(positions.length / 9).keys()].map(t => {
      const at = [0, 1, 2].map(k => [...positions.subarray(t * 9 + k * 3, t * 9 + k * 3 + 3)]) as unknown as [Point, Point, Point];
      const [a, b, c] = at;
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]] as const, v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]] as const;
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]] as const;
      const long = Math.hypot(...n);
      return { at, n: { x: n[0] / long, y: n[1] / long, z: n[2] / long }, lit: [0, 1, 2].map(k => colors[t * 12 + k * 4]!) };
    }) };
  };

  it('get lighter from the foot up where they face away from the table', async () => {
    const { list } = await sides();
    const behind = list.filter(s => s.n.z > 0.99 && s.at[0][2] > CENTER.z);
    const corners = behind.flatMap(s => s.at.map((p, k) => ({ y: p[1], lit: s.lit[k]! })));
    const top = Math.max(...corners.map(c => c.y));
    const high = Math.min(...corners.filter(c => c.y > top - 1).map(c => c.lit));
    const low = Math.max(...corners.filter(c => c.y < ROOM.floorY + 1).map(c => c.lit));
    expect(high).toBeGreaterThan(1.5 * low);
  });

  it('are not seen in a standard view: every side that is has the room\'s light alone', async () => {
    const { red, list } = await sides();
    for (const eye of standardEyes()) {
      const seen = list.filter(({ at: [p], n }) => (eye.x - p[0]) * n.x + (eye.y - p[1]) * n.y + (eye.z - p[2]) * n.z > 1);
      expect(seen.length).toBeGreaterThan(100);
      const off = Math.max(...seen.flatMap(s => s.at.map(([x, y, z], k) => Math.abs(s.lit[k]! - red * lightAt({ x, y, z }, s.n)[0]))));
      expect(off).toBeLessThan(1e-3);
    }
  });
});

// ── loading ──────────────────────────────────────────────────────────────────

/** Files that arrive when told to. */
function byHand() {
  const waiting = new Map<string, { arrive(): Promise<void>; fail(): void }>();
  const loaded: string[] = [], unloaded: string[] = [];
  const files: ModelFiles = {
    load: vi.fn((url: string) => new Promise<Scene3DSource>((resolve, reject) => {
      waiting.set(url, {
        arrive: async () => { const source = await read(url); loaded.push(url); resolve(source); },
        fail: () => reject(new Error('404')),
      });
    })),
    unload: vi.fn(async (url: string) => { unloaded.push(url); }),
  };
  return {
    files, loaded, unloaded,
    arrive: (name: ModelName) => waiting.get(urlOf(name))!.arrive(),
    fail: (name: ModelName) => waiting.get(urlOf(name))!.fail(),
    arriveAll: () => Promise.all([...waiting.values()].map(w => w.arrive())),
  };
}
const turnOfTheLoop = (): Promise<void> => new Promise(done => setImmediate(done));

const meshesUnder = (root: Container3D): Mesh3D[] => {
  const meshes: Mesh3D[] = [];
  root.traverse(node => { if (node instanceof Mesh3D) meshes.push(node); });
  return meshes;
};

function furnish() {
  const view = new View3D({ width: 1600, height: 900 });
  const hand = byHand();
  const clock = { now: 5000 };
  const room = new Room({
    parent: view.root, images: { floor: image(), wall: image() }, files: hand.files, now: () => clock.now,
  });
  const pieces = () => meshesUnder(room.root).filter(m => m.label !== null && m.label in MODELS);
  return { view, room, pieces, clock, ...hand };
}

describe('Room.ready', () => {
  it('has the room at once, and each model when it arrives', async () => {
    const t = furnish();
    expect(meshesUnder(t.room.root).some(m => m.label === 'floor')).toBe(true);
    expect([t.pieces(), t.room.loading]).toEqual([[], true]);
    await t.arrive('chair');
    await turnOfTheLoop();
    expect([t.pieces().map(m => m.label), t.room.loading]).toEqual([['chair'], true]);
    await Promise.all(NAMES.filter(n => n !== 'chair').map(t.arrive));
    await t.room.ready;
    expect(t.pieces().map(m => m.label).sort()).toEqual([...NAMES].sort());
    expect(t.room.loading).toBe(false);
  });

  it('has its own table until the model of it arrives, and frees it then', async () => {
    const t = furnish();
    const own = () => meshesUnder(t.room.root).filter(m => m.label === 'table' || m.label === 'leg');
    await Promise.all(NAMES.filter(n => n !== 'tableCloth').map(t.arrive));
    await turnOfTheLoop();
    expect(own()).toHaveLength(5);
    const spies = own().flatMap(m => [m, m.geometry!]).map(thing => vi.spyOn(thing, 'destroy'));
    await t.arrive('tableCloth');
    await t.room.ready;
    expect([own(), t.pieces().map(m => m.label).includes('tableCloth')]).toEqual([[], true]);
    t.room.destroy();
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
  });

  it('keeps its own table when the model of it does not load', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = furnish();
    t.fail('tableCloth');
    await Promise.all(NAMES.filter(n => n !== 'tableCloth').map(t.arrive));
    await t.room.ready;
    expect(meshesUnder(t.room.root).filter(m => m.label === 'table' || m.label === 'leg')).toHaveLength(5);
  });

  it('waits only so long for a model that never comes, and still takes one that comes late', async () => {
    const t = furnish();
    await Promise.all(NAMES.filter(n => n !== 'books').map(t.arrive));
    await turnOfTheLoop();
    t.clock.now = 5000 + MODELS_WAIT_MS - 1;
    expect([MODELS_WAIT_MS, t.room.loading]).toEqual([15_000, true]);
    t.clock.now += 1;
    expect(t.room.loading).toBe(false);
    t.clock.now = 25_000;
    await t.arrive('books');
    await t.room.ready;
    expect(t.pieces().map(m => m.label)).toContain('books');
    expect(t.room.loading).toBe(false);
  });

  it('draws each model once however many stand there, solid and with the room\'s light in it', async () => {
    const t = furnish();
    await t.arriveAll();
    await t.room.ready;
    expect(t.pieces()).toHaveLength(NAMES.length);
    expect(new Set(t.pieces().map(m => m.material)).size).toBe(1);
    for (const mesh of t.pieces()) {
      const material = mesh.material as FlatMaterial;
      expect(material).toBeInstanceOf(FlatMaterial);
      expect([material.vertexColors, material.alphaMode]).toEqual([true, 'opaque']);
      const boxes = placed(mesh.label as ModelName).map(boxOf);
      const { min, max } = mesh.geometry!.bounds3D;
      for (const k of ['x', 'y', 'z'] as const) {
        expect(min[k]).toBeCloseTo(Math.min(...boxes.map(b => b.min[k])), -1);
        expect(max[k]).toBeCloseTo(Math.max(...boxes.map(b => b.max[k])), -1);
      }
      const odd = [...getAttributeData(mesh.geometry!, 'aColor', 4)].filter(c => !(c >= 0 && Number.isFinite(c)));
      expect(odd).toEqual([]);
    }
  });

  it('says once which model did not load, and has the others', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = furnish();
    t.fail('books');
    await Promise.all(NAMES.filter(n => n !== 'books').map(t.arrive));
    await t.room.ready;
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toMatch(/^\[3d\].*books/);
    expect(t.pieces().map(m => m.label).sort()).toEqual(NAMES.filter(n => n !== 'books').sort());
    expect(t.room.loading).toBe(false);
    t.room.destroy();
    expect(t.unloaded.sort()).toEqual(t.loaded.sort());   // not the one that never came
  });

  it('adds nothing to a room that is gone, and lets go of what still arrives', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = furnish();
    await t.arrive('chair');
    await turnOfTheLoop();
    t.room.destroy();
    expect(t.unloaded).toEqual([urlOf('chair')]);
    t.fail('books');
    await Promise.all(NAMES.filter(n => n !== 'chair' && n !== 'books').map(t.arrive));
    await t.room.ready;
    expect(t.view.root.children).not.toContain(t.room.root);
    expect([...t.unloaded].sort()).toEqual([...t.loaded].sort());
    expect(warn).not.toHaveBeenCalled();
  });

  it('frees what it made of the models, then the files', async () => {
    const t = furnish();
    await t.arriveAll();
    await t.room.ready;
    const ours = t.pieces().flatMap(m => [m, m.geometry!]);
    const spies = [...ours, t.pieces()[0]!.material!].map(thing => vi.spyOn(thing, 'destroy'));
    expect(t.unloaded).toEqual([]);
    t.room.destroy();
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    expect(t.unloaded.sort()).toEqual(NAMES.map(urlOf).sort());
  });

  it('keeps the table from being at rest until the models are in', async () => {
    const hand = byHand();
    const world = new World3D({
      bakeFelt: image, roomImages: () => ({ floor: image(), wall: image() }), models: hand.files, labelTexture: image,
      bake: () => ({ texture: image(), rect: { x: 0, y: 0, w: 8, h: 8 } }), resolution: () => 1, now: () => 0, lookHeld: () => false,
    }, () => new View3D({ width: 1600, height: 900 }));
    world.setFurniture({ shapes: [], labels: [], placardShapes: [], placardLabels: [] });
    for (let i = 0; i < 4; i++) world.frame(16);
    expect([world.sharpening, world.loading]).toEqual([false, true]);
    await hand.arriveAll();
    await turnOfTheLoop();
    expect(world.loading).toBe(false);
    world.destroy();
  });
});

describe('sharedFiles', () => {
  const source = {} as Scene3DSource;

  it('keeps a file for a table that joined while another was leaving', async () => {
    const assets = { load: vi.fn(async () => source), unload: vi.fn(async () => {}) };
    const files = sharedFiles(assets);
    const first = files.load('/a'), second = files.load('/a');
    await first;
    await files.unload('/a');
    expect(assets.unload).not.toHaveBeenCalled();
    expect(await second).toBe(source);
    await files.unload('/a');
    expect(assets.unload.mock.calls).toEqual([['/a']]);
  });

  it('does not count a load that failed', async () => {
    const assets = { load: vi.fn(async () => source).mockRejectedValueOnce(new Error('404')), unload: vi.fn(async () => {}) };
    const files = sharedFiles(assets);
    await expect(files.load('/a')).rejects.toThrow('404');
    await files.load('/a');
    await files.unload('/a');
    expect(assets.unload).toHaveBeenCalledTimes(1);
  });
});
