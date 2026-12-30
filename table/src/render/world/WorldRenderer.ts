// What draws the table and everything on it: the felt, the furniture, the cards lying
// there and the effects among them. The scene decides what is where, in table
// coordinates, and a renderer puts it on the screen. The scene keeps the screen-space
// layers (the hand, the stack pile, the carousel, ScreenEffects), which go on top.

import type { Container, Texture, TextureSource } from 'pixi.js';
import type { CameraShot } from '../../camera/pose';
import type { Point, Size } from '../../layout/types';
import type { FurnitureModel } from '../../scene/furniture';
import type { Projector } from '../../scene/interaction';
import type { CardPose } from '../card-pose';
import type { Quad } from './geometry';

/** What is under a point of the screen: a card, else the bare table (`at` in table
 *  coordinates). Furniture is no hit of its own: the scene reads it from `at`. */
export type WorldHit = { kind: 'card'; key: string } | { kind: 'felt'; at: Point };

export interface WorldRenderer extends Projector {
  /** Everything the renderer draws; the bottom of the stage. The scene listens for the
   *  pointer here, and asks `pick` what it met: nothing inside is an event target. */
  readonly view: Container;
  /** Whether a card can have a height and stand: the 3D table. */
  readonly deep: boolean;
  readonly effects: WorldEffects;

  /** Draw a card, creating it if the key is new. */
  putCard(key: string, pose: CardPose): void;
  /** Stop drawing a card and free its view. */
  removeCard(key: string): void;
  /** Bottom to top. It may name cards not put yet, which then come in at their place;
   *  a card it does not name comes in on top. */
  setCardOrder(keys: readonly string[]): void;

  setFurniture(model: FurnitureModel): void;
  /** Projections and `putCard` go by it at once; the rest is redrawn by `frame`. */
  setCamera(shot: CameraShot, viewport: Size): void;
  /** Where a card's face is on the screen, as last put. Undefined when it is not drawn or
   *  is behind the eye; for one that reaches past the eye, the box of what is in front. */
  cardQuad(key: string): Quad | undefined;
  /** Whether `pick` and `cardsAt` find the cards of my hand's fan (`CardPose.layer` 2). Off
   *  while they fade, when what is behind them counts. */
  offersHand: boolean;
  /** The topmost card at a screen point, else the table there. Undefined off the table. */
  pick(screen: Point): WorldHit | undefined;
  /** Every card at a screen point, the top one first. */
  cardsAt(screen: Point): string[];
  /** The table point under a screen point. Undefined when it is off the table's plane. */
  toWorld(screen: Point): Point | undefined;

  /** The card textures being drawn, which the caches must not evict. */
  texturesInUse(): Iterable<TextureSource>;
  /** Advance the effects and redraw what has changed; 0 only redraws. */
  frame(dtMs: number): void;
  /** Text is still to be drawn again for the size it now has, so the picture will change
   *  though nothing moves. For the harness. */
  readonly sharpening: boolean;
  /** Something that does not hold up play is still to arrive, and will change the picture. */
  readonly loading: boolean;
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
  ghost(texture: Texture, from: Point, to: Point, scale: number, facing?: number): void;
  flyIn(texture: Texture, from: Point, to: Point, scale: number, ttl?: number, facing?: number): void;
  shatter(texture: Texture, world: Point, scale: number): void;
  implosion(world: Point, color?: number): void;
}
