// A CardPose on the 3D table: the face, with its halo and glow under it and a flash over
// it. On the felt it is turned to its controller. The badges are in its own plane, like all
// the rest, and turn with it. A card in the air may have a back.
// All of it is blended, and drawn in the painter's order (`renderOrder`).

import { FlatMaterial, Mesh3D, Quaternion, Vector3, type Container3D, type PlaneGeometry } from '@pixi/3d';
import { Container, Graphics, Rectangle, Sprite, Text, Texture, type Renderer } from 'pixi.js';
import { project, type CameraPose, type Projected, type Vec3 } from '../../camera/pose';
import { corners, hitCard, type Placed } from '../../camera/stance';
import type { Point, Rect, Size } from '../../layout/types';
import { rectContains } from '../../scene/interaction';
import { badges, CAST_GLOW, PIP_EDGE, pipRect, RING_BANDS, type Badge } from '../card-chrome';
import type { CardChrome, CardPose, HighlightSpec } from '../card-pose';
import { FREE_TREE } from '../free';
import {
  cameraTurn, faceInWindow, FINE, inWindow, labelRect, RASTER_MAX_RATIO, rasterLabel, sharpEnough,
  type SoftImage, type TableView,
} from './surfaces';

/** Where a card's face is: its center, its turn in its own plane (clockwise as it is read,
 *  like a pose's rotation) and its extent. */
export function cardTransform3d(
  pose: CardPose,
): { x: number; y: number; z: number; yaw: number; sx: number; sz: number } {
  return {
    x: pose.x,
    y: pose.height,
    // `lift` is a slide on the table, not a height (see tableToWorld3d).
    z: pose.y - pose.lift,
    yaw: pose.rotation + pose.facing,
    sx: pose.texture.width * pose.scale * pose.stretch.x,
    sz: pose.texture.height * pose.scale * pose.stretch.y,
  };
}

/** The card in space, for what is asked of its corners. */
export function placed(pose: CardPose): Placed {
  const { x, z, yaw: rotation, sx: w, sz: h } = cardTransform3d(pose);
  return { x, y: z, height: pose.height, yaw: pose.yaw, pitch: pose.pitch, rotation, w, h };
}

/** Whether it is one of the table's that a player has lifted off it to move, or that is
 *  falling back. One that comes from another layer is high too, on its way. */
export const lifted = ({ layer, leaving, height }: CardPose): boolean =>
  layer === 0 && leaving === undefined && height > 0;

/** Whether a card is in the air rather than on the table. */
export const floating = (pose: CardPose): boolean => pose.layer !== 0 || pose.leaving === 3 || lifted(pose);

/** A card's turn in space: as a camera with its yaw and pitch, then in its own plane.
 *  With `cardTransform3d` that is where its tiles go. */
function turnOf(pose: CardPose): Quaternion {
  return cameraTurn(pose)
    .multiply(new Quaternion().setFromAxisAngle({ x: 0, y: 0, z: 1 }, -(pose.rotation + pose.facing)));
}
/** To its other side, on top of that. */
const ABOUT = new Quaternion().setFromAxisAngle({ x: 0, y: 1, z: 0 }, Math.PI);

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
// The back can share the face's place: only one of them is ever seen.
const PLACE = { glow: 0, halo: 1, face: 2, back: 2, flash: 3, badges: 4 } as const;

/** A tile with a material of its own, and the shared picture on it if it has one. */
class Piece {
  readonly material: FlatMaterial;
  readonly tile: Mesh3D;
  private shared?: Shared;
  /** The resolution its picture is right at, where it was last drawn. */
  private wanted = 0;
  /** Drawn at rest, with the picture for its size. */
  sharp = false;

  constructor(parent: Container3D, geometry: PlaneGeometry, private readonly place: number, texture: Texture = Texture.WHITE) {
    this.material = new FlatMaterial({ baseColorTexture: texture, alphaMode: 'blend' });
    this.tile = new Mesh3D({ geometry, material: this.material, parent });
  }

  order(base: number): void { this.tile.renderOrder = base + this.place; }

  paint(color: number, alpha: number): void {
    this.material.baseColor = color;
    this.material.alpha = alpha;
  }

  /** `name` tells the pictures apart. One already shown is only made again, for a new
   *  size, once the piece is `sharp`. */
  show(
    bakes: SharedBakes, name: string, resolution: number, pose: CameraPose | undefined, make: () => Container,
  ): Rect {
    this.wanted = resolution;
    const old = this.shared;
    if (old?.name === name && (!this.sharp || this.fits(pose))) return old.rect;
    this.shared = bakes.take(name, resolution, make);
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
  private back?: Piece;
  private chrome?: CardChrome;
  private badges: { badge: Badge; piece: Piece }[] = [];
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

  /** What its two sides show. The cache may not destroy them before the next `apply`. */
  get textures(): Texture[] {
    const { texture, back } = this.pose;
    return back === undefined ? [texture] : [texture, back];
  }

  /** Take `CARD_STRIDE` places in the painter's order from `base` up. */
  order(base: number): void {
    this.base = base;
    for (const piece of this.pieces()) piece.order(base);
  }

  apply(pose: CardPose, world: TableView): void {
    this.pose = pose;
    for (const piece of this.pieces()) piece.sharp = false;
    this.draw(world);
  }

  /** The card and the camera are at rest: put right what needs no new picture, and name the
   *  pictures that have to be made again for the size they are on the screen now. Until
   *  then the old ones are stretched. At a pose, only those in the window. */
  soft(world: TableView): SoftImage[] {
    for (const piece of this.pieces()) piece.sharp = false;   // so that this makes none again
    this.draw(world);
    const { pose, viewport } = world;
    const soft = [...this.pieces()].filter(piece => piece.tile.visible && !piece.fits(pose));
    for (const piece of this.pieces()) if (!soft.includes(piece)) piece.sharp = true;
    this.draw(world);

    const { x, z } = cardTransform3d(this.pose);
    const reach = this.pose.texture.width + this.pose.texture.height;   // past any halo, and any turn
    const r = reach * this.pose.scale;
    const air = floating(this.pose);
    const seen = pose === undefined || (air
      ? faceInWindow(corners({ ...placed(this.pose), w: 2 * r, h: 2 * r }), pose, viewport)
      : inWindow({ x: x - r, y: z - r, w: 2 * r, h: 2 * r }, pose, viewport));
    if (!seen) return [];
    const at = (air ? inSpace(this.pose, world) : undefined) ?? world.toScreen({ x, y: z });
    return soft.map(piece => ({ at, raster: () => { piece.sharp = true; this.draw(world); } }));
  }

  private draw(world: TableView): void {
    const { pose } = this;
    const { texture, alpha, fade, flash } = pose;
    const { material } = this.face;
    if (material.textures.baseColor !== texture) material.textures.baseColor = texture;
    this.face.paint(pose.tint, alpha * fade);
    const at = { ...cardTransform3d(pose), turn: turnOf(pose) };
    lay(this.face.tile, at, at.sx, at.sz);
    this.drawBack(pose, at);

    // screen px per texture px
    const scale = pose.scale * (floating(pose)
      ? inSpace(pose, world)?.scale ?? 0 : world.scaleAt({ x: at.x, y: at.z }));
    // Its middle is behind the eye, or the canvas has no height yet (NaN): whatever else
    // shows is the bare card.
    if (!(scale > 0)) {
      for (const piece of this.pieces()) if (piece !== this.back) show(piece, piece === this.face);
      return;
    }
    const finest = world.pose === undefined ? Infinity
      : RASTER_MAX_RATIO * pose.scale * world.presetScaleAt({ x: at.x, y: at.z });
    const exact = Math.min(scale, finest) * world.resolution;
    const step = rasterStep(exact);
    const around = (piece: Piece, name: string, make: () => Container): void => {
      const { w, h } = piece.show(this.bakes, `${name}|${texture.width}x${texture.height}`, step, world.pose, make);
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

    this.drawBadges(pose, at, world, rasterStep(FINE * exact));
  }

  private drawBack({ back, tint, alpha, fade }: CardPose, at: At): void {
    show(this.back, back !== undefined);
    if (back === undefined) {
      // The cache may destroy the one it had.
      if (this.back !== undefined) this.back.material.textures.baseColor = Texture.WHITE;
      return;
    }
    this.back ??= this.piece(PLACE.back);
    if (this.back.material.textures.baseColor !== back) this.back.material.textures.baseColor = back;
    this.back.paint(tint, alpha * fade);
    lay(this.back.tile, { ...at, turn: at.turn.clone().multiply(ABOUT) }, at.sx, at.sz);
  }

  /** At `resolution`: they lie as the furniture's labels do, so they are drawn as fine. */
  private drawBadges(pose: CardPose, card: At, world: TableView, resolution: number): void {
    if (pose.chrome !== this.chrome) {
      this.chrome = pose.chrome;
      const old = this.badges;
      this.badges = badges(pose.chrome, pose.texture.width, pose.texture.height)
        .map((badge, i) => ({ badge, piece: old[i]?.piece ?? this.piece(PLACE.badges + i) }));
      for (const { piece } of old.slice(this.badges.length)) piece.destroy(this.bakes);
    }
    for (const { badge, piece } of this.badges) {
      const rect = piece.show(this.bakes, badge.key, resolution, world.pose, badge.make);
      piece.paint(0xffffff, pose.alpha * pose.fade);
      show(piece, true);
      layBadge(piece.tile, card, rect, badge.corner, pose);
    }
  }

  private piece(place: number): Piece {
    const piece = new Piece(this.parent, this.geometry, place);
    piece.order(this.base);
    return piece;
  }

  private *pieces(): Iterable<Piece> {
    yield this.face;
    for (const piece of [this.back, this.glow, this.halo, this.flash]) if (piece !== undefined) yield piece;
    for (const { piece } of this.badges) yield piece;
  }

  destroy(): void {
    for (const piece of this.pieces()) piece.destroy(this.bakes);
  }
}

/** A card's middle on the screen, wherever in space it is; nothing behind the eye. */
const inSpace = (pose: CardPose, { standing, viewport }: TableView): Projected | undefined =>
  project(standing, viewport, { x: pose.x, y: pose.height, z: pose.y - pose.lift });

type At = ReturnType<typeof cardTransform3d> & { turn: Quaternion };

/** Put a tile at a card's center, in its turn. Never by its Euler angles, which would undo
 *  the quaternion. */
function lay(tile: Mesh3D, { x, y, z, turn }: Omit<At, 'yaw' | 'sx' | 'sz'>, w: number, h: number): void {
  tile.position.set(x, y, z);
  tile.quaternion = turn;
  tile.scale.set(w, h, 1);
}

/** Where a badge is on the card, in table units from its middle. It goes with its `corner`
 *  when the card is stretched, and keeps its size. `rect` is its place on the card as it is
 *  at rest, in texture px. */
function badgeRect({ scale, stretch, texture }: CardPose, rect: Rect, corner: Point): Rect {
  return {
    x: scale * (rect.x + corner.x * texture.width * (stretch.x - 1) / 2),
    y: scale * (rect.y + corner.y * texture.height * (stretch.y - 1) / 2),
    w: scale * rect.w, h: scale * rect.h,
  };
}

function layBadge(tile: Mesh3D, card: At, rect: Rect, corner: Point, pose: CardPose): void {
  const { x, y, w, h } = badgeRect(pose, rect, corner);
  const off = new Vector3(x + w / 2, -(y + h / 2), 0).applyQuaternion(card.turn);
  lay(tile, { x: card.x + off.x, y: card.y + off.y, z: card.z + off.z, turn: card.turn }, w, h);
}

/** Whether a ray from `eye` meets the front of the card on its pip. */
export function meetsPip(pose: CardPose, eye: Vec3, ray: Vec3): boolean {
  if (!pose.chrome.counters) return false;
  const hit = hitCard(placed(pose), eye, ray);
  return hit?.front === true && rectContains(badgeRect(pose, pipRect(pose.texture.width), PIP_EDGE), hit.at);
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
