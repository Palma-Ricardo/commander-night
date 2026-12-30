// Which cards the world renderer is drawing, from the bottom up, and where each one that
// lies on the table is.

import type { Point } from '../../layout/types';
import { pickCard, pointInQuad, type Quad } from './geometry';

export class CardOrder {
  /** Bottom to top: every card put, and any the scene has ordered but not put yet. */
  private keys: readonly string[] = [];
  /** Where each of `keys` is in it. */
  private places = new Map<string, number>();
  /** Of every card put; undefined for one in the air, which no point here finds. */
  private readonly quads = new Map<string, Quad | undefined>();

  /** A card is drawn at `quad`, or in the air without one. One the scene has not
   *  ordered comes in on top. */
  put(key: string, quad: Quad | undefined): void {
    if (!this.quads.has(key) && !this.places.has(key)) this.setKeys([...this.keys, key]);
    this.quads.set(key, quad);
  }

  remove(key: string): void {
    this.quads.delete(key);
    this.setKeys(this.keys.filter(k => k !== key));
  }

  /** See `WorldRenderer.setCardOrder`. Cards it does not name go under those it does. */
  set(keys: readonly string[]): void {
    const named = new Set(keys);
    this.setKeys([...this.keys.filter(k => !named.has(k) && this.quads.has(k)), ...keys]);
  }

  private setKeys(keys: readonly string[]): void {
    this.keys = keys;
    this.places = new Map(keys.map((key, i) => [key, i]));
  }

  quad(key: string): Quad | undefined { return this.quads.get(key); }

  /** Its place from the bottom, counting cards not put yet. */
  indexOf(key: string): number { return this.places.get(key) ?? -1; }

  /** The topmost card whose quad holds a point, which is in whatever the quads are in. */
  topAt(p: Point): string | undefined { return pickCard(p, this.keys, this.quads); }

  /** Every card whose quad does, the top one first. */
  allAt(p: Point): string[] {
    return this.keys.filter(key => {
      const quad = this.quads.get(key);
      return quad !== undefined && pointInQuad(p, quad);
    }).reverse();
  }
}
