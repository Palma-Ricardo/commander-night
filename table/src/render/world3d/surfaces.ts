// The tiles the 3D table is made of. The felt lies in one plane, and the furniture in it:
// its shapes and its text, which reads from its own seat's side of the table. Only the badges of cards
// stand up to the camera (`standTile`). The painter's order (`ORDER`, through
// `renderOrder`) decides what covers what, not depth: blended surfaces write none.

import { FlatMaterial, Mesh3D, PlaneGeometry, Quaternion, type Container3D } from '@pixi/3d';
import { CanvasSource, CanvasTextGenerator, Texture, type Text } from 'pixi.js';
import { basis, focalOf, projectFace, rayThrough, type CameraPose } from '../../camera/pose';
import type { Point, Rect, Size } from '../../layout/types';
import type { FurnitureShape } from '../../scene/furniture';
import { FurnitureLabels, type HalfTurn, type KeyedLabelSpec } from '../../scene/FurnitureLabels';
import type { Projector } from '../../scene/interaction';
import { CPU_CANVAS } from '../canvas2d';
import { FREE_TREE } from '../free';

/** Where each layer starts in the painter's order. */
export const ORDER = { felt: 0, furniture: 100, cards: 1000, placards: 100000 } as const;

export const FLAT = { x: -Math.PI / 2, y: 0, z: 0 };   // a PlaneGeometry stands up: lay it down

/** How far above the felt an upright tile's lowest edge stays at a free pose, so that the
 *  table never cuts it. */
export const CLEAR = 1;

/** Where a shape's rect lies on the table: its center and its extent. */
export function shapeTransform(
  shape: FurnitureShape,
): { x: number; z: number; w: number; d: number; renderOrder: number } {
  const { x, y, w, h } = shape.rect;
  return { x: x + w / 2, z: y + h / 2, w, d: h, renderOrder: ORDER.furniture };
}

/** The outline of a rect as four strips centered on its edge. They do not overlap, so a
 *  translucent stroke is even all the way around. */
export function strokeStrips({ x, y, w, h }: Rect, width: number): [Rect, Rect, Rect, Rect] {
  const half = width / 2;
  return [
    { x: x - half, y: y - half, w: w + width, h: width },
    { x: x - half, y: y + h - half, w: w + width, h: width },
    { x: x - half, y: y + half, w: width, h: h - width },
    { x: x + w - half, y: y + half, w: width, h: h - width },
  ];
}

const middleOf = ({ x, y, w, h }: Rect): Point => ({ x: x + w / 2, y: y + h / 2 });

/** Where a label's image lies, as Pixi places a `Text`'s: `origin` (0–1 on each axis) of
 *  the text sits on `anchor`, and the image's padding is outside the text. */
export function labelRect(anchor: Point, origin: Point, image: Size, padding: number): Rect {
  return {
    x: anchor.x - padding - origin.x * (image.w - 2 * padding),
    y: anchor.y - padding - origin.y * (image.h - 2 * padding),
    w: image.w,
    h: image.h,
  };
}

// Text drawn at 4 to 8 px loses its shape to the font rasterizer's own pixel fitting. So
// below its full size it is drawn this much larger and reduced, which keeps the shapes but
// thins the strokes; a second, fainter pass makes up for that. Chosen by eye.
const REDUCE = 4;
const SECOND_PASS = 0.5;

/** A label's image at `resolution` device px per text px, rastered by Pixi's `Text`. Its
 *  own canvas is shared and wiped after each upload; this one is kept, so the texture can
 *  always be uploaded again. The caller owns it. */
export function rasterLabel(text: Text, resolution: number): Texture {
  const reduce = resolution < 1 ? REDUCE : 1;
  const { canvasAndContext, frame } = CanvasTextGenerator.getCanvasAndContext({
    text: text.text, style: text.style, resolution: resolution * reduce,
  });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(frame.width / reduce);
  canvas.height = Math.ceil(frame.height / reduce);
  const ctx = canvas.getContext('2d', CPU_CANVAS);
  if (ctx === null) throw new Error('no 2d context');
  ctx.imageSmoothingQuality = 'high';
  const { width: w, height: h } = frame;
  for (const alpha of reduce === 1 ? [1] : [1, SECOND_PASS]) {
    ctx.globalAlpha = alpha;
    ctx.drawImage(canvasAndContext.canvas as HTMLCanvasElement, 0, 0, w, h, 0, 0, w / reduce, h / reduce);
  }
  CanvasTextGenerator.returnCanvasAndContext(canvasAndContext);
  // Sized in device px. Given `resolution`, which is any fraction here, the source would
  // round its way to another size, resize the canvas to that and so wipe it.
  return new Texture({ source: new CanvasSource({ resource: canvas }) });
}

/** The camera as standing tiles need it. */
export interface UprightView extends Projector {
  toWorld(screen: Point): Point | undefined;
  /** The preset's lean, in radians. */
  readonly tilt: number;
  /** The free camera's, which then replaces the preset. */
  readonly pose: CameraPose | undefined;
  readonly viewport: Size;
  /** `scaleAt` as the preset has it, whatever the pose. */
  presetScaleAt(p: Point): number;
  /** Device px per screen px. */
  readonly resolution: number;
}

/** The camera's own turn: about the vertical, then up or down. Euler angles here go the
 *  other way round, so they cannot say it. */
export function cameraTurn({ yaw, pitch }: CameraPose): Quaternion {
  return new Quaternion().setFromAxisAngle({ x: 0, y: 1, z: 0 }, yaw)
    .multiply(new Quaternion().setFromAxisAngle({ x: 1, y: 0, z: 0 }, pitch));
}

/** Stand a tile up square to the camera, `size` screen px large around `center` on the
 *  screen. A tile parallel to the picture plane is drawn at one scale all over, so it can
 *  stand anywhere on the ray through `center`. At a preset that is on the table; at a pose, as deep as a table point drawn at `scale`, or nearer. */
export function standTile(tile: Mesh3D, center: Point, size: Size, scale: number, view: UprightView): void {
  tile.visible = true;
  if (view.pose !== undefined) {
    standAtPose(tile, center, size, scale, view.pose, view.viewport);
    return;
  }
  const at = view.toWorld(center)!;   // a preset sees the table's plane everywhere
  const there = view.scaleAt(at);
  tile.position.set(at.x, 0, at.y);
  tile.rotation = { x: view.tilt - Math.PI / 2, y: 0, z: 0 };   // `set` misses a `quaternion` put before
  tile.scale.set(size.w / there, size.h / there, 1);
}

function standAtPose(
  tile: Mesh3D, center: Point, size: Size, scale: number, pose: CameraPose, viewport: Size,
): void {
  const { eye } = pose;
  const ray = rayThrough(pose, viewport, center);
  const focal = focalOf(pose, viewport);
  let depth = focal / scale;
  // Slid toward the eye, shrinking to cover the same pixels, until the lowest edge is
  // clear of the table.
  const drop = basis(pose).up.y * size.h / 2 / scale;
  const fall = drop - depth * ray.y;   // from the eye down to that edge
  if (eye.y > CLEAR && fall > eye.y - CLEAR) depth *= (eye.y - CLEAR) / fall;
  tile.position.set(eye.x + depth * ray.x, eye.y + depth * ray.y, eye.z + depth * ray.z);
  tile.quaternion = cameraTurn(pose);
  tile.scale.set(size.w * depth / focal, size.h * depth / focal, 1);
}

/** One picture or color lying on the table. Every tile shares the unit `geometry`. */
export function layTile(
  parent: Container3D, geometry: PlaneGeometry, material: FlatMaterial, rect: Rect, renderOrder: number,
): Mesh3D {
  const tile = new Mesh3D({ geometry, material, rotation: FLAT, parent });
  placeTile(tile, rect, renderOrder);
  return tile;
}

// Text on the table is seen at a slant and between pixels. Drawn at its size on the screen
// it blurs; twice as large, "Marta" can be read at the whole-table view. Mipmaps blur it
// again. Chosen by eye.
const FINE = 2;

/** At a pose the eye can be next to a label or a badge. It is drawn at most this many times
 *  as fine as the preset would have it, */
export const RASTER_MAX_RATIO = 4;
/** and no label's image is longer than this many px. */
const RASTER_MAX_SIDE = 2048;
/** An image this near the resolution it should have, as a part of that, is left as it is at
 *  a pose, where the size on the screen changes with every step. */
const RASTER_SLACK = 0.05;

/** Whether an image drawn at `have` will do where `want` is right. */
export function sharpEnough(have: number, want: number, pose: CameraPose | undefined): boolean {
  return have === want || (pose !== undefined && Math.abs(have / want - 1) <= RASTER_SLACK);
}

/** An image that is no longer right for the size it has on the screen. */
export interface SoftImage {
  /** Where it is on the screen. */
  at: Point;
  /** Make it again. */
  raster(): void;
}

/** Whether any of a rect on the table is in the window. */
export function inWindow({ x, y, w, h }: Rect, pose: CameraPose, viewport: Size): boolean {
  const seen = projectFace(pose, viewport, [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]
    .map(([px, py]) => ({ x: px!, y: 0, z: py! })));
  if (seen.length === 0) return false;
  const xs = seen.map(p => p.x), ys = seen.map(p => p.y);
  return Math.max(...xs) > 0 && Math.min(...xs) < viewport.w && Math.max(...ys) > 0 && Math.min(...ys) < viewport.h;
}

const across = (p: Point, about: Point): Point => ({ x: 2 * about.x - p.x, y: 2 * about.y - p.y });

/** Where a rect is once turned half around. */
function turnedRect(rect: Rect, turned: HalfTurn | undefined): Rect {
  if (turned?.about === undefined) return rect;
  const { x, y } = across({ x: rect.x + rect.w, y: rect.y + rect.h }, turned.about);
  return { ...rect, x, y };
}

function placeTile(tile: Mesh3D, rect: Rect, renderOrder: number): void {
  const t = shapeTransform({ rect });
  tile.position.set(t.x, 0, t.z);
  tile.scale.set(t.w, t.d, 1);
  tile.renderOrder = renderOrder;
}

interface Label { tile: Mesh3D; material: FlatMaterial; texture: Texture; resolution: number; styleKey: string }

/** The furniture on one side of the cards: its shapes, with its labels over them. */
export class SurfaceLayer {
  private shapes: readonly FurnitureShape[] = [];
  // Reused from one drawing to the next; those past the last one needed are hidden.
  private readonly tiles: Mesh3D[] = [];
  /** By color and opacity: the palette is small, so these are kept. */
  private readonly paints = new Map<string, FlatMaterial>();
  // The 2D table's own labels, never shown: they fit the names and say when a text has
  // to be rastered again.
  private readonly texts = new FurnitureLabels();
  private specs: readonly { spec: KeyedLabelSpec; node: Text }[] = [];
  private readonly labels = new Map<Text, Label>();

  /** `base` is where the layer starts in the painter's order. */
  constructor(
    private readonly parent: Container3D,
    private readonly geometry: PlaneGeometry,
    private readonly raster: (text: Text, resolution: number) => Texture,
    private readonly base: number,
    private readonly depthTest: boolean,
  ) {}

  /** Shown by the next `draw`; what is no longer named goes at once. */
  set(shapes: readonly FurnitureShape[], labels: readonly KeyedLabelSpec[]): void {
    this.shapes = shapes;
    this.texts.begin();
    this.specs = labels.map(spec => ({ spec, node: this.texts.put(spec.key, spec).node }));
    this.texts.end();

    const kept = new Set(this.specs.map(n => n.node));
    for (const [node, label] of this.labels) {
      if (kept.has(node)) continue;
      label.tile.destroy();
      label.material.destroy();
      label.texture.destroy(true);
      this.labels.delete(node);
    }
  }

  /** Draw it all for the camera `view` stands for. A label is rastered when its text is
   *  new; for a new size its image is stretched, until `soft` names it. */
  draw(view: UprightView): void {
    this.drawShapes(view);
    for (const { spec, node } of this.specs) this.drawLabel(spec, node, view, false);
  }

  /** The labels whose image is no longer right for their size. At a pose, only those in
   *  the window; at a preset all, so that a view at rest is the same however it came about. */
  soft(view: UprightView): SoftImage[] {
    return this.specs.flatMap(({ spec, node }) => {
      const label = this.labels.get(node);
      const { at, shown, resolution, seen } = this.aim(spec, node, view);
      if (label === undefined || !shown || sharpEnough(label.resolution, resolution, view.pose) || !seen()) return [];
      return [{ at: view.toScreen(at), raster: () => this.drawLabel(spec, node, view, true) }];
    });
  }

  /** Where a label is, whether it is shown there, at what resolution its image is right,
   *  and whether the window shows any of it. */
  private aim(spec: KeyedLabelSpec, node: Text, view: UprightView) {
    const { anchor, ax, ay, turned } = spec;
    const at = turned?.about === undefined ? anchor : across(anchor, turned.about);
    const scale = view.scaleAt(at);   // screen px per text px; 0 behind the eye
    const { pose, viewport } = view;
    const { padding } = node.style;
    const place = (image: Size): Rect => turnedRect(labelRect(anchor, { x: ax, y: ay }, image, padding), turned);
    const own = (): Size => ({ w: node.bounds.width + 2 * padding, h: node.bounds.height + 2 * padding });
    let resolution = FINE * scale * view.resolution;
    if (pose !== undefined) {
      const { w, h } = own();
      resolution = Math.min(resolution, RASTER_MAX_RATIO * FINE * view.presetScaleAt(at) * view.resolution,
        RASTER_MAX_SIDE / Math.ceil(Math.max(w, h)));
    }
    const seen = (): boolean => pose === undefined || inWindow(place(own()), pose, viewport);
    return { at, shown: node.visible && scale > 0, resolution, place, seen };
  }

  private drawLabel(spec: KeyedLabelSpec, node: Text, view: UprightView, sharp: boolean): void {
    let label = this.labels.get(node);
    const { shown, resolution, place, seen } = this.aim(spec, node, view);
    if (label !== undefined) label.tile.visible = shown;
    if (!shown) return;
    if (label === undefined) {
      const texture = this.raster(node, resolution);
      const material = this.material({ baseColorTexture: texture });
      const tile = new Mesh3D({ geometry: this.geometry, material, rotation: FLAT, parent: this.parent });
      label = { tile, material, texture, resolution, styleKey: node.styleKey };
      this.labels.set(node, label);
    } else if ((label.styleKey !== node.styleKey || (sharp && label.resolution !== resolution)) && seen()) {
      // Off the screen it keeps the image it has, even an old text's, until it is back.
      const old = label.texture;
      label.texture = this.raster(node, resolution);
      label.material.textures.baseColor = label.texture;
      label.resolution = resolution;
      label.styleKey = node.styleKey;
      old.destroy(true);
    }
    const { tile, texture } = label;
    // Labels never cover one another, so they share a place: over every shape.
    const order = this.base + 2 * this.shapes.length;
    const image = { w: texture.width / label.resolution, h: texture.height / label.resolution };
    placeTile(tile, place(image), order);
    tile.rotation.set(FLAT.x, 0, spec.turned === undefined ? 0 : Math.PI);
  }

  /** The shapes are painted on the table, so a line narrows with distance, but never
   *  below one pixel. */
  private drawShapes(view: Projector): void {
    let used = 0;
    const lay = (rect: Rect, { color, alpha }: { color: number; alpha: number }, order: number): void => {
      const paint = this.paint(color, alpha);
      const tile = this.tiles[used++];
      if (tile === undefined) {
        this.tiles.push(layTile(this.parent, this.geometry, paint, rect, order));
        return;
      }
      tile.visible = true;
      if (tile.material !== paint) tile.material = paint;
      placeTile(tile, rect, order);
    };
    this.shapes.forEach(({ rect: own, fill, stroke, turned }, i) => {
      const rect = turnedRect(own, turned);
      if (fill !== undefined) lay(rect, fill, this.base + 2 * i);
      if (stroke === undefined) return;
      // A shape can reach in front of the eye though its middle does not.
      const scale = view.scaleAt(middleOf(rect));
      const width = scale > 0 ? Math.max(stroke.width, 1 / scale) : stroke.width;
      for (const strip of strokeStrips(rect, width)) lay(strip, stroke, this.base + 2 * i + 1);
    });
    for (const tile of this.tiles.slice(used)) tile.visible = false;
  }

  private paint(color: number, alpha: number): FlatMaterial {
    const key = `${color}:${alpha}`;
    let paint = this.paints.get(key);
    if (paint === undefined) this.paints.set(key, paint = this.material({ baseColor: color, alpha }));
    return paint;
  }

  private material(options: ConstructorParameters<typeof FlatMaterial>[0]): FlatMaterial {
    const material = new FlatMaterial({ ...options, alphaMode: 'blend' });
    material.state.depthTest = this.depthTest;
    return material;
  }

  /** The tiles themselves go with the view they are in, before this. */
  destroy(): void {
    for (const paint of this.paints.values()) paint.destroy();
    for (const { material, texture } of this.labels.values()) {
      material.destroy();
      texture.destroy(true);
    }
    this.texts.view.destroy(FREE_TREE);
  }
}
