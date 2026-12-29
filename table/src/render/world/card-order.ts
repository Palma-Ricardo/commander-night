// Which cards a world renderer is drawing, from the bottom up, and where each one is on
// the screen. Shared, so that a press finds the same card on the 2D and the 3D table.

import type { Point } from '../../layout/types';
import { WORLD } from '../../layout/world';
import { pickCard, pointInQuad, type Quad } from './geometry';
import type { WorldHit, WorldRenderer } from './WorldRenderer';

export class CardOrder {
  /** Bottom to top: every card put, and any the scene has ordered but not put yet. */
  private keys: readonly string[] = [];
  private readonly quads = new Map<string, Quad>();

  /** A card is drawn at `quad`. One the scene has not ordered comes in on top. */
  put(key: string, quad: Quad): void {
    if (!this.quads.has(key) && !this.keys.includes(key)) this.keys = [...this.keys, key];
    this.quads.set(key, quad);
  }

  remove(key: string): void {
    this.quads.delete(key);
    this.keys = this.keys.filter(k => k !== key);
  }

  /** See `WorldRenderer.setCardOrder`. Cards it does not name go under those it does. */
  set(keys: readonly string[]): void {
    const named = new Set(keys);
    this.keys = [...this.keys.filter(k => !named.has(k) && this.quads.has(k)), ...keys];
  }

  quad(key: string): Quad | undefined { return this.quads.get(key); }

  /** Its place from the bottom, counting cards not put yet. */
  indexOf(key: string): number { return this.keys.indexOf(key); }

  /** The next card above it that has been put. */
  above(key: string): string | undefined {
    return this.keys.slice(this.keys.indexOf(key) + 1).find(k => this.quads.has(k));
  }

  /** See `WorldRenderer.pick`. */
  pick(screen: Point, world: Pick<WorldRenderer, 'toScreen' | 'toWorld'>): WorldHit | undefined {
    const key = pickCard(screen, this.keys, this.quads);
    if (key !== undefined) return { kind: 'card', key };
    const at = pointInQuad(screen, feltQuad(world)) ? world.toWorld(screen) : undefined;
    return at === undefined ? undefined : { kind: 'felt', at };
  }
}

/** The table's four corners on the screen: the trapezoid that makes it read as leaning
 *  back (T4). */
export function feltQuad(world: Pick<WorldRenderer, 'toScreen'>): Quad {
  return [
    world.toScreen({ x: 0, y: 0 }), world.toScreen({ x: WORLD.w, y: 0 }),
    world.toScreen({ x: WORLD.w, y: WORLD.h }), world.toScreen({ x: 0, y: WORLD.h }),
  ];
}
