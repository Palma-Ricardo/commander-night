// Closing the table while it is still starting up. `TableScene.mount` awaits three
// times (renderer, card back, mana pips); destroy() at any of them must not throw
// and must leave no canvas, ticker or listener behind.
//
// Node has no GPU or DOM, so the renderer and the browser globals are stand-ins.
// Pixi's own Application.destroy and its Resize/Ticker plugins are the real ones:
// they are what threw when destroyed before init() had resolved.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { View3D } from '@pixi/3d';
import { Application, Assets, type Container, RendererType, Texture, TextureSource, Ticker } from 'pixi.js';
import type { ScryfallResolver } from '@night/core';
import { World2D } from '../src/render/world/World2D';
import type { RendererKind } from '../src/render/world3d/load';
import { World3D } from '../src/render/world3d/World3D';
import { getActiveScene, TableScene } from '../src/scene/TableScene';

// Painting the felt and the room needs a canvas.
const paint = vi.hoisted(() => ({ room: (): object => ({}) }));
vi.mock('../src/render/world/felt', () => ({ bakeFelt: () => image() }));
vi.mock('../src/render/world3d/room', async original => ({
  ...await original<typeof import('../src/render/world3d/room')>(), bakeRoomImages: () => paint.room(),
}));
const image = (): Texture => new Texture({ source: new TextureSource({ width: 8, height: 8 }) });

/** Records which listeners are still attached. */
class Listeners {
  private readonly live: [string, unknown][] = [];
  addEventListener = (type: string, fn: unknown): void => { this.live.push([type, fn]); };
  removeEventListener = (type: string, fn: unknown): void => {
    const i = this.live.findIndex(([t, f]) => t === type && f === fn);
    if (i >= 0) this.live.splice(i, 1);
  };
  fire(type: string, e: object = {}): void { for (const [t, fn] of [...this.live]) if (t === type) (fn as (e: object) => void)(e); }
  getBoundingClientRect = () => ({ left: 0, top: 0 });
  get types(): string[] { return this.live.map(([t]) => t); }
}

/** Images never decode by themselves; the test settles them. */
class FakeImage {
  static pending: FakeImage[] = [];
  onload?: () => void;
  onerror?: () => void;
  set src(_url: string) { FakeImage.pending.push(this); }
}

const tick = (): Promise<void> => new Promise(r => setImmediate(r));

function setup(wanted: RendererKind = '2d') {
  const win = new Listeners();
  const canvas = new Listeners();
  const attached = new Set<unknown>();
  const parent = {
    clientWidth: 800, clientHeight: 600,
    appendChild: (c: unknown) => attached.add(c),
  } as unknown as HTMLElement;
  let subscribers = 0;
  const resolver = {
    store: { subscribe: () => { subscribers++; return () => { subscribers--; }; } },
  } as unknown as ScryfallResolver;

  vi.stubGlobal('window', { ...win, devicePixelRatio: 1 });
  vi.stubGlobal('addEventListener', win.addEventListener);
  vi.stubGlobal('removeEventListener', win.removeEventListener);
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('Image', FakeImage);

  const renderer = {
    canvas, screen: { width: 800, height: 600 }, resize() {}, render() {},
    destroy: vi.fn((removeView: unknown) => { if (removeView === true) attached.delete(canvas); }),
  };
  let rendererReady!: () => void;
  const gate = new Promise<void>(r => { rendererReady = r; });
  // Application.init with the GPU detection swapped out; the plugins are Pixi's.
  vi.spyOn(Application.prototype, 'init').mockImplementation(async function (this: Application, options) {
    await gate;
    this.renderer = renderer as unknown as Application['renderer'];
    for (const p of Application._plugins) p.init.call(this, options ?? {});
  });
  const startTicker = vi.spyOn(Ticker.prototype, 'start');
  const destroyTicker = vi.spyOn(Ticker.prototype, 'destroy');

  const scene = new TableScene();
  const mounted = scene.mount(parent, resolver, wanted);
  return {
    scene, mounted, rendererReady, renderer, attached, win, canvas, startTicker,
    /** Fail every image now loading: the card back first, then the mana pips. */
    settleImages: async () => {
      for (const image of FakeImage.pending.splice(0)) image.onerror?.();
      await tick();
    },
    expectNothingLeft: () => {
      expect([...attached]).toEqual([]);
      expect(win.types).toEqual([]);
      expect(canvas.types).toEqual([]);
      expect(subscribers).toBe(0);
      expect(destroyTicker.mock.contexts).toEqual(startTicker.mock.contexts);
      expect(renderer.destroy).toHaveBeenCalledTimes(1);
      expect(getActiveScene()).toBeNull();
    },
  };
}

beforeEach(() => { FakeImage.pending = []; });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('losing the window ends the drag: its release may never come', async () => {
  const t = setup();
  t.rendererReady();
  await tick();
  await t.settleImages();
  await t.settleImages();
  await t.mounted;
  const inner = t.scene as unknown as { drag?: object; press?: object };
  Object.assign(inner, { drag: { mode: 'move', key: 'c1', objectId: 'c1', moved: false }, press: {} });
  t.win.fire('blur');
  expect([inner.drag, inner.press]).toEqual([undefined, undefined]);
  t.scene.destroy();
});

it.each([['mouse', { x: 30, y: 40 }], ['pen', undefined]])('a lifted %s leaves the pointer at %o', async (pointerType, left) => {
  const t = setup();
  t.rendererReady();
  await tick();
  await t.settleImages();
  await t.settleImages();
  await t.mounted;
  const inner = t.scene as unknown as { pointer?: object };
  t.canvas.fire('pointermove', { clientX: 30, clientY: 40, buttons: 1 });
  expect(inner.pointer).toEqual({ x: 30, y: 40 });
  t.win.fire('pointerup', { pointerType, clientX: 30, clientY: 40 });
  expect(inner.pointer).toEqual(left);
  t.scene.destroy();
});

it.each(['pointerup', 'pointercancel', 'blur'])('a press anywhere on the canvas is held until %s', async end => {
  const t = setup();
  t.rendererReady();
  await tick();
  await t.settleImages();
  await t.settleImages();
  await t.mounted;
  const inner = t.scene as unknown as { buttonHeld: boolean };
  t.canvas.fire('pointerdown');
  expect(inner.buttonHeld).toBe(true);
  t.win.fire(end);
  expect(inner.buttonHeld).toBe(false);
  t.scene.destroy();
});

it('is the 2D table, and says so, when the 3D one cannot start', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const t = setup('3d');   // on a renderer without WebGL 2
  t.rendererReady();
  await tick();
  await t.settleImages();
  await t.settleImages();
  await t.mounted;
  const inner = t.scene as unknown as { world: unknown; textures: { mipmaps: boolean } };
  expect(t.scene.renderer).toBe('2d');
  expect(inner.world).toBeInstanceOf(World2D);
  expect(inner.textures.mipmaps).toBe(false);
  expect(warn.mock.calls.map(c => c[0])).toEqual(['[3d] could not start the 3D table, using the 2D one']);
  t.scene.destroy();
});

describe('a 3D table that starts but fails at its first frame', () => {
  /** Mounts the 3D table on a renderer that has WebGL 2, then waits for whatever comes.
   *  WebGL has noted the errors `before` already, and notes `glErrors` in the frame. */
  async function start({ render = () => {}, before = [] as number[], glErrors = [] as number[] } = {}) {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = setup('3d');
    const rendered = vi.fn(render);
    const has3d = (c: Container): boolean => c instanceof View3D || c.children.some(has3d);
    Object.assign(t.renderer, {
      type: RendererType.WEBGL, context: { webGLVersion: 2 }, resolution: 1,
      // The app draws its empty stage as it starts.
      render: ({ container }: { container: Container }) => { if (has3d(container)) rendered(); },
      gl: {
        NO_ERROR: 0, INVALID_OPERATION: 0x502, OUT_OF_MEMORY: 0x505, INVALID_FRAMEBUFFER_OPERATION: 0x506,
        getError: () => before.shift() ?? (rendered.mock.calls.length > 0 ? glErrors.shift() : undefined) ?? 0,
      },
    });
    t.rendererReady();
    // Its modules load in their own time: go by the art, which is asked for after them.
    await vi.waitFor(() => { expect(FakeImage.pending).toHaveLength(1); }, { interval: 1, timeout: 10_000 });
    await t.settleImages();
    await t.settleImages();
    await t.mounted;
    const { world, textures } = t.scene as unknown as { world: unknown; textures: { mipmaps: boolean } };
    return { ...t, warn, rendered, world, textures };
  }
  const NO_3D = ['[3d] could not start the 3D table, using the 2D one'];

  beforeEach(() => {
    paint.room = () => ({ floor: image(), wall: image() });
    // The furniture's files never arrive here.
    vi.spyOn(Assets, 'load').mockReturnValue(new Promise(() => {}) as never);
  });

  it('is the 3D table when the frame is drawn', async () => {
    const t = await start();
    expect(t.scene.renderer).toBe('3d');
    expect(t.rendered).toHaveBeenCalledTimes(1);
    expect(t.warn).not.toHaveBeenCalled();
    t.scene.destroy();
  });

  it('tells the 3D table while the free camera is held', async () => {
    const t = await start();
    const { lookHeld } = (t.world as { textures: { lookHeld(): boolean } }).textures;
    const look = t.scene as unknown as {
      lookDown(e: object, p: object): boolean; lookMove(e: object, p: object): boolean; endLook(): void;
    };
    expect(lookHeld()).toBe(false);
    look.lookDown({ button: 2, pointerType: 'mouse' }, { x: 5, y: 5 });
    look.lookMove({ buttons: 2 }, { x: 90, y: 5 });
    expect(lookHeld()).toBe(true);
    look.endLook();
    expect(lookHeld()).toBe(false);
    t.scene.destroy();
  });

  it.each([
    ['the frame throws', { render: () => { throw new Error('no such pipe'); } }, () => {}],
    // Pixi does not throw for a shader that does not compile: the draw is refused.
    ['WebGL refuses the draw', { glErrors: [0x502] }, () => {}],
    ['there is no memory for it', { glErrors: [0x505] }, () => {}],
    ['what it draws to is not whole', { glErrors: [0x506] }, () => {}],
    ['a harmless error comes with a real one', { glErrors: [0x500, 0x502] }, () => {}],
    ['the room cannot be made', {}, () => { paint.room = () => { throw new Error('no 2d context'); }; }],
  ])('is the 2D one, with one warning, when %s', async (_name, renderer, arrange) => {
    arrange();
    const destroyed = vi.spyOn(World3D.prototype, 'destroy');
    const t = await start(renderer);
    expect(t.scene.renderer).toBe('2d');
    expect(t.world).toBeInstanceOf(World2D);
    expect(t.textures.mipmaps).toBe(false);
    expect(t.warn.mock.calls.map(c => c[0])).toEqual(NO_3D);
    expect(destroyed).toHaveBeenCalledTimes(1);
    t.scene.destroy();
  });

  it.each([
    ['an enum it does not know', [0x500], '0x500'],
    ['a value out of range', [0x501], '0x501'],
    ['a lost context', [0x9242], '0x9242'],
    ['two of them', [0x500, 0x501], '0x500, 0x501'],
  ])('stays the 3D one, with one warning, when WebGL notes %s', async (_name, glErrors, named) => {
    const t = await start({ glErrors });
    expect(t.scene.renderer).toBe('3d');
    expect(t.warn.mock.calls).toEqual([[expect.stringMatching(new RegExp(`^\\[3d\\].* ${named}$`))]]);
    t.scene.destroy();
  });

  it('is not blamed for errors from before its frame', async () => {
    const before = [0x502, 0x505];
    const t = await start({ before });
    expect(t.scene.renderer).toBe('3d');
    expect(t.warn).not.toHaveBeenCalled();
    expect(before).toEqual([]);
    t.scene.destroy();
  });

  it('is the 2D one even when what was made cannot be freed', async () => {
    vi.spyOn(World3D.prototype, 'destroy').mockImplementation(() => { throw new Error('half made'); });
    const t = await start({ render: () => { throw new Error('no such pipe'); } });
    expect(t.scene.renderer).toBe('2d');
    expect(t.warn.mock.calls.map(c => c[0])).toEqual(NO_3D);
    t.scene.destroy();
  });
});

describe('destroying the scene during startup', () => {
  it('while the 3D table is loading, without a word', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = setup('3d');
    let gone = false;
    t.renderer.destroy.mockImplementation(() => { gone = true; t.attached.clear(); });
    Object.defineProperties(t.renderer, {
      type: { value: RendererType.WEBGL },
      // Read as the 3D table starts, just before it waits for its modules.
      context: { get: () => { queueMicrotask(() => { t.scene.destroy(); }); return { webGLVersion: 2 }; } },
      // Pixi's own throws too once the renderer has been destroyed.
      resolution: { get: () => { if (gone) throw new Error('destroyed'); return 1; } },
    });
    t.rendererReady();
    await t.mounted;
    expect(gone).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    t.expectNothingLeft();
  });

  it('while the renderer is starting', async () => {
    const t = setup();
    t.scene.destroy();
    t.rendererReady();
    await t.mounted;
    expect(FakeImage.pending).toEqual([]);   // stopped there: no art requested
    t.expectNothingLeft();
  });

  it('while the card back is loading', async () => {
    const t = setup();
    t.rendererReady();
    await tick();
    expect(FakeImage.pending).toHaveLength(1);
    t.scene.destroy();
    t.expectNothingLeft();                   // released at once, not when the art lands
    await t.settleImages();
    await t.mounted;
    t.expectNothingLeft();
  });

  it('while the mana pips are loading', async () => {
    const t = setup();
    t.rendererReady();
    await tick();
    await t.settleImages();
    expect(FakeImage.pending.length).toBeGreaterThan(1);
    t.scene.destroy();
    t.expectNothingLeft();
    await t.settleImages();
    await t.mounted;
    t.expectNothingLeft();
  });

  it('after startup, twice', async () => {
    const t = setup();
    t.rendererReady();
    await tick();
    await t.settleImages();
    await t.settleImages();
    await t.mounted;
    expect(getActiveScene()).toBe(t.scene);
    expect(t.attached.size).toBe(1);
    expect(t.win.types).toContain('pointerup');
    expect(t.startTicker).toHaveBeenCalled();
    t.scene.destroy();
    t.scene.destroy();
    t.expectNothingLeft();
  });
});
