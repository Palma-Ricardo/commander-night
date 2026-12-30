// What a table that cannot start says about it: a cause for each way to fail, one `[3d]`
// warning, and never a rejection. Every test takes fresh modules, because the 3D ones are
// asked for once and kept. What a failure leaves behind is in scene-teardown.test.ts.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScryfallResolver } from '@night/core';

const CHUNKS = [
  '@pixi/3d', '../src/render/world3d/World3D', '../src/render/world3d/surfaces', '../src/render/world3d/cards',
  '../src/render/world3d/room', '../src/render/world3d/room-models',
];
const lose = (chunk: string): void => { vi.doMock(chunk, () => { throw new Error('chunk missing'); }); };

/** Mounts a table in a host that takes note of what it is given. */
async function mount() {
  const { Application, DOMAdapter } = await import('pixi.js');
  const { TableScene } = await import('../src/scene/TableScene');
  const init = vi.spyOn(Application.prototype, 'init');
  const appendChild = vi.fn();
  const scene = new TableScene();
  return {
    scene, init, appendChild, DOMAdapter,
    start: () => scene.mount({ appendChild } as unknown as HTMLElement, {} as ScryfallResolver),
  };
}

let warn: ReturnType<typeof vi.spyOn>;
const warnings = (): string[] => warn.mock.calls.map((c: unknown[]) => String(c[0]));

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  // A chunk still loading belongs to this test: let it end here, lost or not, so that it
  // can't land in the next test's fresh modules.
  await Promise.allSettled(CHUNKS.map(chunk => import(/* @vite-ignore */ chunk)));
  for (const chunk of CHUNKS) vi.doUnmock(chunk);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a chunk that does not load', () => {
  it.each(CHUNKS)('%s is a failed download, found before there is an app', async chunk => {
    lose(chunk);
    await expect(import(/* @vite-ignore */ chunk), 'the chunk is lost').rejects.toThrow();
    const t = await mount();
    await expect(t.start()).resolves.toEqual({ ok: false, cause: 'download' });
    expect(warnings()).toEqual([expect.stringMatching(/^\[3d\] /)]);
    expect(t.init).not.toHaveBeenCalled();
    expect(t.appendChild).not.toHaveBeenCalled();
  });

  it('says nothing for a table that was closed meanwhile', async () => {
    lose(CHUNKS[1]!);
    const t = await mount();
    const started = t.start();
    t.scene.destroy();
    await expect(started).resolves.toEqual({ ok: true });
    expect(warn).not.toHaveBeenCalled();
  });

  it('is no unhandled rejection before a table asks for it', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      lose(CHUNKS[1]!);
      const { preload3d } = await import('../src/render/world3d/load');
      const settled = vi.fn();
      const modules = preload3d();
      await vi.dynamicImportSettled();
      await new Promise(r => setImmediate(r));   // Node reports after the microtasks
      expect(unhandled).not.toHaveBeenCalled();
      await modules.catch(settled);              // but whoever awaits it is told
      expect(settled).toHaveBeenCalledTimes(1);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('preload3d', () => {
  it('asks for the modules once', async () => {
    const { preload3d } = await import('../src/render/world3d/load');
    expect(preload3d()).toBe(preload3d());
    expect(Object.keys(await preload3d())).toEqual(expect.arrayContaining(['World3D', 'rasterLabel', 'bakePicture']));
  });
});

describe('a Pixi app that does not start', () => {
  /** `contexts` are the kinds a canvas of this browser can make. It has no WebGPU:
   *  Pixi keeps that answer for good, so the browser that has it is in table-start-webgpu.test.ts. */
  async function start(contexts: string[]) {
    const t = await mount();
    t.init.mockRejectedValue(new Error('no such luck'));
    const adapter = t.DOMAdapter.get();
    vi.spyOn(adapter, 'createCanvas').mockReturnValue({
      getContext: (kind: string) => (contexts.includes(kind) ? { getExtension: () => null } : null),
    } as never);
    vi.spyOn(adapter, 'getNavigator').mockReturnValue({ userAgent: '' } as never);
    const result = await t.start();
    expect(warnings()).toEqual([expect.stringMatching(/^\[3d\] /)]);
    // The cause, and what really went wrong, which is all a console that prints no `cause` has.
    expect(String(warn.mock.calls[0]![1])).toBe(`Error: ${(result as { cause: string }).cause}: no such luck`);
    expect(t.init).toHaveBeenCalledTimes(1);   // no second try without the 3D library
    expect(t.appendChild).not.toHaveBeenCalled();
    return result;
  }

  // Pixi fetches its own renderer and the 3D library's backend inside `init`.
  it('missed a chunk, where the browser has WebGL 2', async () => {
    expect(await start(['webgl', 'webgl2'])).toEqual({ ok: false, cause: 'download' });
  });

  it.each([['WebGL 1 alone', ['webgl']], ['no WebGL', []]])('has nothing to draw with, where the browser has %s', async (_name, contexts) => {
    expect(await start(contexts)).toEqual({ ok: false, cause: 'unsupported' });
  });
});
