// The tiles the 3D table is made of. The felt and the furniture's shapes lie in the
// felt's plane; text stands on it, square to the camera, so it is as easy to read as on
// the 2D table. The painter's order (`ORDER`, through `renderOrder`) decides what covers
// what, not depth: blended surfaces write none.

import { FlatMaterial, Mesh3D, PlaneGeometry, type Container3D } from '@pixi/3d';
import { CanvasSource, CanvasTextGenerator, Texture, type Text } from 'pixi.js';
import type { Point, Rect, Size } from '../../layout/types';
import type { FurnitureShape } from '../../scene/furniture';
import { FurnitureLabels, type KeyedLabelSpec } from '../../scene/FurnitureLabels';
import type { Projector } from '../../scene/interaction';
import { CPU_CANVAS } from '../canvas2d';
import { FREE_TREE } from '../free';

/** Where each layer starts in the painter's order. */
export const ORDER = { felt: 0, furniture: 100, cards: 1000, placards: 100000 } as const;

export const FLAT = { x: -Math.PI / 2, y: 0, z: 0 };   // a PlaneGeometry stands up: lay it down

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
  toWorld(screen: Point): Point;
  /** The preset's lean, in radians. */
  readonly tilt: number;
  /** Device px per screen px. */
  readonly resolution: number;
}

/** Stand a tile up square to the camera, `size` screen px large around `center` on the
 *  screen. The camera never yaws or rolls, so a tile parallel to its picture plane is
 *  drawn at one scale all over: that of the table point it is centered on. */
export function standTile(tile: Mesh3D, center: Point, size: Size, view: UprightView, rotation = 0): void {
  const at = view.toWorld(center);
  const scale = view.scaleAt(at);
  tile.position.set(at.x, 0, at.y);
  tile.rotation.set(view.tilt - Math.PI / 2, 0, -rotation);
  tile.scale.set(size.w / scale, size.h / scale, 1);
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
    this.drawShapes(view);
    for (const { spec, node } of this.specs) this.drawLabel(spec, node, view, sharp);
  }

  private drawLabel(spec: KeyedLabelSpec, node: Text, view: UprightView, sharp: boolean): void {
    let label = this.labels.get(node);
    if (label !== undefined) label.tile.visible = node.visible;
    if (!node.visible) return;
    const scale = view.scaleAt(spec.anchor);   // screen px per text px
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
    const { x, y } = labelRect(
      view.toScreen(spec.anchor), { x: spec.ax, y: spec.ay }, size, node.style.padding * scale);
    const snap = (v: number): number => (sharp ? Math.round(v * view.resolution) / view.resolution : v);
    standTile(label.tile, { x: snap(x) + size.w / 2, y: snap(y) + size.h / 2 }, size, view);
    // Labels never cover one another, so they share a place: over every shape.
    label.tile.renderOrder = this.base + 2 * this.shapes.length;
  }

  /** The shapes are painted on the table, so a line narrows with distance, but never
   *  below one pixel. */
  private drawShapes(project: Projector): void {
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
    this.shapes.forEach(({ rect, fill, stroke }, i) => {
      if (fill !== undefined) lay(rect, fill, this.base + 2 * i);
      if (stroke === undefined) return;
      const center = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
      const width = Math.max(stroke.width, 1 / project.scaleAt(center));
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
