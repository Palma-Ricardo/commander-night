// Freeing textures and shapes: the LRU caches must never destroy a texture that is
// still being drawn, and a finished effect or a closed scene must leave nothing
// behind. Real Pixi objects over a stub canvas; nothing here needs a GPU.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DOMAdapter, Graphics, type GraphicsContext, type Renderer, Texture, TextureSource,
} from 'pixi.js';
import type { Card, ScryfallResolver } from '@night/core';
import { CardActor } from '../src/render/CardActor';
import { Effects } from '../src/render/Effects';
import { CardTextures } from '../src/render/textures';
import type { Projector } from '../src/scene/interaction';
import { mkCard } from './helpers';

const DETAIL_CAP = 24;
const ABILITY_CAP = 64;

/** A 2d context that accepts any call; text measures at a fixed advance. */
function stubContext(): CanvasRenderingContext2D {
  const gradient = { addColorStop: () => {} };
  return new Proxy({} as Record<string | symbol, unknown>, {
    get: (t, k) => {
      if (k in t) return t[k];
      if (k === 'measureText') {
        return (s: string) => ({
          width: s.length * 6, actualBoundingBoxLeft: 0, actualBoundingBoxRight: s.length * 6,
          actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2, fontBoundingBoxAscent: 8, fontBoundingBoxDescent: 2,
        });
      }
      if (k === 'createLinearGradient') return () => gradient;
      if (k === 'getImageData') return (_x: number, _y: number, w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) });
      return () => {};
    },
    set: (t, k, v) => { t[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
}

const stubCanvas = (width = 1, height = 1): HTMLCanvasElement => {
  const ctx = stubContext();
  return { width, height, getContext: () => ctx } as unknown as HTMLCanvasElement;
};

const adapter = DOMAdapter.get();
let images: { onload?: () => void; src: string }[] = [];

beforeEach(() => {
  images = [];
  DOMAdapter.set({
    ...adapter,
    createCanvas: stubCanvas as unknown as typeof adapter.createCanvas,
    getCanvasRenderingContext2D: () => class {} as unknown as typeof CanvasRenderingContext2D,
  });
  vi.stubGlobal('document', { createElement: () => stubCanvas() });
  vi.stubGlobal('Image', class {
    width = 488; height = 680; src = ''; crossOrigin = ''; onload?: () => void;
    constructor() { images.push(this); }
  });
});
afterEach(() => { DOMAdapter.set(adapter); vi.unstubAllGlobals(); });

const urlOf = (c: { number: string }): string => `https://cards.scryfall.io/normal/front/${c.number}.jpg`;

const mkTexture = (): Texture => new Texture({ source: new TextureSource({ width: 200, height: 280 }) });

/** CardTextures over a renderer that hands back blank textures, with every card's
 *  art resolved (or none, for the text-frame path). */
function mkTextures(art = true) {
  const targets: { destroyed: boolean }[] = [];
  const sourceOptions: unknown[] = [];
  const renderer = {
    generateTexture: (o: { target?: unknown; textureSourceOptions?: unknown }) => {
      sourceOptions.push(o.textureSourceOptions);
      targets.push((o.target ?? o) as { destroyed: boolean });
      return mkTexture();
    },
  };
  const resolver = {
    resolve: () => {},
    keyOf: (c: { number: string }) => c.number,
    store: { getState: () => ({ images: new Proxy({}, { get: (_t, n) => art ? { status: 'ok', url: urlOf({ number: String(n) }) } : undefined }) }) },
  };
  return {
    textures: new CardTextures(renderer as unknown as Renderer, resolver as unknown as ScryfallResolver),
    targets, sourceOptions,
  };
}

const nth = (n: number, o: Partial<Card> = {}): Card => mkCard(`Card ${n}`, ['INSTANT'], { number: String(n), ...o });

/** Ask for a card's full-res art, finish its decode, and return the cached texture. */
function loadDetail(textures: CardTextures, card: Card): Texture {
  textures.face(card, 'detail');
  images.at(-1)!.onload!();
  return textures.face(card, 'detail');
}

const flat: Projector = { toScreen: p => p, scaleAt: () => 1 };

/** Every GraphicsContext made while `fn` runs is destroyed by the time it returns. */
function contextsDestroyed(fn: () => void): boolean[] {
  const made: GraphicsContext[] = [];
  const spy = vi.spyOn(Graphics.prototype, 'context', 'get').mockImplementation(function (this: Graphics) {
    const ctx = (this as unknown as { _context: GraphicsContext })._context;
    if (ctx !== null && !made.includes(ctx)) made.push(ctx);
    return ctx;
  });
  try { fn(); } finally { spy.mockRestore(); }
  return made.map(c => c.destroyed);
}

describe('mipmaps on a card’s face', () => {
  it.each([true, false])('%s: on its image, and on its baked text frame', on => {
    const { textures, sourceOptions } = mkTextures();
    textures.mipmaps = on;
    const { source } = loadDetail(textures, nth(1));
    expect(source.autoGenerateMipmaps).toBe(on);
    if (on) expect(source.style.mipmapFilter).toBe('linear');   // Pixi's default too, so no test of off
    expect(source.style.maxAnisotropy).toBe(on ? 16 : 1);
    // The frame, shown until the image was in, is made by the renderer, as it is asked to.
    expect(sourceOptions).toEqual([
      on ? { autoGenerateMipmaps: true, mipmapFilter: 'linear', maxAnisotropy: 16 } : undefined,
    ]);
  });
});

describe('texture cache eviction', () => {
  it('drops the least recently used texture once over the cap', () => {
    const { textures } = mkTextures();
    const shown = Array.from({ length: DETAIL_CAP + 1 }, (_, i) => loadDetail(textures, nth(i)));
    expect(shown.map(t => t.destroyed)).toEqual([true, ...Array<boolean>(DETAIL_CAP).fill(false)]);
  });

  it('keeps every texture on screen, even past the cap, and trims once they leave', () => {
    const { textures } = mkTextures();
    const used = new Set<TextureSource>();
    textures.inUse = () => used;
    const shown: Texture[] = [];
    for (let i = 0; i < DETAIL_CAP + 6; i++) {
      const t = loadDetail(textures, nth(i));
      shown.push(t);
      used.add(t.source);
    }
    expect(shown.some(t => t.destroyed)).toBe(false);

    used.clear();
    const newest = loadDetail(textures, nth(999));
    expect(newest.destroyed).toBe(false);
    expect(shown.filter(t => !t.destroyed)).toHaveLength(DETAIL_CAP - 1);
  });

  it('never evicts the texture it is about to hand out', () => {
    const { textures } = mkTextures(false);
    const used = new Set<TextureSource>();
    textures.inUse = () => used;
    for (let i = 0; i < ABILITY_CAP + 3; i++) {
      const t = textures.face(nth(i, { ability: true }));
      expect(t.destroyed).toBe(false);
      used.add(t.source);
    }
  });
});

describe('closing the scene', () => {
  it('frees the baked ability faces', () => {
    const { textures } = mkTextures(false);
    const faces = [1, 2, 3].map(i => textures.face(nth(i, { ability: true })));
    textures.destroy();
    expect(faces.map(t => t.destroyed)).toEqual([true, true, true]);
  });
});

describe('shape data', () => {
  it('is freed with the throwaway tree a text frame, ability face or card back is baked from', () => {
    const { textures, targets } = mkTextures(false);
    const freed = contextsDestroyed(() => {
      textures.face(nth(1, { manaCost: '{2}{W}' }));
      textures.face(nth(2, { ability: true }));
      textures.faceDown();
    });
    expect(targets).toHaveLength(3);
    expect(targets.every(t => t.destroyed)).toBe(true);
    expect(freed.length).toBeGreaterThan(3);
    expect(freed.every(Boolean)).toBe(true);
  });

  it('is freed when an effect finishes, or is cleared mid-flight', () => {
    const freed = contextsDestroyed(() => {
      const fx = new Effects();
      fx.dustRing({ x: 0, y: 0 });
      fx.render(flat);
      fx.update(10_000);
      fx.implosion({ x: 0, y: 0 });
      fx.render(flat);
      fx.clear();
    });
    expect(freed).toEqual([true, true]);
  });

  it('is freed with its card actor, leaving the cached face alone', () => {
    const texture = mkTexture();
    const freed = contextsDestroyed(() => {
      const actor = new CardActor('k', 'id', texture);
      actor.card = nth(1, { types: ['CREATURE'], power: '2', toughness: '2' });
      actor.snapTo({ x: 0, y: 0, rotation: 0, scale: 1, zone: 'battlefield', faceUp: true, tapped: true });
      actor.sparkFlash();
      actor.sparkGlow(0xffffff);
      actor.setHighlight({ color: 0xffffff });
      actor.render(flat);
      actor.destroy();
    });
    expect(freed.length).toBeGreaterThan(3);
    expect(freed.every(Boolean)).toBe(true);
    expect(texture.destroyed).toBe(false);
  });
});

describe('effects that borrow a card texture', () => {
  it('shatter leaves no listeners on the card texture, and does not destroy it', () => {
    const texture = mkTexture();
    const before = texture.source.listenerCount('resize');
    const fx = new Effects();
    fx.shatter(texture, { x: 0, y: 0 }, 1);
    expect(texture.source.listenerCount('resize')).toBe(before + 20);
    fx.update(10_000);
    expect(texture.source.listenerCount('resize')).toBe(before);
    expect(texture.destroyed).toBe(false);
    expect(texture.source.destroyed).toBe(false);
  });

  it('report the texture as in use until they finish', () => {
    const [a, b, c] = [mkTexture(), mkTexture(), mkTexture()];
    const at = { x: 0, y: 0 };
    const fx = new Effects();
    fx.shatter(a, at, 1);
    fx.ghost(b, at, at, 1);
    fx.flyIn(c, at, at, 1);
    fx.dustRing(at);
    expect([...fx.sources()]).toEqual([a.source, b.source, c.source]);
    fx.update(10_000);
    expect([...fx.sources()]).toEqual([]);
  });
});
