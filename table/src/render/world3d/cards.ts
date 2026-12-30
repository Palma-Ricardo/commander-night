// A CardPose on the 3D table: the face lies on the felt, turned to its controller, with
// its halo and glow under it and a flash over it. The badges are an overlay: upright on
// the screen, at the viewer's corners of the card, however the card or the camera turns.
// All of it is blended, and drawn in the painter's order (`renderOrder`).

import { FlatMaterial, Mesh3D, type Container3D, type PlaneGeometry } from '@pixi/3d';
import { Container, Graphics, Rectangle, Sprite, Text, Texture, type Renderer } from 'pixi.js';
import type { CameraPose } from '../../camera/pose';
import type { Point, Rect, Size } from '../../layout/types';
import { badges, CAST_GLOW, RING_BANDS, type Badge } from '../card-chrome';
import type { CardChrome, CardPose, HighlightSpec } from '../card-pose';
import { FREE_TREE } from '../free';
import {
  FLAT, inWindow, labelRect, RASTER_MAX_RATIO, rasterLabel, sharpEnough, standTile, type SoftImage, type UprightView,
} from './surfaces';

/** Where a card's face lies: its center, its turn about the table's up axis (clockwise
 *  as seen from above, like a pose's rotation) and its extent. */
export function cardTransform3d(
  pose: CardPose,
): { x: number; y: number; z: number; yaw: number; sx: number; sz: number } {
  return {
    x: pose.x,
    y: 0,
    // `lift` is a slide on the table, not a height (see tableToWorld3d).
    z: pose.y - pose.lift,
    yaw: pose.rotation + pose.facing,
    sx: pose.texture.width * pose.scale * pose.stretch.x,
    sz: pose.texture.height * pose.scale * pose.stretch.y,
  };
}

/** Where on the table a badge is pinned: on the edge of the card, toward its `corner` (−1
 *  or 1 on each axis, 0,0 for the middle) as the viewer sees it, from a camera turned by
 *  `yaw`. The box around the card as it lies says which way that is, so on a card square
 *  to the viewer it is the corner itself, and on a leaning one it is still on the card.
 *  `size` is its texture's. */
export function chromeAnchor(pose: CardPose, size: Size, corner: Point, yaw: number): Point {
  const middle = { x: pose.x, y: pose.y - pose.lift };
  if (corner.x === 0 && corner.y === 0) return middle;
  const w = size.w * pose.scale * pose.stretch.x / 2, h = size.h * pose.scale * pose.stretch.y / 2;
  const turn = pose.rotation + pose.facing + yaw;
  const cos = Math.abs(Math.cos(turn)), sin = Math.abs(Math.sin(turn));
  const toward = { x: corner.x * (w * cos + h * sin), y: corner.y * (w * sin + h * cos) };
  const own = turned(toward, -turn);
  const reach = Math.min(w / Math.abs(own.x), h / Math.abs(own.y));
  const off = turned({ x: toward.x * reach, y: toward.y * reach }, -yaw);
  return { x: middle.x + off.x, y: middle.y + off.y };
}

function turned({ x, y }: Point, angle: number): Point {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  return { x: x * cos - y * sin, y: x * sin + y * cos };
}

// ── pictures shared between cards ────────────────────────────────────────────

/** A display object as a picture. `rect` is where it lies in the object's own units. */
export interface Baked { texture: Texture; rect: Rect }
/** `resolution` is in device px per unit. The caller owns the texture. */
export type Bake = (target: Container, resolution: number) => Baked;

/** Renders at one texture px per device px, on whole pixels, with a clear one all round so
 *  that the edges stay soft. The caller destroys `target`, whose texts are replaced. */
export function bakePicture(renderer: Renderer, target: Container, resolution: number): Baked {
  const holder = new Container({ scale: resolution, children: [target] });
  const outer = new Container({ children: [holder] });
  const labels = textsIn(target).map(text => asPicture(text, resolution, outer));
  const b = outer.getLocalBounds();
  const x = Math.floor(b.x) - 1, y = Math.floor(b.y) - 1;
  const w = Math.ceil(b.x + b.width) + 1 - x, h = Math.ceil(b.y + b.height) + 1 - y;
  const texture = renderer.generateTexture({ target: outer, frame: new Rectangle(x, y, w, h), resolution: 1 });
  holder.removeChild(target);
  outer.destroy({ children: true });
  for (const label of labels) label.destroy(true);
  return { texture, rect: { x: x / resolution, y: y / resolution, w: w / resolution, h: h / resolution } };
}

function textsIn(node: Container): Text[] {
  return node instanceof Text ? [node] : node.children.flatMap(textsIn);
}

/** Put a sprite with the text's image, as the furniture's labels are rastered, in its
 *  place, on whole px of `picture`. Returns the image. */
function asPicture(text: Text, resolution: number, picture: Container): Texture {
  const texture = rasterLabel(text, resolution);
  const parent = text.parent!;
  const rect = labelRect(text.position, text.anchor,
    { w: texture.width / resolution, h: texture.height / resolution }, text.style.padding);
  const at = picture.toLocal(rect, parent);
  const sprite = new Sprite({ texture, scale: 1 / resolution });
  sprite.position.copyFrom(parent.toLocal({ x: Math.round(at.x), y: Math.round(at.y) }, picture));
  // Not `replaceChild`, which would give it the text's own transform.
  parent.addChildAt(sprite, parent.getChildIndex(text));
  text.destroy();
  return texture;
}

interface Shared extends Baked { name: string; resolution: number; users: number }

/** Every "1/1" on the table is one picture, freed with the last card that shows it. */
export class SharedBakes {
  private readonly made = new Map<string, Shared>();
  constructor(private readonly bake: Bake) {}

  take(name: string, resolution: number, make: () => Container): Shared {
    let shared = this.made.get(keyOf(name, resolution));
    if (shared === undefined) {
      const target = make();
      shared = { ...this.bake(target, resolution), name, resolution, users: 0 };
      target.destroy(FREE_TREE);
      this.made.set(keyOf(name, resolution), shared);
    }
    shared.users += 1;
    return shared;
  }

  release(shared: Shared): void {
    shared.users -= 1;
    if (shared.users > 0) return;
    this.made.delete(keyOf(shared.name, shared.resolution));
    shared.texture.destroy(true);
  }
}

const keyOf = (name: string, resolution: number): string => `${name}@${resolution}`;

/** The raster resolution for a picture drawn at `scale` device px per unit: at least that,
 *  and in steps, so cards at slightly different depths can share one. */
export function rasterStep(scale: number): number {
  return 2 ** (Math.ceil(Math.log2(scale) * 4 - 1e-6) / 4);
}

// ── one card ─────────────────────────────────────────────────────────────────

/** Places in the painter's order that each card takes up. */
export const CARD_STRIDE = 8;
const PLACE = { glow: 0, halo: 1, face: 2, flash: 3, badges: 4 } as const;

/** A tile with a material of its own, and the shared picture on it if it has one. */
class Piece {
  readonly material: FlatMaterial;
  readonly tile: Mesh3D;
  private shared?: Shared;
  /** The resolution its picture is right at, where it was last drawn. */
  private wanted = 0;
  /** Drawn at rest: with the picture for its size, and a badge on whole pixels. */
  sharp = false;

  constructor(parent: Container3D, geometry: PlaneGeometry, private readonly place: number, texture: Texture = Texture.WHITE) {
    this.material = new FlatMaterial({ baseColorTexture: texture, alphaMode: 'blend' });
    this.tile = new Mesh3D({ geometry, material: this.material, rotation: FLAT, parent });
  }

  order(base: number): void { this.tile.renderOrder = base + this.place; }

  paint(color: number, alpha: number): void {
    this.material.baseColor = color;
    this.material.alpha = alpha;
  }

  /** `name` tells the pictures apart. One already shown is only made again, for a new
   *  size, once the piece is `sharp`. `resolution` is the one for it then, and `passing`
   *  the one for a picture first needed on the move. */
  show(
    bakes: SharedBakes, name: string, { resolution, passing }: { resolution: number; passing: number },
    pose: CameraPose | undefined, make: () => Container,
  ): Rect {
    this.wanted = resolution;
    const old = this.shared;
    if (old?.name === name && (!this.sharp || this.fits(pose))) return old.rect;
    this.shared = bakes.take(name, this.sharp ? resolution : passing, make);
    this.material.textures.baseColor = this.shared.texture;
    if (old !== undefined) bakes.release(old);
    return this.shared.rect;
  }

  /** Whether its picture will do for the size it was last drawn at. */
  fits(pose: CameraPose | undefined): boolean {
    return this.shared === undefined || sharpEnough(this.shared.resolution, this.wanted, pose);
  }

  destroy(bakes: SharedBakes): void {
    this.tile.destroy();
    this.material.destroy();
    if (this.shared !== undefined) bakes.release(this.shared);
  }
}

export class CardView3D {
  private readonly face: Piece;
  // Made when first needed, then hidden while not.
  private glow?: Piece;
  private halo?: Piece;
  private flash?: Piece;
  private chrome?: CardChrome;
  /** `middle` and `size` are where a badge was last drawn on the screen. */
  private badges: { badge: Badge; piece: Piece; middle?: Point; size?: Size }[] = [];
  private base = 0;
  /** What it was last drawn from. */
  pose: CardPose;

  constructor(
    private readonly parent: Container3D,
    private readonly geometry: PlaneGeometry,
    private readonly bakes: SharedBakes,
    pose: CardPose,
  ) {
    this.pose = pose;
    this.face = new Piece(parent, geometry, PLACE.face, pose.texture);
  }

  /** What the face shows. The cache may not destroy it before the next `apply`. */
  get texture(): Texture { return this.pose.texture; }

  /** Take `CARD_STRIDE` places in the painter's order from `base` up. */
  order(base: number): void {
    this.base = base;
    for (const piece of this.pieces()) piece.order(base);
  }

  apply(pose: CardPose, world: UprightView): void {
    this.pose = pose;
    for (const piece of this.pieces()) piece.sharp = false;
    this.draw(world);
  }

  /** Raster what was last drawn again for the size it is on the screen now. Worth it once
   *  the card and the camera are at rest; until then the old pictures are stretched. */
  sharpen(world: UprightView): void {
    for (const piece of this.pieces()) piece.sharp = true;
    this.draw(world);
  }

  /** The same for a pose: put right what needs no new picture, and name the pictures in the
   *  window that have to be made again. */
  soft(world: UprightView): SoftImage[] {
    this.draw(world);
    const { pose, viewport } = world;
    const soft = [...this.pieces()].filter(piece => piece.tile.visible && !piece.sharp && !piece.fits(pose));
    for (const piece of this.pieces()) if (!soft.includes(piece)) piece.sharp = true;
    this.draw(world);

    const { x, z } = cardTransform3d(this.pose);
    const reach = this.pose.texture.width + this.pose.texture.height;   // past any halo, and any turn
    const r = reach * this.pose.scale;
    const around = (): boolean => pose === undefined || inWindow({ x: x - r, y: z - r, w: 2 * r, h: 2 * r }, pose, viewport);
    return soft.flatMap(piece => {
      const { middle, size } = this.badges.find(b => b.piece === piece) ?? {};
      const seen = middle === undefined || size === undefined ? around()
        : Math.abs(middle.x - viewport.w / 2) < (viewport.w + size.w) / 2
          && Math.abs(middle.y - viewport.h / 2) < (viewport.h + size.h) / 2;
      if (!seen) return [];
      const raster = (): void => { piece.sharp = true; this.draw(world); };
      return [{ at: middle ?? world.toScreen({ x, y: z }), raster }];
    });
  }

  private draw(world: UprightView): void {
    const { pose } = this;
    const { texture, alpha, fade, flash } = pose;
    const { material } = this.face;
    if (material.textures.baseColor !== texture) material.textures.baseColor = texture;
    this.face.paint(pose.tint, alpha * fade);
    const at = cardTransform3d(pose);
    lay(this.face.tile, at, at.sx, at.sz);

    // screen px per texture px, as the 2D view has it
    const scale = pose.scale * world.scaleAt({ x: at.x, y: at.z });
    if (scale === 0) {   // its middle is behind the eye: whatever else shows is the bare face
      for (const piece of this.pieces()) show(piece, piece === this.face);
      return;
    }
    const finest = world.pose === undefined ? Infinity
      : RASTER_MAX_RATIO * pose.scale * world.presetScaleAt({ x: at.x, y: at.z });
    const exact = Math.min(scale, finest) * world.resolution;
    const step = rasterStep(exact);
    const around = (piece: Piece, name: string, make: () => Container): void => {
      const { w, h } = piece.show(this.bakes, `${name}|${texture.width}x${texture.height}`,
        { resolution: step, passing: step }, world.pose, make);
      lay(piece.tile, at, w * pose.scale * pose.stretch.x, h * pose.scale * pose.stretch.y);
    };

    // The thinnest a line may get is in screen px, so it depends on the raster.
    const px = world.resolution / step;
    if (pose.glow !== undefined) {
      this.glow ??= this.piece(PLACE.glow);
      around(this.glow, 'glow', () => glowShape(texture, px));
      this.glow.paint(pose.glow.color, pose.glow.amount * alpha);
    }
    show(this.glow, pose.glow !== undefined);

    const { highlight } = pose;
    if (highlight !== undefined) {
      const { width, pulse, fill } = highlight;
      this.halo ??= this.piece(PLACE.halo);
      around(this.halo, `halo:${width}:${pulse}:${fill}`, () => haloShape(highlight, texture, px));
      this.halo.paint(highlight.color, alpha);
    }
    show(this.halo, highlight !== undefined);

    if (flash > 0) {
      this.flash ??= this.piece(PLACE.flash);
      lay(this.flash.tile, at, at.sx, at.sz);
      this.flash.paint(0xffffff, 0.7 * flash * alpha);
    }
    show(this.flash, flash > 0);

    this.drawBadges(pose, world, scale, exact);
  }

  /** `exact` is the resolution at which a badge's picture is as large as the badge. */
  private drawBadges(pose: CardPose, world: UprightView, scale: number, exact: number): void {
    // At rest a badge is drawn pixel for pixel, as its text is a few px tall. Cards in one
    // row are at one scale, so they still share.
    const resolutions = { resolution: Math.round(exact * 1000) / 1000, passing: rasterStep(exact) };
    /** The middle of a tile `extent` px long, moved at rest so that its edges are between
     *  pixels. */
    const snap = (sharp: boolean, middle: number, extent: number): number => (sharp
      ? Math.round((middle - extent / 2) * world.resolution) / world.resolution + extent / 2 : middle);
    const size = { w: pose.texture.width, h: pose.texture.height };
    if (pose.chrome !== this.chrome) {
      this.chrome = pose.chrome;
      const old = this.badges;
      const all = badges(pose.chrome, size.w, size.h);
      // Those in the middle go under those at the corners, which they may reach: the tap
      // glyph does on a card that a low camera sees nearly edge on.
      const central = (b: Badge): boolean => b.corner.x === 0 && b.corner.y === 0;
      this.badges = [...all.filter(central), ...all.filter(b => !central(b))]
        .map((badge, i) => ({ badge, piece: old[i]?.piece ?? this.piece(PLACE.badges + i) }));
      for (const { piece } of old.slice(this.badges.length)) piece.destroy(this.bakes);
    }
    const depthScale = world.scaleAt({ x: pose.x, y: pose.y - pose.lift });
    for (const shown of this.badges) {
      const { badge, piece } = shown;
      const { corner } = badge;
      const rect = piece.show(this.bakes, badge.key, resolutions, world.pose, badge.make);
      piece.paint(0xffffff, pose.alpha * pose.fade);
      const pin = chromeAnchor(pose, size, corner, world.pose?.yaw ?? 0);
      if (world.scaleAt(pin) === 0) { show(piece, false); continue; }   // behind the eye
      const at = world.toScreen(pin);
      const w = rect.w * scale, h = rect.h * scale;
      // From there into the card, in screen px.
      const center = {
        x: snap(piece.sharp, at.x + (rect.x + rect.w / 2 - corner.x * size.w / 2) * scale, w),
        y: snap(piece.sharp, at.y + (rect.y + rect.h / 2 - corner.y * size.h / 2) * scale, h),
      };
      shown.middle = center;
      shown.size = { w, h };
      standTile(piece.tile, center, shown.size, depthScale, world);
    }
  }

  private piece(place: number): Piece {
    const piece = new Piece(this.parent, this.geometry, place);
    piece.order(this.base);
    return piece;
  }

  private *pieces(): Iterable<Piece> {
    yield this.face;
    for (const piece of [this.glow, this.halo, this.flash]) if (piece !== undefined) yield piece;
    for (const { piece } of this.badges) yield piece;
  }

  destroy(): void {
    for (const piece of this.pieces()) piece.destroy(this.bakes);
  }
}

/** Lay a tile on the felt at a card's center, in its turn. */
function lay(tile: Mesh3D, { x, y, z, yaw }: ReturnType<typeof cardTransform3d>, w: number, d: number): void {
  tile.position.set(x, y, z);
  tile.rotation.set(FLAT.x, 0, -yaw);   // about its own up, which turns the other way
  tile.scale.set(w, d, 1);
}

function show(piece: Piece | undefined, visible: boolean): void {
  if (piece !== undefined) piece.tile.visible = visible;
}

// ── the halo and the glow, white, to be tinted ───────────────────────────────
// As CardView2D draws them, around a face of `size` centered on 0,0. `px` is a screen
// px in the shape's own units.

function rim(size: Size, pad: number): [number, number, number, number] {
  const w = size.w * (1 + 2 * pad), h = size.h * (1 + 2 * pad);
  return [-w / 2, -h / 2, w, h];
}

function haloShape({ width, pulse, fill }: HighlightSpec, { width: w, height: h }: Texture, px: number): Container {
  const g = new Graphics();
  const size = { w, h };
  if (fill > 0) g.rect(...rim(size, RING_BANDS[1]!.pad * width)).fill({ color: 0xffffff, alpha: fill });
  for (const b of RING_BANDS) {
    g.rect(...rim(size, b.pad * width))
      .stroke({ width: Math.max(px, w * b.width * width), color: 0xffffff, alpha: Math.min(1, b.alpha * pulse) });
  }
  return g;
}

function glowShape({ width: w, height: h }: Texture, px: number): Container {
  const g = new Graphics();
  const { outer, inner } = CAST_GLOW;
  const size = { w, h };
  g.rect(...rim(size, outer.pad)).stroke({ width: Math.max(outer.min * px, outer.width), color: 0xffffff, alpha: outer.alpha });
  g.rect(...rim(size, inner.pad)).fill({ color: 0xffffff, alpha: inner.fill });
  g.rect(...rim(size, inner.pad)).stroke({ width: Math.max(inner.min * px, inner.width), color: 0xffffff, alpha: inner.alpha });
  return g;
}
