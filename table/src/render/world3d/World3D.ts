// The table drawn as a real 3D scene, with the camera that the 2D projection describes
// (camera3d.ts), so both worlds put the same table point on the same pixel. Where a
// thing is on the screen and what is under the pointer come from the math World2D uses,
// never from the 3D library's own picking.
//
// Imports `@pixi/3d`, so nothing in the main bundle may import this module: load.ts does,
// on demand.

import { FlatMaterial, PlaneGeometry, View3D } from '@pixi/3d';
import { Container, type Text, type Texture, type TextureSource } from 'pixi.js';
import {
  depthScaleAt, samePreset, screenToWorld, worldToScreen, type CameraPreset,
} from '../../camera/camera';
import type { Point, Size } from '../../layout/types';
import { WORLD } from '../../layout/world';
import type { FurnitureModel } from '../../scene/furniture';
import type { CardPose } from '../card-pose';
import { Effects } from '../Effects';
import { FREE_TREE } from '../free';
import { cardQuad, pickCard, pointInQuad, type Quad } from '../world/geometry';
import type { WorldHit, WorldRenderer } from '../world/WorldRenderer';
import { camera3d } from './camera3d';
import { layTile, ORDER, SurfaceLayer } from './surfaces';

/** The table lies about 1100 to 2000 units from the eye, at every preset. */
const NEAR = 100;
const FAR = 5000;

export interface World3DTextures {
  /** Makes the felt texture, when the table is first laid; it is ours to free. */
  bakeFelt(): Texture;
  /** Makes a label's image, ours to free too. */
  labelTexture(text: Text): Texture;
}

const defaultView = (): View3D => new View3D({ autoResize: true, toneMapping: 'none' });

export class World3D implements WorldRenderer {
  readonly view = new Container();
  /** Still drawn flat, over the 3D view, and projected through this renderer. */
  readonly effects = new Effects();
  private readonly view3d: View3D;
  private readonly tile = new PlaneGeometry({ flipV: true });   // 1×1, for every surface
  private felt?: { texture: Texture; material: FlatMaterial };
  private readonly furniture: SurfaceLayer;
  /** Above the cards whatever their height, so no card can hide a life total. */
  private readonly placards: SurfaceLayer;
  // Cards are not drawn yet, but the scene's questions about them are answered.
  private readonly cards = new Map<string, Texture>();
  private readonly quads = new Map<string, Quad>();
  /** Bottom to top: every card in `cards`, and any the scene has ordered but not put. */
  private order: readonly string[] = [];
  private preset: CameraPreset = { x: 0, y: 0, scale: 1, tilt: 0 };
  private viewport: Size = { w: 1, h: 1 };
  /** The camera or the furniture has changed since the last `frame`. */
  private stale = true;

  /** Throws when the 3D view cannot be made, having made nothing else. */
  constructor(private readonly textures: World3DTextures, makeView: () => View3D = defaultView) {
    this.view3d = makeView();
    const { camera, root } = this.view3d;
    camera.near = NEAR;
    camera.far = FAR;
    const raster = (text: Text): Texture => textures.labelTexture(text);
    this.furniture = new SurfaceLayer(root, this.tile, raster, ORDER.furniture, true);
    this.placards = new SurfaceLayer(root, this.tile, raster, ORDER.placards, false);
    this.view.addChild(this.view3d, this.effects.worldFx);
  }

  // ── cards ────────────────────────────────────────────────────────────────────

  putCard(key: string, pose: CardPose): void {
    if (!this.order.includes(key)) this.order = [...this.order, key];
    this.cards.set(key, pose.texture);
    this.quads.set(key, cardQuad(pose, { w: pose.texture.width, h: pose.texture.height }, this));
  }

  removeCard(key: string): void {
    if (!this.cards.delete(key)) return;
    this.quads.delete(key);
    this.order = this.order.filter(k => k !== key);
  }

  setCardOrder(keys: readonly string[]): void {
    const named = new Set(keys);
    this.order = [...this.order.filter(k => !named.has(k) && this.cards.has(k)), ...keys];
  }

  cardQuad(key: string): Quad | undefined { return this.quads.get(key); }

  pick(screen: Point): WorldHit | undefined {
    const key = pickCard(screen, this.order, this.quads);
    if (key !== undefined) return { kind: 'card', key };
    return pointInQuad(screen, this.feltQuad()) ? { kind: 'felt', at: this.toWorld(screen) } : undefined;
  }

  // ── the camera ───────────────────────────────────────────────────────────────

  setCamera(preset: CameraPreset, viewport: Size): void {
    if (samePreset(preset, this.preset) && viewport.w === this.viewport.w && viewport.h === this.viewport.h) return;
    this.preset = preset;
    this.viewport = viewport;
    this.stale = true;
  }

  toScreen(p: Point): Point { return worldToScreen(this.preset, p); }
  scaleAt(p: Point): number { return this.preset.scale * depthScaleAt(this.preset, p); }
  toWorld(screen: Point): Point { return screenToWorld(this.preset, screen); }

  /** The table's four corners on the screen. */
  private feltQuad(): Quad {
    return [
      this.toScreen({ x: 0, y: 0 }), this.toScreen({ x: WORLD.w, y: 0 }),
      this.toScreen({ x: WORLD.w, y: WORLD.h }), this.toScreen({ x: 0, y: WORLD.h }),
    ];
  }

  private aimCamera(): void {
    const { position, target, fovY, viewOffset } = camera3d(this.preset, this.viewport);
    const { camera } = this.view3d;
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
    this.stale = true;
  }

  frame(dtMs: number): void {
    this.effects.update(dtMs);
    if (this.stale) {
      this.stale = false;
      this.aimCamera();
      this.furniture.drawShapes(this);
      this.placards.drawShapes(this);
    }
    this.effects.render(this);
  }

  // ── lifetime ─────────────────────────────────────────────────────────────────

  *texturesInUse(): Iterable<TextureSource> {
    yield* this.effects.sources();
    for (const texture of this.cards.values()) yield texture.source;
  }

  destroy(): void {
    this.effects.clear();
    this.cards.clear();
    this.view.destroy(FREE_TREE);   // and the 3D scene in it
    this.furniture.destroy();
    this.placards.destroy();
    this.felt?.material.destroy();
    this.felt?.texture.destroy(true);
    this.tile.destroy();
  }
}
