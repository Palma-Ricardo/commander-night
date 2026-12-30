// The furniture of the room around the 3D table: chairs, the lamp, a rug and bookcases, from
// Kenney's Furniture Kit (public/models/). The kit's materials take no light, and the room
// has none (see room.ts): so each model is made over into one mesh of our own, for all the
// places it stands in, with our colors and the room's light in its corners.
//
// It arrives after the room, and the table never waits for it.

import {
  FlatMaterial, Geometry3D, getAttributeData, Mesh3D, Model3D, srgbToLinear, type Container3D, type Scene3DSource,
} from '@pixi/3d';
import { Assets, Color } from 'pixi.js';
import type { Vec3 } from '../../camera/pose';
import { WORLD } from '../../layout/world';
import { ROOM } from './room-bounds';

/** Table units to a unit of the kit's. */
export const SCALE = 2800;

export type ModelName = 'chair' | 'lampSquareCeiling' | 'rugRectangle' | 'bookcaseClosedWide' | 'books';

/** How large a file's model is, in the kit's units. It stands on 0, with its left far
 *  corner at (0, -d). */
interface Model {
  w: number; h: number; d: number;
  /** No side of it gets an edge longer than this, in table units, so that light has corners
   *  to fall on: short where the table's shadow ends. */
  edge: number;
  wood?: number;
  /** How much of the light reaches its back, when only its front is open. All, unless said. */
  back?: number;
  /** Light from the walls on the sides turned away from the table, at the top of the piece.
   *  Toward its foot there is less, so that they are not one flat dark slab. No standard view
   *  shows those sides. None, unless said. */
  bounce?: number;
}
/** The chairs stand right under the lamp, beside the felt: wood as light as the bookcases'
 *  would outshine it. */
export const MODELS: Readonly<Record<ModelName, Model>> = {
  chair: { w: 0.2, h: 0.47, d: 0.2, edge: 200, wood: 0x422d1d, bounce: 0.4 },
  lampSquareCeiling: { w: 0.12, h: 0.23, d: 0.12, edge: 600 },
  rugRectangle: { w: 1.57, h: 0.01, d: 0.92, edge: 200 },
  bookcaseClosedWide: { w: 0.8, h: 0.79, d: 0.25, edge: 600, wood: 0x6a4a30, back: 0.35 },
  books: { w: 0.15, h: 0.104, d: 0.0945, edge: 600 },
};

export const urlOf = (name: ModelName): string => `/models/${name}.glb`;

// ── the places ───────────────────────────────────────────────────────────────

/** The middle of the piece's underside, and its turn about it. At 0 its front faces +z. */
export interface Placement { model: ModelName; x: number; y: number; z: number; turn: number }

const { floorY, ceilingY, minZ } = ROOM;
const MIDDLE = { x: WORLD.w / 2, z: WORLD.h / 2 };
const CASE_Z = minZ + MODELS.bookcaseClosedWide.d * SCALE / 2;
const CASES = [MIDDLE.x - 1400, MIDDLE.x + 1400] as const;
/** The tops of a bookcase's four boards, in the kit's units. */
const BOARDS = [0.07, 0.31, 0.55, 0.79] as const;
/** Which bookcase, which board, and how far from its middle. */
const BOOKS: readonly [0 | 1, 0 | 1 | 2 | 3, number][] = [
  [0, 0, 560], [0, 1, -720], [0, 1, -250], [0, 2, 180], [0, 2, 650], [0, 3, -500],
  [1, 0, -650], [1, 0, -180], [1, 1, 500], [1, 2, -720], [1, 2, -250], [1, 2, 620],
];

export const FURNITURE: readonly Placement[] = [
  ...[1896, -260].flatMap(z => [629, 1887].map((x): Placement =>
    ({ model: 'chair', x, y: floorY, z, turn: z > MIDDLE.z ? Math.PI : 0 }))),
  { model: 'lampSquareCeiling', ...MIDDLE, y: ceilingY - MODELS.lampSquareCeiling.h * SCALE, turn: 0 },
  { model: 'rugRectangle', ...MIDDLE, y: floorY, turn: 0 },
  ...CASES.map((x): Placement => ({ model: 'bookcaseClosedWide', x, y: floorY, z: CASE_Z, turn: 0 })),
  ...BOOKS.map(([at, board, along]): Placement =>
    ({ model: 'books', x: CASES[at] + along, y: floorY + BOARDS[board] * SCALE, z: CASE_Z, turn: 0 })),
];

/** The box around a piece where it stands, for quarter turns. */
export function boxOf({ model, x, y, z, turn }: Placement): { min: Vec3; max: Vec3 } {
  const { w, h, d } = MODELS[model];
  const across = Math.abs(Math.sin(turn)) > 0.5;
  const halfW = (across ? d : w) * SCALE / 2, halfD = (across ? w : d) * SCALE / 2;
  return { min: { x: x - halfW, y, z: z - halfD }, max: { x: x + halfW, y: y + h * SCALE, z: z + halfD } };
}

// ── the light ────────────────────────────────────────────────────────────────

/** Our colors, by the names the kit's files give their materials. */
const COLORS: Readonly<Record<string, number>> = {
  metal: 0x8a744e,
  lamp: 0xffdca4,
  carpet: 0x5c2623,
  carpetDarker: 0x43201f,
  carpetWhite: 0xb8ab90,
  plant: 0x35503c,
};
/** What `wood` is, and a name we do not know, when the model does not say. */
const WOOD = 0x6a4a30;
const GLOWS = 'lamp';

type Rgb = readonly [number, number, number];
export type Light = (at: Vec3, normal: Vec3) => Rgb;

/** The part of a model that has one color, in linear light. */
export interface Part {
  positions: Float32Array; normals: Float32Array; indices: ArrayLike<number>;
  color: Rgb;
  /** It gives the light: the lamp's own does not fall on it. */
  glows: boolean;
}

/** The kit's files have a single node, at the origin: so its own place is left out. */
export function partsOf(source: Scene3DSource, name: ModelName): Part[] {
  const parts: Part[] = [];
  const model = new Model3D({ source });
  model.traverse(node => {
    if (!(node instanceof Mesh3D) || !node.geometry || !node.material) return;
    const { geometry, material: { label } } = node;
    const positions = getAttributeData(geometry, 'aPosition', 3);
    const [r, g, b] = new Color(COLORS[label ?? ''] ?? MODELS[name].wood ?? WOOD).toRgbArray() as [number, number, number];
    parts.push({
      positions, normals: getAttributeData(geometry, 'aNormal', 3),
      indices: geometry.indices ?? [...Array(positions.length / 3).keys()],
      color: [srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)], glows: label === GLOWS,
    });
  });
  model.destroy({ children: true });
  return parts;
}

/** The shade, a little different on each side so that its shape shows. */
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
  for (const { model, x, y, z, turn } of places) {
    const { w, h, d, edge, back = 1, bounce = 0 } = MODELS[model];
    const sin = Math.sin(turn), cos = Math.cos(turn);
    const turned = (px: number, py: number, pz: number): Vec3 => ({ x: px * cos + pz * sin, y: py, z: pz * cos - px * sin });
    for (const { positions: p, normals: n, indices, color, glows } of parts) {
      const corner = (i: number): Corner => {
        const at = turned((p[3 * i]! - w / 2) * SCALE, p[3 * i + 1]! * SCALE, (p[3 * i + 2]! + d / 2) * SCALE);
        return {
          at: { x: at.x + x, y: at.y + y, z: at.z + z },
          normal: turned(n[3 * i]!, n[3 * i + 1]!, n[3 * i + 2]!),
          reach: 1 + (1 - back) * p[3 * i + 2]! / d,
        };
      };
      const take = ({ at, normal, reach }: Corner): void => {
        const [r, g, b] = glows ? glow(normal) : light(at, normal);
        positions.push(at.x, at.y, at.z);
        const more = glows ? 0 : bounce * awayFromTable(at, normal) * (at.y - y) / (h * SCALE);
        colors.push(color[0] * (r + more) * reach, color[1] * (g + more) * reach, color[2] * (b + more) * reach, 1);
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

  /** `parent` destroys the meshes. `now` is the time in ms, from any start. */
  constructor(
    private readonly parent: Container3D, private readonly files: ModelFiles, private readonly light: Light,
    private readonly now: () => number,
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
