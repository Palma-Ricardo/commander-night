// What draws the table and everything on it: the felt, the furniture, the cards lying
// there and the effects among them. The scene decides what is where, in table
// coordinates, and a renderer puts it on the screen. The scene keeps the screen-space
// layers (the hand, the stack pile, the carousel, ScreenEffects), which go on top.

import type { Container, Texture, TextureSource } from 'pixi.js';
import type { CameraPreset } from '../../camera/camera';
import type { Point, Size } from '../../layout/types';
import type { FurnitureModel } from '../../scene/furniture';
import type { Projector } from '../../scene/interaction';
import type { CardPose } from '../card-pose';
import type { CardView2D } from '../CardView2D';

export interface WorldRenderer extends Projector {
  /** Everything the renderer draws; the bottom of the stage. */
  readonly view: Container;
  /** The bare table, under all the rest: a press on it met no card. */
  readonly felt: Container;
  readonly effects: WorldEffects;

  /** Draw a card, creating it if the key is new. */
  putCard(key: string, pose: CardPose): void;
  /** Stop drawing a card and free its view. */
  removeCard(key: string): void;
  /** A card comes onto the table with the 2D view its actor listens on: draw it with
   *  that one from now on, on top of the other cards. */
  adoptCard(key: string, view: CardView2D): void;
  /** A card leaves the table for the screen, and takes the view it came with. */
  releaseCard(key: string): void;
  /** Bottom to top. */
  setCardOrder(keys: readonly string[]): void;

  setFurniture(model: FurnitureModel): void;
  /** Projections and `putCard` go by it at once; the rest is redrawn by `frame`. */
  setCamera(preset: CameraPreset, viewport: Size): void;
  /** The table point under a screen point. Undefined when it is off the table's plane. */
  toWorld(screen: Point): Point | undefined;

  /** The card textures being drawn, which the caches must not evict. */
  texturesInUse(): Iterable<TextureSource>;
  /** Advance the effects and redraw what has changed; 0 only redraws. */
  frame(dtMs: number): void;
  destroy(): void;
}

/** One-shot effects at points on the table (design §9). See Effects for what each is. */
export interface WorldEffects {
  dustRing(world: Point, scale?: number): void;
  pingRipple(world: Point, color: string): void;
  manaPip(from: Point, to: Point, color: number): void;
  damageNumber(world: Point, amount: number, combat: boolean): void;
  pip(world: Point, text: string, color: number): void;
  impactFlash(world: Point, scale?: number): void;
  attackArrow(from: Point, to: Point, color?: number): void;
  triggerRibbon(from: Point, to: Point, color: number): void;
  ghost(texture: Texture, from: Point, to: Point, scale: number): void;
  flyIn(texture: Texture, from: Point, to: Point, scale: number, ttl?: number): void;
  shatter(texture: Texture, world: Point, scale: number): void;
  implosion(world: Point, color?: number): void;
}
