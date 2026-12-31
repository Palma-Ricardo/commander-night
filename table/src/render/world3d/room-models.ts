// The furniture of the room around the 3D table: the table itself, chairs, the lamps, a rug,
// bookcases, a door and a window, from Kenney's Furniture Kit (public/models/). The kit's materials take no light,
// and the room has none (see room.ts): so each model is made over into one mesh of our own, for
// all the places it stands in, with our colors and the room's light in its corners.
//
// It arrives after the room, and the table never waits for it.

import {
  FlatMaterial, Geometry3D, getAttributeData, Matrix3, Mesh3D, Model3D, srgbToLinear, Vector3,
  type Container3D, type Scene3DSource,
} from '@pixi/3d';
import { Assets, Color } from 'pixi.js';
import type { Vec3 } from '../../camera/pose';
import { MIDDLE as CENTER, seatQuadrantRect, WORLD } from '../../layout/world';
import { ROOM, TABLE_BODY } from './room-bounds';

/** Table units to a unit of the kit's, for a piece that does not say. */
export const SCALE = 2800;

/** Of the table's top and legs. The lamp shines on its rim, right beside the felt's dark
 *  frame: a wood as light as the legs of the room's own table have would outshine that. */
const TABLE_WOOD = 0x3f2d1d;
/** A dark neutral, so that it stays out of the way of the seats' colors. */
const CLOTH = 0x2b2622;

export type ModelName = 'tableCloth' | 'chair' | 'lampSquareCeiling' | 'rugRectangle' | 'bookcaseClosedWide' | 'books'
  | 'doorway' | 'lampWall' | 'wallWindow';

/** The box around the part of a file that we want, in the kit's units. What reaches out of
 *  it is left out. */
interface Model {
  w: number; h: number; d: number;
  /** Its left, lowest, far corner. Most stand on 0 with theirs at (0, -d), and do not say. */
  low?: Vec3;
  /** No side of it gets an edge longer than this, in table units, so that light has corners
   *  to fall on: short where the table's shadow ends. */
  edge: number;
  wood?: number;
  /** What `carpet` is. The rug's red, unless said. */
  cloth?: number;
  /** How much of the light reaches its back, when only its front is open: what is sunk in is
   *  then darker, which shows the shape of a flat piece too. All, unless said. */
  back?: number;
  /** Light from the walls on the sides turned away from the table, at the top of the piece.
   *  Toward its foot there is less, so that they are not one flat dark slab. No standard view
   *  shows those sides. None, unless said. */
  bounce?: number;
}
/** The chairs stand right under the lamp, beside the felt: wood as light as the bookcases'
 *  would outshine it. */
export const MODELS: Readonly<Record<ModelName, Model>> = {
  tableCloth: { w: 0.8415, h: 0.3267, d: 0.4474, edge: 200, wood: TABLE_WOOD, cloth: CLOTH, bounce: 0.4 },
  chair: { w: 0.2, h: 0.47, d: 0.2, edge: 200, wood: 0x422d1d, bounce: 0.4 },
  lampSquareCeiling: { w: 0.12, h: 0.23, d: 0.12, edge: 600 },
  rugRectangle: { w: 1.57, h: 0.01, d: 0.92, edge: 200 },
  bookcaseClosedWide: { w: 0.8, h: 0.79, d: 0.25, edge: 600, wood: 0x6a4a30, back: 0.35 },
  books: { w: 0.15, h: 0.104, d: 0.0945, edge: 600 },
  // From the back of its frame, so without the handle on the far side.
  doorway: { low: { x: 0, y: 0, z: -0.0891 }, w: 0.486, h: 1.0095, d: 0.1013, edge: 300, back: 0.2 },
  lampWall: { low: { x: -0.1133, y: 0, z: 0 }, w: 0.2266, h: 0.0928, d: 0.1503, edge: 600 },
  // The window's frame alone: in the file it is in a piece of wall, and we have our own.
  wallWindow: { low: { x: 0.263, y: 0.343, z: -0.0696 }, w: 0.474, h: 0.7635, d: 0.0891, edge: 300, back: 0.4 },
};

const lowOf = ({ low, d }: Model): Vec3 => low ?? { x: 0, y: 0, z: -d };

export const urlOf = (name: ModelName): string => `/models/${name}.glb`;

// ── the places ───────────────────────────────────────────────────────────────

/** The middle of the piece's underside, and its turn about it. At 0 its front faces +z.
 *  `scale` is table units to a unit of the kit's along the piece's own width, height and
 *  depth: `SCALE` for all three, unless said. */
export interface Placement { model: ModelName; x: number; y: number; z: number; turn: number; scale?: Vec3 }
const EVEN: Vec3 = { x: SCALE, y: SCALE, z: SCALE };

const { floorY, ceilingY, minX, maxX, minZ, maxZ } = ROOM;
const MIDDLE = { x: CENTER.x, z: CENTER.y };
/** How far the middle of a bookcase is from the wall behind it. */
const CASE_OUT = MODELS.bookcaseClosedWide.d * SCALE / 2;
/** Two at the north wall and one in the middle of the south wall. */
const CASES: readonly Placement[] = [
  { model: 'bookcaseClosedWide', x: MIDDLE.x - 1400, y: floorY, z: minZ + CASE_OUT, turn: 0 },
  { model: 'bookcaseClosedWide', x: MIDDLE.x + 1400, y: floorY, z: minZ + CASE_OUT, turn: 0 },
  { model: 'bookcaseClosedWide', x: MIDDLE.x, y: floorY, z: maxZ - CASE_OUT, turn: Math.PI },
];
/** The tops of a bookcase's four boards, in the kit's units. */
const BOARDS = [0.07, 0.31, 0.55, 0.79] as const;
/** Which bookcase, which board, and how far to the right of its middle, seen from its front. */
const BOOKS: readonly [0 | 1 | 2, 0 | 1 | 2 | 3, number][] = [
  [0, 0, 560], [0, 1, -720], [0, 1, -250], [0, 2, 180], [0, 2, 650], [0, 3, -500],
  [1, 0, -650], [1, 0, -180], [1, 1, 500], [1, 2, -720], [1, 2, -250], [1, 2, 620],
  [2, 0, -560], [2, 0, 200], [2, 1, -90], [2, 1, 640], [2, 2, -690], [2, 2, -220], [2, 3, 480],
];

/** Half as deep as the kit has them, so that they do not stand far out of the wall. */
const FLAT: Vec3 = { x: SCALE, y: SCALE, z: SCALE / 2 };
/** The place of a piece with its back to the west or the east wall. */
const against = (wall: 'west' | 'east', model: ModelName, y: number, z: number, scale = EVEN): Placement => {
  const out = MODELS[model].d * scale.z / 2;
  return wall === 'west' ? { model, x: minX + out, y, z, turn: Math.PI / 2, scale }
    : { model, x: maxX - out, y, z, turn: -Math.PI / 2, scale };
};
const WALL_MIDDLE = (minZ + maxZ) / 2;
const DOOR = against('west', 'doorway', floorY, WALL_MIDDLE, FLAT);
/** How far the wall lamps are from the middle of the door, in its widths, and how high up
 *  their middles are, in its heights. */
const WALL_LAMP = { aside: 1.5, up: 0.72 } as const;
const WALL_LAMPS = [-1, 1].map(side => against(
  'west', 'lampWall',
  floorY + (WALL_LAMP.up * MODELS.doorway.h - MODELS.lampWall.h / 2) * SCALE,
  WALL_MIDDLE + side * WALL_LAMP.aside * MODELS.doorway.w * SCALE));
/** The underside of the window's frame: just over the wall's paneling, so that a standing
 *  eye is at its middle. */
const WINDOW_Y = 290;
const WINDOW = against('east', 'wallWindow', WINDOW_Y, WALL_MIDDLE, FLAT);

/** As large as the room's own table, in whose place it comes: its top under the felt and the
 *  rim around it, its feet on the floor. */
const TABLE: Placement = {
  model: 'tableCloth', ...MIDDLE, y: floorY, turn: 0,
  scale: {
    x: (WORLD.w + 2 * TABLE_BODY.rim) / MODELS.tableCloth.w,
    y: (TABLE_BODY.top - floorY) / MODELS.tableCloth.h,
    z: (WORLD.h + 2 * TABLE_BODY.rim) / MODELS.tableCloth.d,
  },
};

/** How far the middle of a chair is from the table's edge. */
const CHAIR_OUT = 260;
/** One at the middle of each mat's outer edge, facing the table. */
const CHAIRS = [0, 1, 2, 3].map((seat): Placement => {
  const { x, y, w } = seatQuadrantRect(seat), near = y >= MIDDLE.z;
  return {
    model: 'chair', x: x + w / 2, y: floorY, z: near ? WORLD.h + CHAIR_OUT : -CHAIR_OUT, turn: near ? Math.PI : 0,
  };
});

/** How far the rug reaches past the table's ends, and past its long sides. */
const RUG_OUT = { x: 940, z: 470 } as const;
const RUG: Placement = {
  model: 'rugRectangle', ...MIDDLE, y: floorY, turn: 0,
  scale: {
    x: (WORLD.w + 2 * RUG_OUT.x) / MODELS.rugRectangle.w,
    y: SCALE,
    z: (WORLD.h + 2 * RUG_OUT.z) / MODELS.rugRectangle.d,
  },
};

export const FURNITURE: readonly Placement[] = [
  TABLE,
  ...CHAIRS,
  { model: 'lampSquareCeiling', ...MIDDLE, y: ceilingY - MODELS.lampSquareCeiling.h * SCALE, turn: 0 },
  RUG,
  ...CASES,
  ...BOOKS.map(([at, board, along]): Placement => {
    const { x, z, turn } = CASES[at]!;
    return { model: 'books', x: x + along * Math.cos(turn), y: floorY + BOARDS[board] * SCALE, z, turn };
  }),
  DOOR, ...WALL_LAMPS, WINDOW,
];

/** The box around a piece where it stands, for quarter turns. */
export function boxOf({ model, x, y, z, turn, scale = EVEN }: Placement): { min: Vec3; max: Vec3 } {
  const { w, h, d } = MODELS[model];
  const across = Math.abs(Math.sin(turn)) > 0.5;
  const wide = w * scale.x / 2, deep = d * scale.z / 2;
  const halfW = across ? deep : wide, halfD = across ? wide : deep;
  return { min: { x: x - halfW, y, z: z - halfD }, max: { x: x + halfW, y: y + h * scale.y, z: z + halfD } };
}

// ── the light ────────────────────────────────────────────────────────────────

const LAMP_SHADE = 0xffdca4;
/** The window's glass, with the evening behind it. */
export const PANE = 0xbfd4ff;
/** Of the walls, and of what the kit's files give no name. */
export const PLASTER = 0x453f36;
/** Our colors, by the names the kit's files give their materials. */
const COLORS: Readonly<Record<string, number>> = {
  metal: 0x8a744e,
  metalDark: 0x3a3630,
  woodDark: 0x3f2b1c,
  _defaultMat: PLASTER,
  lamp: LAMP_SHADE,
  glass: PANE,
  carpet: 0x5c2623,
  carpetDarker: 0x43201f,
  carpetWhite: 0xb8ab90,
  plant: 0x35503c,
};
/** What `wood` is, and a name we do not know, when the model does not say. */
const WOOD = 0x6a4a30;
const GLOWS: readonly string[] = ['lamp', 'glass'];

/** A small light of a wall lamp's or the window's: for what is near it, and nothing past
 *  `radius`, which falls short of the table and of the ceiling. `strength` is 1 for the lamp
 *  over the table, on the floor below it. */
export interface LocalLight { at: Vec3; color: number; strength: number; radius: number }
/** How far out of the wall each shines from. */
const LIGHT_OUT = 450;
const WALL_LAMP_LIGHT = { color: LAMP_SHADE, strength: 1.2, radius: 1500 } as const;
const WINDOW_LIGHT = { color: PANE, strength: 1.4, radius: 1200 } as const;
const lightOf = (piece: Placement, x: number, light: Omit<LocalLight, 'at'>): LocalLight => {
  const { min, max } = boxOf(piece);
  return { at: { x, y: (min.y + max.y) / 2, z: (min.z + max.z) / 2 }, ...light };
};
export const LOCAL_LIGHTS: readonly LocalLight[] = [
  ...WALL_LAMPS.map(lamp => lightOf(lamp, minX + LIGHT_OUT, WALL_LAMP_LIGHT)),
  lightOf(WINDOW, maxX - LIGHT_OUT, WINDOW_LIGHT),
];

export type Rgb = readonly [number, number, number];
/** In linear light, which the colors of corners are in. */
export const linear = (color: number): Rgb => {
  const [r, g, b] = new Color(color).toRgbArray() as [number, number, number];
  return [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)];
};
export type Light = (at: Vec3, normal: Vec3) => Rgb;

/** The part of a model that has one color, in linear light. */
export interface Part {
  positions: Float32Array; normals: Float32Array; indices: ArrayLike<number>;
  color: Rgb;
  /** It gives light, as a lamp's shade and the window's glass do: the room's does not fall on it. */
  glows: boolean;
}

/** The sizes in `MODELS` are rounded by less than this. */
const ROUNDED = 1e-3;

/** The triangles that are wholly in the model's box. */
function within(name: ModelName, positions: Float32Array, indices: ArrayLike<number>): number[] {
  const { w, h, d } = MODELS[name], { x, y, z } = lowOf(MODELS[name]);
  const low = [x, y, z], high = [x + w, y + h, z + d];
  const inside = (i: number): boolean => [0, 1, 2].every(k =>
    positions[3 * i + k]! > low[k]! - ROUNDED && positions[3 * i + k]! < high[k]! + ROUNDED);
  const kept: number[] = [];
  for (let i = 0; i < indices.length; i += 3) {
    const corners = [indices[i]!, indices[i + 1]!, indices[i + 2]!];
    if (corners.every(inside)) kept.push(...corners);
  }
  return kept;
}

/** The window's blinds, which the kit has none of: slats across its glass, between the glass
 *  and the face of its frame. All in the kit's units, where the file's window is. */
const BLINDS = {
  count: 9, thick: 0.016,
  left: 0.3625, right: 0.6375, bottom: 0.4425, top: 1.007, back: -0.0225, front: -0.0145,
} as const;
function blinds(): Part {
  const { count, thick, left, right, bottom, top, back, front } = BLINDS;
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const pitch = (top - bottom) / count;
  for (let slat = 0; slat < count; slat++) {
    const y = bottom + (slat + 0.5) * pitch;
    const low = [left, y - thick / 2, back], high = [right, y + thick / 2, front];
    // Each side of the box: the axis it faces along, and the other two in the order that has
    // its corners run counterclockwise seen from outside.
    for (const axis of [0, 1, 2]) for (const out of [-1, 1]) {
      const u = (axis + (out > 0 ? 1 : 2)) % 3, v = (axis + (out > 0 ? 2 : 1)) % 3;
      const first = positions.length / 3;
      for (const [a, b] of [[0, 0], [1, 0], [1, 1], [0, 1]] as const) {
        const at = [0, 0, 0], normal = [0, 0, 0];
        at[axis] = (out > 0 ? high : low)[axis]!;
        at[u] = (a ? high : low)[u]!;
        at[v] = (b ? high : low)[v]!;
        normal[axis] = out;
        positions.push(...at);
        normals.push(...normal);
      }
      indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
    }
  }
  return {
    positions: new Float32Array(positions), normals: new Float32Array(normals), indices,
    color: linear(MODELS.wallWindow.wood ?? WOOD), glows: false,
  };
}

/** The model's parts, each where its nodes in the file put it, and the window's blinds. */
export function partsOf(source: Scene3DSource, name: ModelName): Part[] {
  const parts: Part[] = [];
  const model = new Model3D({ source });
  model.traverse(node => {
    if (!(node instanceof Mesh3D) || !node.geometry || !node.material) return;
    const { geometry, material: { label } } = node;
    const place = node.getGlobalTransform(), turn = new Matrix3().getNormalMatrix(place);
    const each = (data: Float32Array, move: (v: Vector3) => Vector3): Float32Array => {
      const moved = new Float32Array(data.length), v = new Vector3();
      for (let i = 0; i < data.length; i += 3) {
        const { x, y, z } = move(v.set(data[i]!, data[i + 1]!, data[i + 2]!));
        moved.set([x, y, z], i);
      }
      return moved;
    };
    const positions = each(getAttributeData(geometry, 'aPosition', 3), v => v.applyMatrix4(place));
    const { wood = WOOD, cloth } = MODELS[name];
    const ours = (label === 'carpet' ? cloth : undefined) ?? COLORS[label ?? ''] ?? wood;
    parts.push({
      positions, normals: each(getAttributeData(geometry, 'aNormal', 3), v => v.applyMatrix3(turn).normalize()),
      indices: within(name, positions, geometry.indices ?? [...Array(positions.length / 3).keys()]),
      color: linear(ours), glows: GLOWS.includes(label ?? ''),
    });
  });
  model.destroy({ children: true });
  if (name === 'wallWindow') parts.push(blinds());
  return parts;
}

/** A shade or the glass, a little different on each side so that its shape shows. */
function glow({ y, z }: Vec3): Rgb {
  const g = 0.7 + 0.2 * Math.abs(z) - 0.1 * y;
  return [g, g, g];
}

/** `reach` is how much of the light comes that far in. */
interface Corner { at: Vec3; normal: Vec3; reach: number }
const middle = (a: Vec3, b: Vec3): Vec3 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 });
const apart = ({ at: a }: Corner, { at: b }: Corner): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Halve the longest edge until none is too long. Two sides that share an edge cut it at
 *  the same places, so no gap opens between them. The kit's sides are flat: the corners of
 *  one all face the same way. */
function cut(a: Corner, b: Corner, c: Corner, edge: number, take: (corner: Corner) => void): void {
  const ab = apart(a, b), bc = apart(b, c), ca = apart(c, a);
  const longest = Math.max(ab, bc, ca);
  if (longest <= edge) { take(a); take(b); take(c); return; }
  if (longest > ab) { cut(b, c, a, edge, take); return; }   // until it is the first
  const half = { at: middle(a.at, b.at), normal: a.normal, reach: (a.reach + b.reach) / 2 };
  cut(a, half, c, edge, take);
  cut(half, b, c, edge, take);
}

/** How much a side is turned away from the middle of the table: 0 when it is not, up to 1. */
function awayFromTable({ x, z }: Vec3, normal: Vec3): number {
  const dx = x - MIDDLE.x, dz = z - MIDDLE.z;
  return Math.max(0, (normal.x * dx + normal.z * dz) / (Math.hypot(dx, dz) || 1));
}

/** A model in all its places as one list of triangles, with the light there in its colors. */
export function shaded(
  parts: readonly Part[], places: readonly Placement[], light: Light,
): { positions: Float32Array; colors: Float32Array } {
  const positions: number[] = [], colors: number[] = [];
  for (const { model, x, y, z, turn, scale = EVEN } of places) {
    const { w, h, d, edge, back = 1, bounce = 0 } = MODELS[model];
    const low = lowOf(MODELS[model]);
    const sin = Math.sin(turn), cos = Math.cos(turn);
    const turned = (px: number, py: number, pz: number): Vec3 => ({ x: px * cos + pz * sin, y: py, z: pz * cos - px * sin });
    for (const { positions: p, normals: n, indices, color, glows } of parts) {
      const corner = (i: number): Corner => {
        const px = p[3 * i]! - low.x, py = p[3 * i + 1]! - low.y, pz = p[3 * i + 2]! - low.z;
        const at = turned((px - w / 2) * scale.x, py * scale.y, (pz - d / 2) * scale.z);
        // Where the piece is stretched its sides lean the other way.
        const nx = n[3 * i]! / scale.x, ny = n[3 * i + 1]! / scale.y, nz = n[3 * i + 2]! / scale.z;
        const long = Math.hypot(nx, ny, nz);
        return {
          at: { x: at.x + x, y: at.y + y, z: at.z + z },
          normal: turned(nx / long, ny / long, nz / long),
          reach: back + (1 - back) * pz / d,
        };
      };
      const take = ({ at, normal, reach }: Corner): void => {
        const [r, g, b] = glows ? glow(normal) : light(at, normal);
        positions.push(at.x, at.y, at.z);
        const more = glows ? 0 : bounce * awayFromTable(at, normal) * (at.y - y) / (h * scale.y);
        const part = glows ? 1 : reach;
        colors.push(color[0] * (r + more) * part, color[1] * (g + more) * part, color[2] * (b + more) * part, 1);
      };
      for (let i = 0; i < indices.length; i += 3) {
        cut(corner(indices[i]!), corner(indices[i + 1]!), corner(indices[i + 2]!), edge, take);
      }
    }
  }
  return { positions: new Float32Array(positions), colors: new Float32Array(colors) };
}

// ── loading ──────────────────────────────────────────────────────────────────

export interface ModelFiles {
  load(url: string): Promise<Scene3DSource>;
  /** To be called once for each load that came through. */
  unload(url: string): Promise<void>;
}

/** Two tables can want the same file, as when a player leaves one game for the next while it
 *  loads, and Pixi has it only once: so the last of them to let go frees it. */
export function sharedFiles(assets: ModelFiles): ModelFiles {
  const users = new Map<string, number>();
  const add = (url: string, by: number): number => {
    const now = (users.get(url) ?? 0) + by;
    users.set(url, now);
    return now;
  };
  return {
    load: async url => {
      add(url, 1);
      try {
        return await assets.load(url);
      } catch (err) {
        add(url, -1);
        throw err;
      }
    },
    unload: async url => { if (add(url, -1) === 0) await assets.unload(url); },
  };
}

export const modelFiles: ModelFiles = sharedFiles({
  load: url => Assets.load<Scene3DSource>(url),
  unload: url => Assets.unload(url),
});

/** How long the table is not at rest for the sake of a model: longer than a slow line takes,
 *  and far less than the e2e's patience. */
export const MODELS_WAIT_MS = 15_000;

export class RoomModels {
  /** All are in, or have failed. It never rejects. */
  readonly ready: Promise<void>;
  private settled = false;
  private readonly asked: number;
  private readonly material = new FlatMaterial({ vertexColors: true });
  private readonly shapes: Geometry3D[] = [];
  private readonly loaded: string[] = [];
  private gone = false;

  /** `parent` destroys the meshes. `now` is the time in ms, from any start. `arrived` is told
   *  of each model as soon as it stands in the room. */
  constructor(
    private readonly parent: Container3D, private readonly files: ModelFiles, private readonly light: Light,
    private readonly now: () => number, private readonly arrived: (name: ModelName) => void,
  ) {
    this.asked = now();
    const names = Object.keys(MODELS) as ModelName[];
    this.ready = Promise.all(names.map(name => this.bring(name))).then(() => { this.settled = true; });
  }

  /** Some are still on their way, and not for too long. One that is late is still added. */
  get loading(): boolean { return !this.settled && this.now() - this.asked < MODELS_WAIT_MS; }

  private async bring(name: ModelName): Promise<void> {
    const url = urlOf(name);
    try {
      const source = await this.files.load(url);
      if (this.gone) { this.letGo(url); return; }
      this.loaded.push(url);
      const geometry = new Geometry3D(shaded(partsOf(source, name), FURNITURE.filter(p => p.model === name), this.light));
      this.shapes.push(geometry);
      new Mesh3D({ label: name, geometry, material: this.material, parent: this.parent });
      this.arrived(name);
    } catch (err) {
      if (!this.gone) console.warn(`[3d] could not load the room's ${name}, leaving it out`, err);
    }
  }

  private letGo(url: string): void {
    this.files.unload(url).catch((err: unknown) => console.warn(`[3d] could not free ${url}`, err));
  }

  /** After `parent`. */
  destroy(): void {
    this.gone = true;
    this.material.destroy();
    for (const shape of this.shapes) shape.destroy(true);
    for (const url of this.loaded) this.letGo(url);
  }
}
