// The WebGPU half of table-start.test.ts, in a file of its own: Pixi asks a browser for WebGPU
// once and keeps the answer, also across `vi.resetModules()`.

import { Application, DOMAdapter } from 'pixi.js';
import { afterEach, expect, it, vi } from 'vitest';
import { startApp } from '../src/render/world3d/load';

afterEach(() => { vi.restoreAllMocks(); });

it('a Pixi app that does not start missed a chunk, where the browser has WebGPU and no WebGL', async () => {
  const why = new Error('no such luck');
  vi.spyOn(Application.prototype, 'init').mockRejectedValue(why);
  const adapter = DOMAdapter.get();
  vi.spyOn(adapter, 'createCanvas').mockReturnValue({ getContext: () => null } as never);
  vi.spyOn(adapter, 'getNavigator').mockReturnValue({
    userAgent: '', gpu: { requestAdapter: async () => ({ requestDevice: async () => ({}) }) },
  } as never);
  await expect(startApp({})).rejects.toMatchObject({ failure: 'download', cause: why });
});
