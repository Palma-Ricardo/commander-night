// The room the 3D table stands in: a floor, four walls and a ceiling, and a plain table that
// stands there until the model of one has loaded, or for good if it does not. All of it is
// solid, so it is drawn first and writes depth; the felt and what lies on it are drawn after,
// over the table's top (see ORDER).
//
// The light of the lamp over the table, of those on the wall and of the window is worked out
// here, once, into the colors of the corners. None of the room ever moves, and to light each
// pixel in each frame costs a small GPU more than all the rest of the table does.

import { Container3D, FlatMaterial, Geometry3D, Mesh3D } from '@pixi/3d';
import { CanvasSource, Color, Texture } from 'pixi.js';
import type { Vec3 } from '../../camera/pose';
import { MIDDLE, WORLD } from '../../layout/world';
import { CPU_CANVAS } from '../canvas2d';
import { ROOM, SHADE_Y, TABLE_BODY } from './room-bounds';
import { linear, LOCAL_LIGHTS, PLASTER, RoomModels, type ModelFiles, type Rgb } from './room-models';

const LEG = { width: 110, inset: 70 } as const;
const HEIGHT = ROOM.ceilingY - ROOM.floorY;

/** How high the paneling along the foot of the walls is. */
export const WAINSCOT = 1250;
/** How much of the floor and of a wall one image covers. */
const FLOOR_TILE = 2100;
const WALL_TILE = 1050;

const WHITE = 0xffffff;   // where an image has the color
const WOOD = 0x2a1d13;
const LEG_WOOD = 0x5e452d;   // lighter, as only the fill reaches it
const CEILING = 0x24211e;
/** What the images of the floor and the walls are painted with, of 255 each. */
const FLOORBOARDS: Rgb = [69, 48, 32];
const PANELING: Rgb = [69, 50, 36];

// ── the light ────────────────────────────────────────────────────────────────

/** Under the lamp's shade, over the middle of the table. */
export const LAMP: Vec3 = { x: MIDDLE.x, y: SHADE_Y - 8, z: MIDDLE.y };
const LAMP_COLOR = 0xffd9a8;
/** Nearer to it than this the light grows no more. */
const LAMP_NEAR = 200;
/** Its cone, from straight down to where it has faded out: the cosine of 75 degrees. */
const CONE = Math.cos(75 * Math.PI / 180);
/** What the lamp does not reach is not quite black: this comes from above, and from below. */
export const FILL = { sky: 0xcfd6e6, ground: 0xe6cfb4, strength: 0.38 } as const;
/** How much of that the table keeps from what is under it. */
const UNDER_TABLE = 0.35;
/** The table's shadow fades over this much of the table's edge, in and out. */
const SHADOW_SOFT = 230;

const LAMP_LIGHT = linear(LAMP_COLOR), SKY_LIGHT = linear(FILL.sky), GROUND_LIGHT = linear(FILL.ground);
const LOCAL = LOCAL_LIGHTS.map(({ color, ...light }) => ({ ...light, rgb: linear(color) }));
const smooth = (t: number): number => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u); };

/** How much of the lamp the table keeps from a place: 0 in the open, 1 in its shadow. */
function shadowAt({ x, y, z }: Vec3): number {
  if (y > TABLE_BODY.bottom) return 0;
  const t = (LAMP.y - TABLE_BODY.top) / (LAMP.y - y);   // where the light on its way there passes the top
  const cx = Math.abs((x - LAMP.x) * t), cz = Math.abs((z - LAMP.z) * t);
  const inside = Math.min(WORLD.w / 2 - cx, WORLD.h / 2 - cz);
  return smooth((inside + SHADOW_SOFT) / (2 * SHADOW_SOFT));
}

/** The light on a surface at `at` that faces `normal`, in linear light: what the lamp puts on
 *  the floor right below it is 1, had it no table in its way. */
export function lightAt(at: Vec3, normal: Vec3): [number, number, number] {
  const to = { x: LAMP.x - at.x, y: LAMP.y - at.y, z: LAMP.z - at.z };
  const far = Math.max(LAMP_NEAR, Math.hypot(to.x, to.y, to.z));
  const slant = Math.max(0, (to.x * normal.x + to.y * normal.y + to.z * normal.z) / far);
  const shade = shadowAt(at);
  const direct = ((LAMP.y - ROOM.floorY) / far) ** 2 * slant * smooth((to.y / far - CONE) / (1 - CONE)) * (1 - shade);
  const above = (normal.y + 1) / 2;
  const fill = FILL.strength * (1 - UNDER_TABLE * shade);
  const channel = (c: 0 | 1 | 2): number =>
    direct * LAMP_LIGHT[c] + fill * (SKY_LIGHT[c] * above + GROUND_LIGHT[c] * (1 - above));
  const light: [number, number, number] = [channel(0), channel(1), channel(2)];
  for (const { at: from, rgb, strength, radius } of LOCAL) {
    const dx = from.x - at.x, dy = from.y - at.y, dz = from.z - at.z, away = Math.hypot(dx, dy, dz);
    if (away >= radius) continue;
    const facing = Math.max(0, (dx * normal.x + dy * normal.y + dz * normal.z) / (away || 1));
    const local = strength * facing * smooth(1 - away / radius);
    for (const c of [0, 1, 2] as const) light[c] += local * rgb[c];
  }
  return light;
}

/** The lamp lights nothing above itself, so the ceiling has a glow of its own around the
 *  lamp's mount, as from the top of the shade: how bright it is there, and how far out it is
 *  down to a third of that. */
const GLOW = { strength: 6, radius: 620 } as const;

/** The light on the ceiling. */
function ceilingLight(at: Vec3, normal: Vec3): [number, number, number] {
  const out = Math.hypot(at.x - LAMP.x, at.z - LAMP.z) / GLOW.radius;
  const glow = GLOW.strength * (1 + out * out) ** -1.5;
  const [r, g, b] = lightAt(at, normal);
  return [r + glow * LAMP_LIGHT[0], g + glow * LAMP_LIGHT[1], b + glow * LAMP_LIGHT[2]];
}

// ── the shapes ───────────────────────────────────────────────────────────────

/** A flat piece, seen from the side where `right` runs to the right and `down` down from
 *  its `corner`. The light on it is right at each of its `steps`, and even between them;
 *  `tile` is how much of it one image covers. */
interface Face { corner: Vec3; right: Vec3; down: Vec3; steps: [number, number]; tile?: { w: number; h: number } }

const vec = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
const lengthOf = ({ x, y, z }: Vec3): number => Math.hypot(x, y, z);

function shapeOf(faces: readonly Face[], color: number, lightOn: typeof lightAt): Geometry3D {
  const positions: number[] = [], uvs: number[] = [], colors: number[] = [], indices: number[] = [];
  const own = linear(color);
  for (const { corner, right: r, down: d, steps: [across, along], tile = { w: 1, h: 1 } } of faces) {
    const w = lengthOf(r), h = lengthOf(d);
    const normal = vec(
      (d.y * r.z - d.z * r.y) / (w * h), (d.z * r.x - d.x * r.z) / (w * h), (d.x * r.y - d.y * r.x) / (w * h));
    const first = positions.length / 3;
    for (let j = 0; j <= along; j++) for (let i = 0; i <= across; i++) {
      const u = i / across, v = j / along;
      const at = vec(corner.x + r.x * u + d.x * v, corner.y + r.y * u + d.y * v, corner.z + r.z * u + d.z * v);
      positions.push(at.x, at.y, at.z);
      uvs.push(u * w / tile.w, v * h / tile.h);
      const light = lightOn(at, normal);
      colors.push(own[0] * light[0], own[1] * light[1], own[2] * light[2], 1);
      if (i === across || j === along) continue;
      const a = first + j * (across + 1) + i, below = a + across + 1;
      indices.push(a, below, a + 1, a + 1, below, below + 1);   // counterclockwise: the side that shows
    }
  }
  return new Geometry3D({
    positions: new Float32Array(positions), uvs: new Float32Array(uvs), colors: new Float32Array(colors),
    indices: new Uint32Array(indices),
  });
}

/** The six sides of a box, facing out. */
function boxFaces(low: Vec3, high: Vec3, steps: [number, number]): Face[] {
  const w = high.x - low.x, h = high.y - low.y, d = high.z - low.z;
  return [
    { corner: vec(low.x, high.y, low.z), right: vec(w, 0, 0), down: vec(0, 0, d), steps },    // top
    { corner: vec(low.x, low.y, high.z), right: vec(w, 0, 0), down: vec(0, 0, -d), steps },   // underside
    { corner: vec(low.x, high.y, high.z), right: vec(w, 0, 0), down: vec(0, -h, 0), steps },
    { corner: vec(high.x, high.y, low.z), right: vec(-w, 0, 0), down: vec(0, -h, 0), steps },
    { corner: vec(high.x, high.y, high.z), right: vec(0, 0, -d), down: vec(0, -h, 0), steps },
    { corner: vec(low.x, high.y, low.z), right: vec(0, 0, d), down: vec(0, -h, 0), steps },
  ];
}

export interface RoomImages { floor: Texture; wall: Texture }

export interface RoomDeps {
  /** The room is added to it. */
  parent: Container3D;
  /** Ours to free. */
  images: RoomImages;
  /** Where the furniture comes from. Without it the room is bare. */
  files?: ModelFiles;
  /** The time in ms, from any start. */
  now(): number;
}

export class Room {
  readonly root: Container3D;
  private readonly models?: RoomModels;
  private readonly images: RoomImages;
  private readonly materials: FlatMaterial[] = [];
  private readonly shapes: Geometry3D[] = [];
  /** Our own table, until the model of one is in. */
  private ownTable: Mesh3D[] = [];

  constructor({ parent, images, files, now }: RoomDeps) {
    this.images = images;
    this.root = new Container3D({ parent });
    const { floorY, ceilingY, minX, maxX, minZ, maxZ } = ROOM;
    const w = maxX - minX, d = maxZ - minZ, down = vec(0, -HEIGHT, 0);

    this.add('floor', this.material(images.floor), WHITE, [{
      corner: vec(minX, floorY, minZ), right: vec(w, 0, 0), down: vec(0, 0, d), steps: [72, 72],
      tile: { w: FLOOR_TILE, h: FLOOR_TILE },
    }]);
    const paneled = this.material(images.wall);
    const walls: [Vec3, Vec3][] = [
      [vec(minX, ceilingY, minZ), vec(w, 0, 0)], [vec(maxX, ceilingY, maxZ), vec(-w, 0, 0)],
      [vec(minX, ceilingY, maxZ), vec(0, 0, -d)], [vec(maxX, ceilingY, minZ), vec(0, 0, d)],
    ];
    for (const [corner, right] of walls) {
      this.add('wall', paneled, WHITE, [{ corner, right, down, steps: [32, 16], tile: { w: WALL_TILE, h: HEIGHT } }]);
    }

    const plain = this.material();
    this.add('ceiling', plain, CEILING,
      [{ corner: vec(minX, ceilingY, maxZ), right: vec(w, 0, 0), down: vec(0, 0, -d), steps: [48, 48] }],
      ceilingLight);
    const { top, bottom, rim } = TABLE_BODY;
    this.ownTable.push(this.add('table', plain, WOOD,
      boxFaces(vec(-rim, bottom, -rim), vec(WORLD.w + rim, top, WORLD.h + rim), [8, 8])));
    const { inset, width } = LEG;
    for (const x of [inset, WORLD.w - inset - width]) for (const z of [inset, WORLD.h - inset - width]) {
      this.ownTable.push(
        this.add('leg', plain, LEG_WOOD, boxFaces(vec(x, floorY, z), vec(x + width, bottom, z + width), [1, 8])));
    }
    if (files !== undefined) {
      this.models = new RoomModels(this.root, files, lightAt, now, name => {
        if (name === 'tableCloth') this.clearOwnTable();
      });
    }
  }

  private clearOwnTable(): void {
    for (const mesh of this.ownTable) {
      const { geometry } = mesh;
      mesh.destroy();
      this.shapes.splice(this.shapes.indexOf(geometry), 1);
      geometry.destroy(true);
    }
    this.ownTable = [];
  }

  /** Settles when the furniture is in, or what could not be loaded is left out. */
  get ready(): Promise<void> { return this.models?.ready ?? Promise.resolve(); }
  /** Whether to wait for the furniture: not for long (`MODELS_WAIT_MS`). */
  get loading(): boolean { return this.models?.loading ?? false; }

  private material(baseColorTexture?: Texture): FlatMaterial {
    const material = new FlatMaterial({ vertexColors: true, ...(baseColorTexture !== undefined && { baseColorTexture }) });
    this.materials.push(material);
    return material;
  }

  private add(
    label: string, material: FlatMaterial, color: number, faces: readonly Face[], lightOn = lightAt,
  ): Mesh3D {
    const geometry = shapeOf(faces, color, lightOn);
    this.shapes.push(geometry);
    return new Mesh3D({ label, geometry, material, parent: this.root });
  }

  /** Before the scene it is in. */
  destroy(): void {
    this.root.destroy({ children: true });
    this.models?.destroy();
    for (const material of this.materials) material.destroy();
    for (const shape of this.shapes) shape.destroy(true);
    this.images.floor.destroy(true);
    this.images.wall.destroy(true);
  }
}

// ── the images ───────────────────────────────────────────────────────────────
// Painted once, with a repeatable sequence in place of chance. The grain is also what keeps
// the dim light on these large surfaces from showing as bands.

type Paint = CanvasRenderingContext2D;
type Next = () => number;

/** The same numbers from 0 to 1 every time. */
function sequence(seed: number): Next {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function painted(w: number, h: number, paint: (ctx: Paint) => void): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', CPU_CANVAS);
  if (ctx === null) throw new Error('no 2d context');
  paint(ctx);
  return new Texture({ source: new CanvasSource({
    resource: canvas, autoGenerateMipmaps: true, maxAnisotropy: 8, addressMode: 'repeat',
  }) });
}

/** Make every pixel a little lighter or darker, by up to `amount` of 255. */
function grain(ctx: Paint, amount: number, next: Next): void {
  const { width, height } = ctx.canvas;
  const image = ctx.getImageData(0, 0, width, height);
  for (let i = 0; i < image.data.length; i += 4) {
    const by = (next() - 0.5) * 2 * amount;
    for (let c = 0; c < 3; c++) image.data[i + c] = image.data[i + c]! + by;
  }
  ctx.putImageData(image, 0, 0);
}

const shadeOf = (rgb: Rgb, by: number): string =>
  `rgb(${rgb.map(c => Math.round(c * by)).join(' ')})`;

/** Dark floor boards, running along the table's long side. It repeats on both axes. */
function paintFloor(ctx: Paint): void {
  const next = sequence(7);
  const { width: size } = ctx.canvas;
  const rows = 12, row = size / rows;
  for (let r = 0; r < rows; r++) {
    const y = r * row;
    // Two boards to a row, whose joints wander from row to row. What runs off the right
    // edge comes in at the left.
    const first = next() * size, second = first + size * (0.35 + 0.3 * next());
    const board = (from: number, to: number): void => {
      ctx.fillStyle = shadeOf(FLOORBOARDS, 0.78 + 0.44 * next());
      for (const back of [0, size]) ctx.fillRect(from - back, y, to - from, row);
    };
    board(first, second);
    board(second, first + size);
    for (let i = 0; i < 26; i++) {
      ctx.fillStyle = next() < 0.6 ? `rgb(0 0 0 / ${0.05 + 0.1 * next()})` : `rgb(255 214 170 / ${0.05 * next()})`;
      const x = next() * size, long = size * (0.1 + 0.4 * next()), at = y + next() * row;
      for (const back of [0, size]) ctx.fillRect(x - back, at, long, 1);
    }
    ctx.fillStyle = 'rgb(0 0 0 / 0.55)';
    ctx.fillRect(0, y, size, 2);
    for (const joint of [first, second % size]) ctx.fillRect(joint, y, 2, row);
  }
  grain(ctx, 3, next);
}

/** A wall from ceiling to floor: plaster over a wainscot of one panel. It repeats sideways. */
function paintWall(ctx: Paint): void {
  const next = sequence(11);
  const { width: w, height: h } = ctx.canvas;
  const units = h / HEIGHT;
  const rail = h - WAINSCOT * units;
  ctx.fillStyle = new Color(PLASTER).toHex();
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = shadeOf(PANELING, 1);
  ctx.fillRect(0, rail, w, h - rail);
  const edge = (x: number, y: number, long: number, high: number, lit: boolean): void => {
    ctx.fillStyle = lit ? 'rgb(255 214 170 / 0.09)' : 'rgb(0 0 0 / 0.4)';
    ctx.fillRect(x, y, long, high);
  };
  // The rail along the top of it and the skirting along the floor.
  edge(0, rail, w, 3, true);
  edge(0, rail + 60 * units, w, 4, false);
  edge(0, h - 170 * units, w, 3, true);
  edge(0, h - 170 * units - 3, w, 3, false);
  // The panel, sunk in: its upper and left edges are in shade.
  const left = 0.1 * w, top = rail + 170 * units, wide = 0.8 * w, high = h - 280 * units - top;
  ctx.fillStyle = 'rgb(0 0 0 / 0.14)';
  ctx.fillRect(left, top, wide, high);
  edge(left, top, wide, 4, false);
  edge(left, top, 4, high, false);
  edge(left, top + high - 3, wide, 3, true);
  edge(left + wide - 3, top, 3, high, true);
  grain(ctx, 3, next);
}

/** The caller owns them. */
export function bakeRoomImages(): RoomImages {
  return {
    floor: painted(1024, 1024, paintFloor),
    wall: painted(512, 1024, paintWall),
  };
}
