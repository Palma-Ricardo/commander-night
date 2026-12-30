// The tiles the 3D table is made of. The felt and the furniture's shapes lie in the
// felt's plane; text stands on it, square to the camera, so it is as easy to read as on
// the 2D table. The painter's order (`ORDER`, through `renderOrder`) decides what covers
// what, not depth: blended surfaces write none.

import { FlatMaterial, Mesh3D, PlaneGeometry, Quaternion, type Container3D } from '@pixi/3d';
import { CanvasSource, CanvasTextGenerator, Texture, type Text } from 'pixi.js';
import { basis, focalOf, rayThrough, type CameraPose } from '../../camera/pose';
import type { Point, Rect, Size } from '../../layout/types';
import type { FurnitureShape } from '../../scene/furniture';
import { FurnitureLabels, type KeyedLabelSpec } from '../../scene/FurnitureLabels';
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
 *  screen, clockwise by `rotation`. A tile parallel to the picture plane is drawn at one
 *  scale all over, so it can stand anywhere on the ray through `center`. At a preset that
 *  is on the table; at a pose, as deep as a table point drawn at `scale`, or nearer. */
export function standTile(
  tile: Mesh3D, center: Point, size: Size, scale: number, view: UprightView, rotation = 0,
): void {
  tile.visible = true;
  if (view.pose !== undefined) {
    standAtPose(tile, center, size, scale, view.pose, view.viewport, rotation);
    return;
  }
  const at = view.toWorld(center)!;   // a preset sees the table's plane everywhere
  const there = view.scaleAt(at);
  tile.position.set(at.x, 0, at.y);
  tile.rotation = { x: view.tilt - Math.PI / 2, y: 0, z: -rotation };
  tile.scale.set(size.w / there, size.h / there, 1);
}

function standAtPose(
  tile: Mesh3D, center: Point, size: Size, scale: number, pose: CameraPose, viewport: Size, rotation: number,
): void {
  const { eye } = pose;
  const ray = rayThrough(pose, viewport, center);
  const focal = focalOf(pose, viewport);
  let depth = focal / scale;
  // Slid toward the eye, shrinking to cover the same pixels, until the lowest corner is
  // clear of the table. The camera's right is level, so only its up counts.
  const drop = basis(pose).up.y * (size.h * Math.abs(Math.cos(rotation)) + size.w * Math.abs(Math.sin(rotation))) / 2 / scale;
  const fall = drop - depth * ray.y;   // from the eye down to that corner
  if (eye.y > CLEAR && fall > eye.y - CLEAR) depth *= (eye.y - CLEAR) / fall;
  tile.position.set(eye.x + depth * ray.x, eye.y + depth * ray.y, eye.z + depth * ray.z);
  tile.quaternion = cameraTurn(pose).multiply(new Quaternion().setFromAxisAngle({ x: 0, y: 0, z: 1 }, -rotation));
  tile.scale.set(size.w * depth / focal, size.h * depth / focal, 1);
}

/** Where a label's text origin is on the screen, and at what scale (screen px per table
 *  unit; 0 behind the eye). At a pose the flat plate under it may be seen from any side,
 *  so a plate's label goes by its place on the upright plate, and a lone one is centered
 *  on its anchor. */
function labelPlace(
  { anchor, ax, ay, group }: KeyedLabelSpec, view: UprightView,
): { at: Point; scale: number; origin: Point } {
  const origin = { x: ax, y: ay };
  if (view.pose === undefined) return { at: view.toScreen(anchor), scale: view.scaleAt(anchor), origin };
  if (group === undefined) return { at: view.toScreen(anchor), scale: view.scaleAt(anchor), origin: { x: 0.5, y: 0.5 } };
  return { at: onPlate(anchor, group.pivot, view), scale: view.scaleAt(group.pivot), origin };
}

/** The screen point of a plate's point, the plate standing upright about its `pivot`. */
function onPlate(p: Point, pivot: Point, view: Projector): Point {
  const at = view.toScreen(pivot);
  const scale = view.scaleAt(pivot);
  return { x: at.x + (p.x - pivot.x) * scale, y: at.y + (p.y - pivot.y) * scale };
}

/** One picture or color lying on the table. Every tile shares the unit `geometry`. */
export function layTile(
  parent: Container3D, geometry: PlaneGeometry, material: FlatMaterial, rect: Rect, renderOrder: number,
): Mesh3D {
  const tile = new Mesh3D({ geometry, material, rotation: FLAT, parent });
  placeTile(tile, rect, renderOrder);
  return tile;
}

function placeTile(tile: Mesh3D, rect: Rect, renderOrder: number): void {
  const t = shapeTransform({ rect });
  tile.position.set(t.x, 0, t.z);
  tile.rotation = FLAT;   // it may have stood up last time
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

  /** Draw it all for the camera `view` stands for. At rest (`sharp`) every label is
   *  rastered at the size it has on the screen and put on whole pixels; while the camera
   *  moves, the images it has are stretched. */
  draw(view: UprightView, sharp: boolean): void {
    const places = this.placesFor(view);
    this.drawShapes(view, places.shapes);
    for (const { spec, node } of this.specs) {
      this.drawLabel(spec, node, view, sharp, places.plates.get(spec.group?.key ?? '') ?? places.labels);
    }
  }

  /** The place in the painter's order of each shape's fill (its stroke comes next), and of
   *  the labels, which never cover one another and so share one: over every shape. At a
   *  pose the plates stand up and may cover one another, so there each takes its shapes and
   *  labels in a run of its own (`plates` has its labels' place), the farthest first. */
  private placesFor(view: UprightView): { shapes: number[]; labels: number; plates: Map<string, number> } {
    const shapes = this.shapes.map((_, i) => this.base + 2 * i);
    const labels = this.base + 2 * this.shapes.length;
    const plates = new Map<string, number>();
    if (view.pose === undefined) return { shapes, labels, plates };
    const groups = new Map<string, number>();   // to its scale, which falls with distance
    for (const { group } of [...this.shapes, ...this.specs.map(n => n.spec)]) {
      if (group !== undefined && !groups.has(group.key)) groups.set(group.key, view.scaleAt(group.pivot));
    }
    let next = labels + 1;
    for (const [key] of [...groups].sort(([, a], [, b]) => a - b)) {
      this.shapes.forEach(({ group }, i) => {
        if (group?.key !== key) return;
        shapes[i] = next;
        next += 2;
      });
      plates.set(key, next++);
    }
    return { shapes, labels, plates };
  }

  private drawLabel(spec: KeyedLabelSpec, node: Text, view: UprightView, sharp: boolean, place: number): void {
    let label = this.labels.get(node);
    const { at, scale, origin } = labelPlace(spec, view);   // `scale` is screen px per text px
    const shown = node.visible && scale > 0;
    if (label !== undefined) label.tile.visible = shown;
    if (!shown) return;
    const resolution = scale * view.resolution;
    if (label === undefined) {
      const texture = this.raster(node, resolution);
      const material = this.material({ baseColorTexture: texture });
      const tile = new Mesh3D({ geometry: this.geometry, material, rotation: FLAT, parent: this.parent });
      label = { tile, material, texture, resolution, styleKey: node.styleKey };
      this.labels.set(node, label);
    } else if (label.styleKey !== node.styleKey || (sharp && label.resolution !== resolution)) {
      const old = label.texture;
      label.texture = this.raster(node, resolution);
      label.material.textures.baseColor = label.texture;
      label.resolution = resolution;
      label.styleKey = node.styleKey;
      old.destroy(true);
    }
    const stretch = scale / label.resolution;   // screen px per px of the image
    const size = { w: label.texture.width * stretch, h: label.texture.height * stretch };
    const { x, y } = labelRect(at, origin, size, node.style.padding * scale);
    const snap = (v: number): number => (sharp ? Math.round(v * view.resolution) / view.resolution : v);
    standTile(label.tile, { x: snap(x) + size.w / 2, y: snap(y) + size.h / 2 }, size, scale, view);
    label.tile.renderOrder = place;
  }

  /** The shapes are painted on the table, so a line narrows with distance, but never
   *  below one pixel. At a pose the plates stand up instead, each about its pivot. */
  private drawShapes(view: UprightView, places: readonly number[]): void {
    let used = 0;
    const lay = (rect: Rect, { color, alpha }: { color: number; alpha: number }, order: number, pivot?: Point): void => {
      const paint = this.paint(color, alpha);
      let tile = this.tiles[used++];
      if (tile === undefined) this.tiles.push(tile = layTile(this.parent, this.geometry, paint, rect, order));
      if (tile.material !== paint) tile.material = paint;
      if (pivot === undefined) {
        tile.visible = true;
        placeTile(tile, rect, order);
        return;
      }
      const scale = view.scaleAt(pivot);
      standTile(tile, onPlate(middleOf(rect), pivot, view), { w: rect.w * scale, h: rect.h * scale }, scale, view);
      tile.renderOrder = order;
    };
    this.shapes.forEach(({ rect, fill, stroke, group }, i) => {
      const pivot = view.pose === undefined ? undefined : group?.pivot;
      const scale = view.scaleAt(pivot ?? middleOf(rect));
      if (pivot !== undefined && scale === 0) return;   // behind the eye
      if (fill !== undefined) lay(rect, fill, places[i]!, pivot);
      if (stroke === undefined) return;
      // A flat shape can reach in front of the eye though its middle does not.
      const width = scale > 0 ? Math.max(stroke.width, 1 / scale) : stroke.width;
      for (const strip of strokeStrips(rect, width)) lay(strip, stroke, places[i]! + 1, pivot);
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
