// What lies flat on the 3D table: the felt, the furniture's shapes and its text. All of
// it is in the felt's own plane, so the painter's order (`ORDER`, through `renderOrder`)
// decides what covers what, not depth: blended surfaces write none.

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

const FLAT = { x: -Math.PI / 2, y: 0, z: 0 };   // a PlaneGeometry stands up: lay it down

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

/** A label's image, rastered as Pixi rasters a `Text` on the 2D table. Its own canvas is
 *  shared and wiped after each upload; this one is kept, so the texture can always be
 *  uploaded again. The caller owns it. */
export function rasterLabel(text: Text, resolution: number): Texture {
  const { canvasAndContext, frame } = CanvasTextGenerator.getCanvasAndContext({
    text: text.text, style: text.style, resolution,
  });
  const canvas = document.createElement('canvas');
  canvas.width = frame.width;
  canvas.height = frame.height;
  const ctx = canvas.getContext('2d', CPU_CANVAS);
  if (ctx === null) throw new Error('no 2d context');
  ctx.drawImage(canvasAndContext.canvas as HTMLCanvasElement, 0, 0);
  CanvasTextGenerator.returnCanvasAndContext(canvasAndContext);
  return new Texture({ source: new CanvasSource({ resource: canvas, resolution }) });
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
  private readonly labels = new Map<Text, { tile: Mesh3D; material: FlatMaterial; texture: Texture; styleKey: string }>();

  /** `base` is where the layer starts in the painter's order. */
  constructor(
    private readonly parent: Container3D,
    private readonly geometry: PlaneGeometry,
    private readonly raster: (text: Text) => Texture,
    private readonly base: number,
    private readonly depthTest: boolean,
  ) {}

  /** The shapes are laid by the next `drawShapes`, the labels at once. */
  set(shapes: readonly FurnitureShape[], labels: readonly KeyedLabelSpec[]): void {
    this.shapes = shapes;
    this.texts.begin();
    const named = labels.map(spec => ({ spec, node: this.texts.put(spec.key, spec).node }));
    this.texts.end();

    const kept = new Set(named.map(n => n.node));
    for (const [node, label] of this.labels) {
      if (kept.has(node)) continue;
      label.tile.destroy();
      label.material.destroy();
      label.texture.destroy(true);
      this.labels.delete(node);
    }
    // Labels never cover one another, so they share a place: over every shape.
    for (const { spec, node } of named) this.putLabel(spec, node, this.base + 2 * shapes.length);
  }

  private putLabel(spec: KeyedLabelSpec, node: Text, renderOrder: number): void {
    let label = this.labels.get(node);
    if (label !== undefined) label.tile.visible = node.visible;
    if (!node.visible) return;
    if (label === undefined) {
      const texture = this.raster(node);
      const material = this.material({ baseColorTexture: texture });
      const tile = new Mesh3D({ geometry: this.geometry, material, rotation: FLAT, parent: this.parent });
      label = { tile, material, texture, styleKey: node.styleKey };
      this.labels.set(node, label);
    } else if (label.styleKey !== node.styleKey) {
      const old = label.texture;
      label.texture = this.raster(node);
      label.material.textures.baseColor = label.texture;
      label.styleKey = node.styleKey;
      old.destroy(true);
    }
    const { width: w, height: h } = label.texture;
    placeTile(label.tile, labelRect(spec.anchor, { x: spec.ax, y: spec.ay }, { w, h }, node.style.padding), renderOrder);
  }

  /** Lay the shapes for the camera `project` goes by. They are painted on the table, so a
   *  line narrows with distance, but never below one pixel. */
  drawShapes(project: Projector): void {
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
