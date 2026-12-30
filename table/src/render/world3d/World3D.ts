// The table drawn as a real 3D scene, with the camera that the 2D projection describes
// (camera3d.ts), so both worlds put the same table point on the same pixel, or with the
// free camera's (camera/pose.ts) while a shot has a pose. Where a thing is on the screen
// and what is under the pointer come from the math behind the camera in use, never from
// the 3D library's own picking.
//
// Imports `@pixi/3d`, so nothing in the main bundle may import this module: load.ts does,
// on demand.

import { FlatMaterial, PlaneGeometry, View3D } from '@pixi/3d';
import { Container, type Text, type Texture, type TextureSource } from 'pixi.js';
import { depthScaleAt, sameShot, screenToWorld, worldToScreen } from '../../camera/camera';
import {
  FAR, NEAR, project, projectFace, unproject, type CameraPose, type CameraShot, type Projected,
} from '../../camera/pose';
import type { Point, Rect, Size } from '../../layout/types';
import { WORLD } from '../../layout/world';
import type { FurnitureModel } from '../../scene/furniture';
import { rectContains, type Projector } from '../../scene/interaction';
import { samePose, type CardPose } from '../card-pose';
import { Effects } from '../Effects';
import { FREE_TREE } from '../free';
import { CardOrder } from '../world/card-order';
import { cardQuad, quadBounds, type Quad } from '../world/geometry';
import type { WorldHit, WorldRenderer } from '../world/WorldRenderer';
import { camera3d, tableToWorld3d } from './camera3d';
import { CARD_STRIDE, CardView3D, SharedBakes, type Bake } from './cards';
import { cameraTurn, layTile, ORDER, SurfaceLayer, type SoftImage, type UprightView } from './surfaces';

/** Screen px drawn past every edge. The 3D view shows nothing outside its own rectangle,
 *  and a screen shake moves that with the stage. Whole px at the usual pixel ratios. */
const OVERSCAN = 24;

/** At a pose, how long the camera stands still before the text is made sharp, */
export const SETTLE_MS = 120;
/** and how much of each frame that may then take. */
export const RASTER_BUDGET_MS = 3;

const TABLE: Rect = { x: 0, y: 0, ...WORLD };
/** Leaves table points as they are. */
const ON_TABLE: Projector = { toScreen: p => p, scaleAt: () => 1 };

export interface World3DTextures {
  /** Makes the felt texture, when the table is first laid; it is ours to free. */
  bakeFelt(): Texture;
  /** Makes a label's image at so many device px per text px, ours to free too. */
  labelTexture(text: Text, resolution: number): Texture;
  /** Sends an image to the GPU now, not when it is first drawn. */
  upload(texture: Texture): void;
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

export class World3D implements WorldRenderer, UprightView {
  readonly view = new Container();
  /** Still drawn flat, over the 3D view, and projected through this renderer. */
  readonly effects = new Effects(true);
  private readonly view3d: View3D;
  private readonly tile = new PlaneGeometry({ flipV: true });   // 1×1, for every surface
  private felt?: { texture: Texture; material: FlatMaterial };
  private readonly furniture: SurfaceLayer;
  /** Above the cards whatever their height, so no card can hide a life total. */
  private readonly placards: SurfaceLayer;
  private readonly cards = new Map<string, CardView3D>();
  /** Its quads are where the cards lie on the table. */
  private readonly order = new CardOrder();
  private readonly bakes: SharedBakes;
  /** Cards drawn since their badges were last made sharp, and those of them drawn since
   *  the last frame, which may still be on the move. */
  private readonly unsharp = new Set<string>();
  private readonly justPut = new Set<string>();
  private shot: CameraShot = { preset: { x: 0, y: 0, scale: 1, tilt: 0 } };
  viewport: Size = { w: 1, h: 1 };
  /** The camera or the furniture has changed since the last `frame`. */
  private stale = true;
  /** The camera has moved since the last frame that took time. */
  private moved = true;
  /** The labels are rastered for the camera as it is. Only ever true at a preset. */
  private sharp = false;
  /** How long the camera has stood still. */
  private stillMs = 0;
  /** At a pose, what is still to be rastered for the camera as it is, next first.
   *  Undefined until the camera settles, and when something has changed since. */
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
    const raster = (text: Text, resolution: number): Texture => {
      const texture = textures.labelTexture(text, resolution);
      // At a pose, so that the time it takes counts in the budget. Many at once, as at a
      // preset, are quicker sent when they are drawn.
      if (this.pose !== undefined) textures.upload(texture);
      return texture;
    };
    this.furniture = new SurfaceLayer(root, this.tile, raster, ORDER.furniture, true);
    this.placards = new SurfaceLayer(root, this.tile, raster, ORDER.placards, false);
    this.view.addChild(this.view3d, this.effects.worldFx);
  }

  // ── cards ────────────────────────────────────────────────────────────────────

  putCard(key: string, pose: CardPose): void {
    this.order.put(key, cardQuad(pose, { w: pose.texture.width, h: pose.texture.height }, ON_TABLE));
    let card = this.cards.get(key);
    // The scene puts every card when any of them moves. One that looks as it did is left
    // alone: drawing it again would take its badges off their whole pixels.
    if (card !== undefined && this.drawnIn.get(key) === this.viewId && samePose(pose, card.pose)) return;
    if (card === undefined) {
      card = new CardView3D(this.view3d.root, this.tile, this.bakes, pose);
      this.cards.set(key, card);
      card.order(this.placeOf(key));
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
    for (const [key, card] of this.cards) card.order(this.placeOf(key));
  }

  private placeOf(key: string): number { return ORDER.cards + CARD_STRIDE * this.order.indexOf(key); }

  cardQuad(key: string): Quad | undefined {
    const face = this.order.quad(key);
    if (face === undefined) return undefined;
    const { pose, viewport } = this;
    if (pose === undefined || face.every(p => this.scaleAt(p) > 0)) {
      return [this.toScreen(face[0]), this.toScreen(face[1]), this.toScreen(face[2]), this.toScreen(face[3])];
    }
    const seen = projectFace(pose, viewport, face.map(p => tableToWorld3d(p)));
    if (seen.length === 0) return undefined;
    const { left, top, width, height } = quadBounds(seen);
    const right = left + width, bottom = top + height;
    return [{ x: left, y: top }, { x: right, y: top }, { x: right, y: bottom }, { x: left, y: bottom }];
  }

  /** On the table, where a card has a shape even if part of it is behind the eye. */
  pick(screen: Point): WorldHit | undefined {
    const at = this.toWorld(screen);
    if (at === undefined) return undefined;
    const key = this.order.topAt(at);
    if (key !== undefined) return { kind: 'card', key };
    return rectContains(TABLE, at) ? { kind: 'felt', at } : undefined;
  }

  cardsAt(screen: Point): string[] {
    const at = this.toWorld(screen);
    return at === undefined ? [] : this.order.allAt(at);
  }

  // ── the camera ───────────────────────────────────────────────────────────────

  setCamera(shot: CameraShot, viewport: Size): void {
    if (sameShot(shot, this.shot) && viewport.w === this.viewport.w && viewport.h === this.viewport.h) return;
    this.shot = shot;
    this.viewport = viewport;
    this.viewId += 1;
    this.stale = true;
    this.moved = true;
    this.sharp = false;
    this.queue = undefined;
  }

  get pose(): CameraPose | undefined { return this.shot.pose; }

  /** Not a number behind the eye, where `scaleAt` is 0. */
  toScreen(p: Point): Point {
    if (this.pose === undefined) return worldToScreen(this.shot.preset, p);
    const { x, y } = this.projected(this.pose, p) ?? { x: NaN, y: NaN };
    return { x, y };
  }

  scaleAt(p: Point): number {
    if (this.pose === undefined) return this.presetScaleAt(p);
    return this.projected(this.pose, p)?.scale ?? 0;
  }

  presetScaleAt(p: Point): number { return this.shot.preset.scale * depthScaleAt(this.shot.preset, p); }

  toWorld(screen: Point): Point | undefined {
    return this.pose === undefined
      ? screenToWorld(this.shot.preset, screen) : unproject(this.pose, this.viewport, screen);
  }

  private projected(pose: CameraPose, p: Point): Projected | undefined {
    return project(pose, this.viewport, tableToWorld3d(p));
  }

  get tilt(): number { return this.shot.preset.tilt; }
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
    const { position, target, fovY, viewOffset } =
      camera3d({ ...preset, x: preset.x + OVERSCAN, y: preset.y + OVERSCAN }, size);
    camera.fov = fovY * 180 / Math.PI;
    camera.position.set(position.x, position.y, position.z);   // before lookAt, which turns it from here
    camera.lookAt(target, { x: 0, y: 0, z: -1 });
    camera.viewOffset.set(viewOffset.x, viewOffset.y);
  }

  // ── the felt and the furniture ───────────────────────────────────────────────

  setFurniture(model: FurnitureModel): void {
    if (this.felt === undefined) {
      const texture = this.textures.bakeFelt();
      const material = new FlatMaterial({ baseColorTexture: texture, alphaMode: 'blend' });
      this.felt = { texture, material };
      layTile(this.view3d.root, this.tile, material, { x: 0, y: 0, w: WORLD.w, h: WORLD.h }, ORDER.felt);
    }
    this.furniture.set(model.shapes, model.labels);
    this.placards.set(model.placardShapes, model.placardLabels);
    this.queue = undefined;
    this.stale = true;
  }

  frame(dtMs: number): void {
    this.effects.update(dtMs);
    if (dtMs > 0) this.rest(dtMs);
    if (this.stale) {
      this.stale = false;
      this.aimCamera();
      this.furniture.draw(this, this.sharp);
      this.placards.draw(this, this.sharp);
    }
    if (dtMs > 0 && this.pose !== undefined) this.sharpenSome();
    this.effects.render(this);
  }

  /** Take note of a frame's rest. At a preset, raster the text again for the size it now
   *  has, once a frame has passed in which the camera, or for a badge its card, stood
   *  still. Not on every frame of a move. */
  private rest(dtMs: number): void {
    const ratio = this.textures.resolution();
    if (ratio !== this.pixelRatio) {
      this.pixelRatio = ratio;
      this.viewId += 1;
      this.sharp = false;
      this.queue = undefined;
      for (const key of this.cards.keys()) this.unsharp.add(key);
    }
    this.stillMs = this.moved ? 0 : this.stillMs + dtMs;
    this.moved = false;
    if (this.pose !== undefined) return;
    if (this.stillMs > 0 && !this.sharp) this.sharp = this.stale = true;
    for (const key of this.unsharp) {
      if (this.justPut.has(key)) continue;
      this.cards.get(key)?.sharpen(this);
      this.drawnIn.set(key, this.viewId);
      this.unsharp.delete(key);
    }
    this.justPut.clear();
  }

  /** At a pose the camera stops and goes on all the time, and what it stops at is seldom a
   *  size any text has been rastered for. So wait until it has settled, and then raster a
   *  few images a frame. */
  private sharpenSome(): void {
    if (this.stillMs >= SETTLE_MS && !this.textures.lookHeld()) {
      const start = this.textures.now();
      this.queue ??= this.softImages();
      while (this.queue.length > 0) {
        this.queue.shift()!.raster();
        if (this.textures.now() - start >= RASTER_BUDGET_MS) break;
      }
      // Cards just put may still be on the move: see about them in the next frame.
      if (this.justPut.size > 0) this.queue = undefined;
    }
    this.justPut.clear();
  }

  /** From the middle of the screen out, as that is where a player points the camera. */
  private softImages(): SoftImage[] {
    const all = [...this.furniture.soft(this), ...this.placards.soft(this)];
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
    for (const card of this.cards.values()) yield card.texture.source;
  }

  destroy(): void {
    this.effects.clear();
    for (const card of this.cards.values()) card.destroy();
    this.cards.clear();
    this.view.destroy(FREE_TREE);   // and the 3D scene in it
    this.furniture.destroy();
    this.placards.destroy();
    this.felt?.material.destroy();
    this.felt?.texture.destroy(true);
    this.tile.destroy();
  }
}
