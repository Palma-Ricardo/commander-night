// Closing the table while it is still starting up, and a table that fails to start.
// `TableScene.mount` awaits the 3D modules, the renderer, the card back and the mana pips;
// destroy() at any of them must not throw, and neither it nor a failure may leave a canvas,
// ticker or listener behind.
//
// Node has no GPU or DOM, so the renderer and the browser globals are stand-ins.
// Pixi's own Application.destroy and its Resize/Ticker plugins are the real ones:
// they are what threw when destroyed before init() had resolved.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { View3D } from '@pixi/3d';
import { Application, Assets, type Container, RendererType, Texture, TextureSource, Ticker } from 'pixi.js';
import type { ScryfallResolver } from '@night/core';
import { preload3d } from '../src/render/world3d/load';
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

/** Mounts the table on a renderer that has this WebGL. WebGL has noted the errors `before`
 *  already, and notes `glErrors` in the frame that draws the 3D table, which is `render`. */
function setup({
  webgl = 2, render = () => {}, before = [], glErrors = [],
}: { webgl?: number; render?: () => void; before?: number[]; glErrors?: number[] } = {}) {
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

  const rendered = vi.fn(render);
  const has3d = (c: Container): boolean => c instanceof View3D || c.children.some(has3d);
  const renderer = {
    canvas, screen: { width: 800, height: 600 }, resize() {},
    type: RendererType.WEBGL, context: { webGLVersion: webgl }, resolution: 1,
    // The app draws its empty stage as it starts.
    render: ({ container }: { container: Container }) => { if (has3d(container)) rendered(); },
    gl: {
      NO_ERROR: 0, INVALID_OPERATION: 0x502, OUT_OF_MEMORY: 0x505, INVALID_FRAMEBUFFER_OPERATION: 0x506,
      getError: () => before.shift() ?? (rendered.mock.calls.length > 0 ? glErrors.shift() : undefined) ?? 0,
    },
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
  const mounted = scene.mount(parent, resolver);
  return {
    scene, mounted, rendererReady, renderer, rendered, attached, win, canvas, startTicker,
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

// Kept once loaded, so that every test's start is over in a tick.
beforeAll(async () => { await preload3d(); });
beforeEach(() => {
  FakeImage.pending = [];
  paint.room = () => ({ floor: image(), wall: image() });
  // The furniture's files never arrive here.
  vi.spyOn(Assets, 'load').mockReturnValue(new Promise(() => {}) as never);
});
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

/** Lets it start, whatever comes of it. */
async function start(options: Parameters<typeof setup>[0] = {}) {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const t = setup(options);
  t.rendererReady();
  await tick();
  await t.settleImages();
  await t.settleImages();
  return { ...t, warn, result: await t.mounted };
}
const FAILED = [expect.stringMatching(/^\[3d\] /)];

describe('a table that cannot start', () => {
  it('needs WebGL 2', async () => {
    const t = await start({ webgl: 1 });
    expect(t.result).toEqual({ ok: false, cause: 'unsupported' });
    expect(t.warn.mock.calls.map(c => c[0])).toEqual(FAILED);
    t.expectNothingLeft();
  });

  it.each([
    ['the frame throws', { render: () => { throw new Error('no such pipe'); } }, () => {}],
    // Pixi does not throw for a shader that does not compile: the draw is refused.
    ['WebGL refuses the draw', { glErrors: [0x502] }, () => {}],
    ['there is no memory for it', { glErrors: [0x505] }, () => {}],
    ['what it draws to is not whole', { glErrors: [0x506] }, () => {}],
    ['a harmless error comes with a real one', { glErrors: [0x500, 0x502] }, () => {}],
    ['the room cannot be made', {}, () => { paint.room = () => { throw new Error('no 2d context'); }; }],
  ])('says so once and leaves nothing when %s', async (_name, renderer, arrange) => {
    arrange();
    const destroyed = vi.spyOn(World3D.prototype, 'destroy');
    const t = await start(renderer);
    expect(t.result).toEqual({ ok: false, cause: 'start' });
    expect(t.warn.mock.calls.map(c => c[0])).toEqual(FAILED);
    expect(destroyed).toHaveBeenCalledTimes(1);
    t.expectNothingLeft();
  });

  it('leaves nothing even when what was made cannot be freed', async () => {
    vi.spyOn(World3D.prototype, 'destroy').mockImplementation(() => { throw new Error('half made'); });
    const t = await start({ render: () => { throw new Error('no such pipe'); } });
    expect(t.result).toEqual({ ok: false, cause: 'start' });
    expect(t.warn.mock.calls.map(c => c[0])).toEqual(FAILED);
    t.expectNothingLeft();
  });

  it.each([
    ['', () => {}],
    [', not even a world that cannot be freed', () => {
      vi.spyOn(World3D.prototype, 'destroy').mockImplementation(() => { throw new Error('stuck'); });
    }],
  ])('leaves nothing when a later step fails%s', async (_name, arrange) => {
    arrange();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = setup();
    Object.assign(t.scene, { listenToWorld: () => { throw new Error('later'); } });
    t.rendererReady();
    await tick();
    await t.settleImages();
    await t.settleImages();
    await expect(t.mounted).resolves.toEqual({ ok: false, cause: 'start' });
    expect(warn.mock.calls.map(c => c[0])).toEqual(FAILED);
    t.expectNothingLeft();
  });
});

describe('the first frame of the 3D table', () => {
  it('starts it when it is drawn', async () => {
    const t = await start();
    expect(t.result).toEqual({ ok: true });
    expect((t.scene as unknown as { world: unknown }).world).toBeInstanceOf(World3D);
    expect(t.rendered).toHaveBeenCalledTimes(1);
    expect(t.warn).not.toHaveBeenCalled();
    t.scene.destroy();
  });

  it('is followed by a table that knows while the free camera is held', async () => {
    const t = await start();
    const { lookHeld } = (t.scene as unknown as { world: { textures: { lookHeld(): boolean } } }).world.textures;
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
    ['an enum it does not know', [0x500], '0x500'],
    ['a value out of range', [0x501], '0x501'],
    ['a lost context', [0x9242], '0x9242'],
    ['two of them', [0x500, 0x501], '0x500, 0x501'],
  ])('starts it, with one warning, when WebGL notes %s', async (_name, glErrors, named) => {
    const t = await start({ glErrors });
    expect(t.result).toEqual({ ok: true });
    expect(t.warn.mock.calls).toEqual([[expect.stringMatching(new RegExp(`^\\[3d\\].* ${named}$`))]]);
    t.scene.destroy();
  });

  it('is not blamed for errors from before it', async () => {
    const before = [0x502, 0x505];
    const t = await start({ before });
    expect(t.result).toEqual({ ok: true });
    expect(t.warn).not.toHaveBeenCalled();
    expect(before).toEqual([]);
    t.scene.destroy();
  });
});

describe('destroying the scene during startup', () => {
  it('while the 3D table is loading, without a word', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = setup();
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
    expect(await t.mounted).toEqual({ ok: true });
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
