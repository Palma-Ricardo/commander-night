// The table drawn as a real 3D scene, seen from the preset's pose (camera/pose.ts), or
// from the shot's own while it has one. Where a thing is on the screen and what is under
// the pointer come from that pose, never from the 3D library's own picking.
//
// Imports `@pixi/3d`, so nothing in the main bundle may import this module: load.ts does,
// on demand.

import { FlatMaterial, PlaneGeometry, View3D } from '@pixi/3d';
import { Container, type Text, type Texture, type TextureSource } from 'pixi.js';
import { sameShot } from '../../camera/camera';
import {
  FAR, NEAR, poseOf, project, projectFace, rayThrough, tableToWorld3d, unproject,
  type CameraPose, type CameraShot, type Projected, type Vec3,
} from '../../camera/pose';
import { corners, hitCard } from '../../camera/stance';
import type { Point, Rect, Size } from '../../layout/types';
import { WORLD } from '../../layout/world';
import type { FurnitureModel } from '../../scene/furniture';
import { rectContains, type Projector } from '../../scene/interaction';
import { samePose, type CardLayer, type CardPose } from '../card-pose';
import { Effects } from '../Effects';
import { FREE_TREE } from '../free';
import { CardOrder } from '../world/card-order';
import { cardQuad, quadBounds, type Quad } from '../world/geometry';
import type { WorldHit, WorldRenderer } from '../world/WorldRenderer';
import { CARD_STRIDE, CardView3D, floating, lifted, meetsPip, placed, SharedBakes, type Bake } from './cards';
import { Room, type RoomImages } from './room';
import type { ModelFiles } from './room-models';
import { cameraTurn, layTile, ORDER, SurfaceLayer, type SoftImage, type TableView } from './surfaces';

/** Screen px drawn past every edge. The 3D view shows nothing outside its own rectangle,
 *  and a screen shake moves that with the stage. Whole px at the usual pixel ratios. */
const OVERSCAN = 24;

/** At a pose, how long the camera stands still before the text is made sharp. */
export const SETTLE_MS = 120;
/** How much of each frame making text sharp may take. */
export const RASTER_BUDGET_MS = 3;

const TABLE: Rect = { x: 0, y: 0, ...WORLD };
/** Where each layer of cards starts in the painter's order. */
const BAND: Record<CardLayer, number> = { 0: ORDER.cards, 1: ORDER.pile, 2: ORDER.hand, 3: ORDER.held };
const HAND: CardLayer = 2;
/** From there to the cards leaving that layer, over all that stay. */
const LEAVING = 50_000;
/** Leaves table points as they are. */
const ON_TABLE: Projector = { toScreen: p => p, scaleAt: () => 1 };

export interface World3DTextures {
  /** Makes the felt texture, when the table is first laid; it is ours to free. */
  bakeFelt(): Texture;
  /** Makes the images of the room around it, at the same time; the room frees them. */
  roomImages(): RoomImages;
  /** The files of the room's furniture. Without them it has none. */
  models?: ModelFiles;
  /** Makes a label's image at so many device px per text px, on the GPU already. It is
   *  ours to free too. */
  labelTexture(text: Text, resolution: number): Texture;
  /** Makes a picture of a badge or a halo. */
  bake: Bake;
  /** The canvas's device px per screen px now. */
  resolution(): number;
  /** The time in ms, from any start. */
  now(): number;
  /** Whether the player is holding the free camera, so that it may move again any moment. */
  lookHeld(): boolean;
}

const defaultView = (): View3D => new View3D({ toneMapping: 'none' });

export class World3D implements WorldRenderer, TableView {
  readonly view = new Container();
  /** Still drawn flat, over the 3D view, and projected through this renderer. */
  readonly effects = new Effects();
  private readonly view3d: View3D;
  private readonly tile = new PlaneGeometry({ flipV: true });   // 1×1, for every surface
  private room?: Room;
  private felt?: { texture: Texture; material: FlatMaterial };
  private readonly furniture: SurfaceLayer;
  /** Above the cards on the table, so none of them can hide a life total. */
  private readonly placards: SurfaceLayer;
  private readonly cards = new Map<string, CardView3D>();
  /** Its quads are where the cards lie on the table; those in the air have none. */
  private readonly order = new CardOrder();
  private readonly bakes: SharedBakes;
  /** Cards drawn since their badges were last made sharp, and those of them drawn since
   *  the last frame, which may still be on the move. */
  private readonly unsharp = new Set<string>();
  private readonly justPut = new Set<string>();
  /** The furniture was, since the last frame: the placards may be on the move likewise. */
  private justSet = false;
  private shot: CameraShot = { preset: { x: 0, y: 0, scale: 1, tilt: 0 } };
  viewport: Size = { w: 1, h: 1 };
  /** The camera or the furniture has changed since the last `frame`. */
  private stale = true;
  /** The camera has moved since the last frame that took time. */
  private moved = true;
  /** How long the camera has stood still. */
  private stillMs = 0;
  /** What is still to be rastered for the camera as it is, next first. Undefined until
   *  the camera settles, and when something has changed since. */
  private queue?: SoftImage[];
  private pixelRatio: number;
  /** Counts the changes of camera, viewport and pixel ratio, for `drawnIn`. */
  private viewId = 0;
  /** The count at which each card was last drawn. */
  private readonly drawnIn = new Map<string, number>();

  /** Throws when the 3D view cannot be made. Only the fields above exist by then, and
   *  they hold nothing on the GPU until they are first drawn, so there is nothing to free. */
  constructor(private readonly textures: World3DTextures, makeView: () => View3D = defaultView) {
    this.view3d = makeView();
    const { camera, root } = this.view3d;
    camera.near = NEAR;
    camera.far = FAR;
    this.pixelRatio = textures.resolution();
    this.bakes = new SharedBakes((target, resolution) => textures.bake(target, resolution));
    const raster = (text: Text, resolution: number): Texture => textures.labelTexture(text, resolution);
    this.furniture = new SurfaceLayer(root, this.tile, raster, ORDER.furniture);
    this.placards = new SurfaceLayer(root, this.tile, raster, ORDER.placards);
    this.view.addChild(this.view3d, this.effects.worldFx);
  }

  // ── cards ────────────────────────────────────────────────────────────────────

  putCard(key: string, pose: CardPose): void {
    this.order.put(key, floating(pose) ? undefined : footprint(pose));
    let card = this.cards.get(key);
    // The scene puts every card when any of them moves. One that looks as it did is left
    // alone, and stays sharp.
    if (card !== undefined && this.drawnIn.get(key) === this.viewId && samePose(pose, card.pose)) return;
    if (card === undefined) {
      card = new CardView3D(this.view3d.root, this.tile, this.bakes, pose);
      this.cards.set(key, card);
      card.order(this.drawnAt(key, pose));
    } else if (card.pose.layer !== pose.layer || card.pose.leaving !== pose.leaving || lifted(card.pose) !== lifted(pose)) {
      card.order(this.drawnAt(key, pose));
    }
    card.apply(pose, this);
    this.drawnIn.set(key, this.viewId);
    this.unsharp.add(key);
    this.justPut.add(key);
    this.queue = undefined;
  }

  removeCard(key: string): void {
    const card = this.cards.get(key);
    if (card === undefined) return;
    card.destroy();
    this.cards.delete(key);
    this.unsharp.delete(key);
    this.justPut.delete(key);
    this.queue = undefined;
    this.drawnIn.delete(key);
    this.order.remove(key);
    this.applyOrder();
  }

  setCardOrder(keys: readonly string[]): void {
    this.order.set(keys);
    this.applyOrder();
  }

  private applyOrder(): void {
    for (const [key, card] of this.cards) card.order(this.drawnAt(key, card.pose));
  }

  private drawnAt(key: string, pose: CardPose): number {
    const { layer, leaving } = pose;
    if (lifted(pose)) return ORDER.lifted + CARD_STRIDE * this.order.indexOf(key);
    return leaving === undefined ? this.placeOf(key, layer) : this.placeOf(key, leaving) + LEAVING;
  }

  private placeOf(key: string, layer: CardLayer): number {
    return BAND[layer] + CARD_STRIDE * this.order.indexOf(key);
  }

  cardQuad(key: string): Quad | undefined {
    const card = this.cards.get(key);
    if (card === undefined) return undefined;
    const { pose, viewport } = this;
    if (floating(card.pose)) return this.faceQuad(corners(placed(card.pose)));
    const face = this.order.quad(key)!;
    if (pose === undefined || face.every(p => this.scaleAt(p) > 0)) {
      return [this.toScreen(face[0]), this.toScreen(face[1]), this.toScreen(face[2]), this.toScreen(face[3])];
    }
    return boxQuad(projectFace(pose, viewport, face.map(p => tableToWorld3d(p))));
  }

  /** Of a face in space, cut at the eye like the rest. */
  private faceQuad(face: readonly [Vec3, Vec3, Vec3, Vec3]): Quad | undefined {
    const { standing, viewport } = this;
    const [tl, tr, br, bl] = face.map(p => {
      const seen = project(standing, viewport, p);
      return seen === undefined ? undefined : { x: seen.x, y: seen.y };
    });
    if (tl !== undefined && tr !== undefined && br !== undefined && bl !== undefined) return [tl, tr, br, bl];
    return boxQuad(projectFace(standing, viewport, face));
  }

  /** The cards in the air first, in space. Then on the table, where a card has a shape
   *  even if part of it is behind the eye. */
  pick(screen: Point): WorldHit | undefined {
    const [above] = this.floatingAt(screen);
    if (above !== undefined) return this.cardHit(above, screen);
    const at = this.toWorld(screen);
    if (at === undefined) return undefined;
    const key = this.order.topAt(at);
    if (key !== undefined) return this.cardHit(key, screen);
    return rectContains(TABLE, at) ? { kind: 'felt', at } : undefined;
  }

  private cardHit(key: string, screen: Point): WorldHit {
    const { standing, viewport } = this;
    const onPip = meetsPip(this.cards.get(key)!.pose, standing.eye, rayThrough(standing, viewport, screen));
    return { kind: 'card', key, ...(onPip && { part: 'counters' as const }) };
  }

  cardsAt(screen: Point): string[] {
    const at = this.toWorld(screen);
    return [...this.floatingAt(screen), ...(at === undefined ? [] : this.order.allAt(at))];
  }

  /** The cards in the air at a screen point, as drawn: the top one first. */
  private floatingAt(screen: Point): string[] {
    const { standing } = this;
    const ray = rayThrough(standing, this.viewport, screen);
    return [...this.cards]
      .filter(([, { pose }]) => {
        if (!floating(pose)) return false;
        const hit = hitCard(placed(pose), standing.eye, ray);
        // The back of a hand card offers nothing, and what is behind it may.
        return hit !== undefined && (pose.layer !== HAND || hit.front);
      })
      .map(([key, { pose }]) => ({ key, place: this.drawnAt(key, pose) }))
      .sort((a, b) => b.place - a.place)
      .map(({ key }) => key);
  }

  // ── the camera ───────────────────────────────────────────────────────────────

  setCamera(shot: CameraShot, viewport: Size): void {
    if (sameShot(shot, this.shot) && viewport.w === this.viewport.w && viewport.h === this.viewport.h) return;
    this.shot = shot;
    this.viewport = viewport;
    this.viewId += 1;
    this.stale = true;
    this.moved = true;
    this.queue = undefined;
  }

  get pose(): CameraPose | undefined { return this.shot.pose; }

  /** Not a number behind the eye, where `scaleAt` is 0. */
  toScreen(p: Point): Point {
    const { x, y } = this.projected(this.standing, p) ?? { x: NaN, y: NaN };
    return { x, y };
  }

  scaleAt(p: Point): number { return this.projected(this.standing, p)?.scale ?? 0; }

  /** Never through the shot's own pose: it caps how fine text is made there. */
  presetScaleAt(p: Point): number {
    return this.projected(poseOf(this.shot.preset, this.viewport), p)?.scale ?? 0;
  }

  toWorld(screen: Point, height = 0): Point | undefined {
    return unproject(this.standing, this.viewport, screen, height);
  }

  private projected(pose: CameraPose, p: Point): Projected | undefined {
    return project(pose, this.viewport, tableToWorld3d(p));
  }

  get standing(): CameraPose { return this.pose ?? poseOf(this.shot.preset, this.viewport); }
  get resolution(): number { return this.pixelRatio; }

  private aimCamera(): void {
    const { preset, pose } = this.shot;
    const { w, h } = this.viewport;
    const size = { w: w + 2 * OVERSCAN, h: h + 2 * OVERSCAN };
    this.view3d.position.set(-OVERSCAN);
    this.view3d.setSize(size.w, size.h);
    const { camera } = this.view3d;
    if (pose !== undefined) {
      // The same picture in the larger rectangle: a wider view, slid by the same px.
      camera.fov = 2 * Math.atan(Math.tan(pose.fovY / 2) * size.h / h) * 180 / Math.PI;
      camera.position.set(pose.eye.x, pose.eye.y, pose.eye.z);
      camera.quaternion = cameraTurn(pose);
      camera.viewOffset.set(pose.viewOffset.x * w / size.w, pose.viewOffset.y * h / size.h);
      return;
    }
    const { eye, fovY, viewOffset } =
      poseOf({ ...preset, x: preset.x + OVERSCAN, y: preset.y + OVERSCAN }, size);
    camera.fov = fovY * 180 / Math.PI;   // it takes degrees
    camera.position.set(eye.x, eye.y, eye.z);   // before lookAt, which turns it from here
    // The default up, (0, 1, 0), is no use at tilt 0, where the camera looks straight down.
    camera.lookAt({ x: WORLD.w / 2, y: 0, z: WORLD.h / 2 }, { x: 0, y: 0, z: -1 });
    camera.viewOffset.set(viewOffset.x, viewOffset.y);
  }

  // ── the felt and the furniture ───────────────────────────────────────────────

  setFurniture(model: FurnitureModel): void {
    this.room ??= new Room({
      parent: this.view3d.root, images: this.textures.roomImages(), now: () => this.textures.now(),
      ...(this.textures.models !== undefined && { files: this.textures.models }),
    });
    if (this.felt === undefined) {
      const texture = this.textures.bakeFelt();
      const material = new FlatMaterial({ baseColorTexture: texture, alphaMode: 'blend' });
      this.felt = { texture, material };
      layTile(this.view3d.root, this.tile, material, { x: 0, y: 0, w: WORLD.w, h: WORLD.h }, ORDER.felt);
    }
    this.furniture.set(model.shapes, model.labels);
    this.placards.set(model.placardShapes, model.placardLabels);
    this.justSet = true;
    this.queue = undefined;
    this.stale = true;
  }

  frame(dtMs: number): void {
    this.effects.update(dtMs);
    if (dtMs > 0) this.rest(dtMs);
    if (this.stale) {
      this.stale = false;
      this.aimCamera();
      this.furniture.draw(this);
      this.placards.draw(this);
    }
    if (dtMs > 0) this.sharpenSome();
    this.effects.render(this);
  }

  get sharpening(): boolean { return this.queue === undefined || this.queue.length > 0; }

  get loading(): boolean { return this.room?.loading ?? false; }

  /** Take note of how long the camera has stood still, and of a new pixel ratio. */
  private rest(dtMs: number): void {
    const ratio = this.textures.resolution();
    if (ratio !== this.pixelRatio) {
      this.pixelRatio = ratio;
      this.viewId += 1;
      this.queue = undefined;
      for (const key of this.cards.keys()) this.unsharp.add(key);
    }
    this.stillMs = this.moved ? 0 : this.stillMs + dtMs;
    this.moved = false;
  }

  /** Whether the camera is here to stay. A glide to a preset is over with its first still
   *  frame, but at a pose the player stops and goes on all the time. */
  private get settled(): boolean {
    return this.pose === undefined ? this.stillMs > 0 : this.stillMs >= SETTLE_MS && !this.textures.lookHeld();
  }

  /** Raster a few images again for the size they now have, once the camera, or for a badge
   *  its card, stands still. All at once would hold up the frame. */
  private sharpenSome(): void {
    if (this.settled) {
      const start = this.textures.now();
      this.queue ??= this.softImages();
      while (this.queue.length > 0) {
        this.queue.shift()!.raster();
        if (this.textures.now() - start >= RASTER_BUDGET_MS) break;
      }
      // What was just put may still be on the move: see about it in the next frame.
      if (this.justPut.size > 0 || this.justSet) this.queue = undefined;
    }
    this.justPut.clear();
    this.justSet = false;
  }

  /** From the middle of the screen out, as that is where a player points the camera. */
  private softImages(): SoftImage[] {
    const all = [...this.furniture.soft(this), ...(this.justSet ? [] : this.placards.soft(this))];
    for (const key of this.unsharp) {
      if (this.justPut.has(key)) continue;
      const soft = this.cards.get(key)?.soft(this) ?? [];
      this.drawnIn.set(key, this.viewId);
      if (soft.length === 0) this.unsharp.delete(key);
      all.push(...soft);
    }
    const { w, h } = this.viewport;
    const off = ({ at }: SoftImage): number => Math.hypot(at.x - w / 2, at.y - h / 2);
    return all.sort((a, b) => off(a) - off(b));
  }

  // ── lifetime ─────────────────────────────────────────────────────────────────

  *texturesInUse(): Iterable<TextureSource> {
    yield* this.effects.sources();
    for (const card of this.cards.values()) {
      for (const texture of card.textures) yield texture.source;
    }
  }

  destroy(): void {
    this.effects.clear();
    for (const card of this.cards.values()) card.destroy();
    this.cards.clear();
    this.room?.destroy();
    this.view.destroy(FREE_TREE);   // and the 3D scene in it
    this.furniture.destroy();
    this.placards.destroy();
    this.felt?.material.destroy();
    this.felt?.texture.destroy(true);
    this.tile.destroy();
  }
}

/** Where a lying card is on the table. It looks the same after half a turn, so only what is
 *  over that counts of its facing: a card at rest keeps its corners in
 *  screen order. */
function footprint(pose: CardPose): Quad {
  const { width: w, height: h } = pose.texture;
  return cardQuad({ ...pose, facing: pose.facing % Math.PI }, { w, h }, ON_TABLE);
}

/** The box around an outline; nothing around an empty one. */
function boxQuad(outline: readonly Point[]): Quad | undefined {
  if (outline.length === 0) return undefined;
  const { left, top, width, height } = quadBounds(outline);
  const right = left + width, bottom = top + height;
  return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
}
