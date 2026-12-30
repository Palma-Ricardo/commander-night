// Freeing textures and shapes: the LRU caches must never destroy a texture that is
// still being drawn, and a finished effect or a closed scene must leave nothing
// behind. Real Pixi objects over a stub canvas; nothing here needs a GPU.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CanvasSource, DOMAdapter, Graphics, type GraphicsContext, type Renderer, Texture, TextureSource,
} from 'pixi.js';
import type { Card, GameState, Id, PromptStoreState, ScryfallResolver } from '@night/core';
import { camera, TABLE_VIEW } from '../src/camera/camera';
import { poseOf } from '../src/camera/pose';
import { CardActor } from '../src/render/CardActor';
import { Effects } from '../src/render/Effects';
import { CardTextures } from '../src/render/textures';
import { closeBrowse, toggleBrowse } from '../src/scene/carousel-store';
import type { Projector } from '../src/scene/interaction';
import { FAN_FADE_MS } from '../src/tuning';
import { mkCard, mkPlayer, mkState } from './helpers';
import { mountScene } from './scene-harness';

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

const mkTexture = (options: object = {}): Texture =>
  new Texture({ source: new TextureSource({ width: 200, height: 280, ...options }) });

/** CardTextures over a renderer that hands back blank textures, with every card's
 *  art resolved (or none, for the text-frame path). */
function mkTextures(art = true) {
  const targets: { destroyed: boolean }[] = [];
  const sourceOptions: unknown[] = [];
  const renderer = {
    generateTexture: (o: { target?: unknown; textureSourceOptions?: object }) => {
      sourceOptions.push(o.textureSourceOptions);
      targets.push((o.target ?? o) as { destroyed: boolean });
      return mkTexture(o.textureSourceOptions);
    },
  };
  const resolver = {
    resolve: () => {},
    keyOf: (c: { number: string }) => c.number,
    store: { getState: () => ({ images: new Proxy({}, { get: (_t, n) => art ? { status: 'ok', url: urlOf({ number: String(n) }) } : undefined }) }) },
  };
  return {
    textures: new CardTextures(renderer as unknown as Renderer, resolver as unknown as ScryfallResolver),
    targets, sourceOptions, renderer, resolver,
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

describe('the faces of a scene', () => {
  const card = (id: Id): Card => mkCard(id, ['SORCERY'], { id, number: id });
  /** My hand, one spell on the stack and one card in my graveyard. */
  const table = (hand = ['h1', 'h2'], stacked: Id[] = ['s1']): GameState => {
    const s = mkState(['p1', 'p2'].map(id => mkPlayer(id, id, {
      human: id === 'p1', handSize: 0, commandZone: [], graveyard: id === 'p1' ? [card('g1')] : [],
    })), 'p1', { stack: stacked.map(id => ({ id: `s-${id}`, kind: 'spell', controllerId: 'p1', text: [], card: card(id) })) });
    s.me.hand = hand.map(card);
    return s;
  };
  const PRIORITY = {
    selected: [], inflight: false, cantPay: [],
    pending: { kind: 'priority', promptId: 1, message: '', canPass: true, playable: { h1: [{ kind: 'cast', text: '' }] } },
  } as unknown as PromptStoreState;

  interface Glue {
    textures: CardTextures; screenTextures: CardTextures;
    makeTextures(resolver: ScryfallResolver): void; texturesInUse(): Set<TextureSource>;
    stackMirrors: Map<string, CardActor>; handMirrors: Map<string, CardActor>; carouselActors: Map<string, CardActor>;
    pointer: { x: number; y: number }; tick(ms: number): void; endDrag(e: object): void;
  }

  const VP = { w: 1920, h: 1080 };
  /** The free camera, where the whole table's view has it. My hand's fan is there with it only. */
  const FREE = poseOf(camera(TABLE_VIEW, VP), VP);

  function mount({ free = false } = {}) {
    const t = mountScene(mkTexture());
    const { renderer, resolver } = mkTextures();
    const glue = t.scene as unknown as Glue;
    (t.inner.app as { renderer: unknown }).renderer = renderer;
    glue.makeTextures(resolver as unknown as ScryfallResolver);
    t.scene.present(table());
    t.scene.setPrompt(PRIORITY);
    t.scene.showTable();
    if (free) t.inner.director.setFreePose(FREE);
    const run = (ms: number): void => { for (let i = 0; i < ms; i += 16) glue.tick(16); };
    run(1000);
    const actor = (id: Id): CardActor => [...t.inner.actors.values()].find(a => a.objectId === id)!;
    return { ...t, glue, run, actor };
  }
  const settleArt = (which: (i: { src: string }) => boolean = () => true): void => {
    for (const i of images.splice(0)) if (which(i)) i.onload!(); else images.push(i);
  };
  const smooth = (a: CardActor | undefined): boolean => a!.faceTexture.source.autoGenerateMipmaps;
  const isArt = (a: CardActor | undefined): boolean => a!.faceTexture.source instanceof CanvasSource;
  afterEach(() => { closeBrowse(); });

  it('are plain on the screen and smooth on the 3D table, before and after the art is in', () => {
    const t = mount({ free: true });
    toggleBrowse({ playerId: 'p1', zone: 'graveyard' });
    t.scene.present(table());
    t.run(400);
    for (const art of [false, true]) {
      if (art) settleArt();
      const onScreen = [t.actor('h1'), t.glue.stackMirrors.get(t.actor('s1').key), [...t.glue.carouselActors.values()][0]];
      const onTable = [t.actor('s1'), t.glue.handMirrors.get('h1'), t.actor('g1')];
      expect(onScreen.map(isArt)).toEqual([art, art, art]);
      expect(onTable.map(isArt)).toEqual([art, art, art]);
      expect(onScreen.map(smooth)).toEqual([false, false, false]);
      expect(onTable.map(smooth)).toEqual([true, true, true]);
      t.run(100);                                      // painted, each still has its own
      expect(onScreen.map(smooth)).toEqual([false, false, false]);
      expect(onTable.map(smooth)).toEqual([true, true, true]);
    }
    // A card of the pile is small, and leaves the few places for the big faces alone.
    expect(t.actor('s1').faceTexture).toBe(t.glue.textures.face(card('s1'), 'table'));
  });

  it('change as a card crosses the hand’s line, never to its text frame', () => {
    const t = mount();
    settleArt();
    const h1 = t.actor('h1');
    const plain = h1.faceTexture;
    const set = vi.spyOn(h1, 'setTexture');
    const { left, top, width, height } = t.boundsOf(h1);
    const at = { x: left + width / 2, y: top + height / 2 };
    t.glue.pointer = at;
    t.emit(h1, 'pointerdown', { button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse', global: at });
    t.glue.pointer = { x: at.x, y: 500 };
    t.glue.tick(16);
    expect(h1.space).toBe('world');
    expect(h1.faceTexture).toBe(plain);                // lent, as the table had not asked for it yet
    settleArt();
    expect([smooth(h1), isArt(h1)]).toEqual([true, true]);
    t.scene.present(table(['h1', 'h2', 'h3']));        // the table changes under the hold
    expect(smooth(h1)).toBe(true);
    t.glue.pointer = at;
    t.glue.tick(16);
    expect(h1.space).toBe('screen');
    expect(h1.faceTexture).toBe(plain);
    expect(set.mock.calls.every(([face]) => face.source instanceof CanvasSource)).toBe(true);
    t.glue.endDrag({ clientX: at.x, clientY: at.y });
  });

  it('are lent by the other cache until the art for each arrives', () => {
    const t = mount({ free: true });
    t.run(100);
    // The two caches ask for the same picture, the row's before the fan's.
    const [first, second] = images.filter(i => i.src.includes('/h1.jpg'));
    const fan = t.glue.handMirrors.get('h1');
    second!.onload!();
    const lent = t.actor('h1').faceTexture;
    expect(lent).toBe(fan!.faceTexture);
    expect([isArt(fan), smooth(fan)]).toEqual([true, true]);
    t.glue.tick(16);                                   // painting does not undo it
    expect([t.actor('h1').faceTexture, fan!.faceTexture]).toEqual([lent, lent]);
    first!.onload!();
    expect([isArt(t.actor('h1')), smooth(t.actor('h1'))]).toEqual([true, false]);
    expect(fan!.faceTexture).toBe(lent);
  });

  it('are asked for though one is lent, and one that is lent is not evicted', () => {
    const t = mount();
    settleArt();
    const g1 = t.glue.textures.face(card('g1'));       // seen on the table alone so far
    toggleBrowse({ playerId: 'p1', zone: 'graveyard' });
    t.scene.present(table());
    t.run(400);
    const browsed = [...t.glue.carouselActors.values()][0]!;
    expect(browsed.faceTexture).toBe(g1);
    expect(images.filter(i => i.src.includes('/g1.jpg'))).toHaveLength(1);
    t.actor('g1').setTexture(mkTexture());             // the browsed card alone still draws it
    const mine = images.splice(0);
    for (let n = 0; n < 300; n++) { t.glue.textures.face(nth(n)); images.splice(0).forEach(i => i.onload!()); }
    expect(g1.destroyed).toBe(false);
    for (const i of mine) i.onload!();
    expect(browsed.faceTexture).not.toBe(g1);
    expect([isArt(browsed), smooth(browsed)]).toEqual([true, false]);  });

  it('are spared by either cache while they are on the screen or the table', () => {
    const t = mount({ free: true });
    settleArt();
    const seen = [t.actor('h1'), t.glue.stackMirrors.get(t.actor('s1').key)!, t.glue.handMirrors.get('h1')!, t.actor('s1')];
    const used = t.glue.texturesInUse();
    for (const a of seen) expect(used.has(a.faceTexture.source)).toBe(true);
    for (const cache of [t.glue.textures, t.glue.screenTextures]) {
      expect(cache.inUse!()).toEqual(used);
      const faces = Array.from({ length: 300 }, (_, n) => {
        cache.face(nth(n));
        settleArt();
        return cache.face(nth(n));
      });
      expect(faces[0]!.destroyed).toBe(true);          // it did evict
    }
    expect(seen.map(a => a.faceTexture.destroyed)).toEqual([false, false, false, false]);
  });

  it('are freed with the scene, in both caches', () => {
    const t = mount({ free: true });
    settleArt();
    const faces = [t.actor('h1'), t.glue.handMirrors.get('h1')!].map(a => a.faceTexture);
    (t.inner.app as { destroy: unknown }).destroy = () => {};
    t.scene.destroy();
    expect(faces.map(f => f.destroyed)).toEqual([true, true]);
  });

  describe('in my hand’s fan', () => {
    const HAND = ['h1', 'h2', 'h3'];
    const asksOf = (id: Id): number => images.filter(i => i.src.includes(`/${id}.jpg`)).length;
    const fan = (t: ReturnType<typeof mount>): CardActor[] => [...t.glue.handMirrors.values()];

    it('are not asked for at a preset view, where there is no fan', () => {
      const t = mount();
      const asked = vi.spyOn(t.glue.textures, 'face');
      t.scene.present(table(HAND), [{ k: 'move', objectId: 'h3', from: { zone: 'library', playerId: 'p1' }, to: { zone: 'hand', playerId: 'p1' }, verb: 'draw' } as never]);
      t.scene.setHandOrder(['h3', 'h1', 'h2']);
      t.run(1000);
      expect(HAND.map(asksOf)).toEqual([1, 1, 1]);     // the row's
      settleArt();                                     // which has every card seen to again
      t.run(100);
      expect(asked.mock.calls.map(([c]) => c.id).filter(id => HAND.includes(id))).toEqual([]);
      expect(fan(t)).toHaveLength(3);
      for (const id of HAND) expect(t.glue.handMirrors.get(id)!.faceTexture).toBe(t.actor(id).faceTexture);
      const used = t.glue.texturesInUse();
      t.glue.handMirrors.clear();
      expect(t.glue.texturesInUse()).toEqual(used);    // the fan holds nothing of its own
    });

    it('are the row’s from the first frame of the free camera, then its own, and never a text frame', () => {
      const t = mount();
      settleArt();
      const set = fan(t).map(card => vi.spyOn(card, 'setTexture'));
      const put = vi.spyOn(t.inner.world, 'putCard');
      t.inner.director.setFreePose(FREE);
      t.glue.tick(16);
      expect(['h1', 'h2'].map(asksOf)).toEqual([1, 1]);
      for (const id of ['h1', 'h2']) {
        expect(t.glue.handMirrors.get(id)!.alpha).toBeGreaterThan(0);
        expect(t.glue.handMirrors.get(id)!.faceTexture).toBe(t.actor(id).faceTexture);
      }
      t.run(FAN_FADE_MS + 50);
      settleArt();
      t.run(50);
      expect(fan(t).map(smooth)).toEqual([true, true]);
      expect(['h1', 'h2'].map(id => smooth(t.actor(id)))).toEqual([false, false]);
      expect(set.flatMap(s => s.mock.calls).every(([face]) => face.source instanceof CanvasSource)).toBe(true);
      const drawn = put.mock.calls.filter(([key]) => t.glue.handMirrors.has(key)).map(([, pose]) => pose.texture);
      expect(drawn.length).toBeGreaterThan(0);
      expect(drawn.every(face => face.source instanceof CanvasSource)).toBe(true);
    });

    it('are free to go once it has faded out, and not before', () => {
      const t = mount({ free: true });
      settleArt();
      t.run(50);
      const own = fan(t).map(card => card.faceTexture);
      expect(own.map(face => face.source.autoGenerateMipmaps)).toEqual([true, true]);
      const held = (): boolean[] => own.map(face => t.glue.texturesInUse().has(face.source));
      t.scene.showTable();
      t.glue.tick(FAN_FADE_MS / 2);
      expect(held()).toEqual([true, true]);
      t.run(FAN_FADE_MS);
      expect(held()).toEqual([false, false]);
      for (let n = 0; n < 300; n++) { t.glue.textures.face(nth(n)); settleArt(); }
      expect(own.map(face => face.destroyed)).toEqual([true, true]);
      // Back again, it borrows and asks as it did at first.
      t.inner.director.setFreePose(FREE);
      t.glue.tick(16);
      expect(fan(t).map(card => card.faceTexture.destroyed)).toEqual([false, false]);
      expect(fan(t).map(isArt)).toEqual([true, true]);
      expect(['h1', 'h2'].map(asksOf)).toEqual([1, 1]);
    });

    it('come with a card that joins it while it is there', () => {
      const t = mount({ free: true });
      settleArt();
      t.scene.present(table(HAND));
      expect(asksOf('h3')).toBe(2);
      settleArt();
      expect(smooth(t.glue.handMirrors.get('h3'))).toBe(true);
    });
  });
});
