// The `?renderer=3d` switch and the lazy load behind it: anything but an exact
// `renderer=3d` is the 2D table, and a failed load is a warning, never a throw.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadPixi3d, rendererFromUrl, resolveRenderer, startProbe } from '../src/render/world3d/load';

vi.mock('@pixi/3d', () => { throw new Error('chunk missing'); });
vi.mock('../src/render/world3d/probe', () => { throw new Error('chunk missing'); });

afterEach(() => { vi.restoreAllMocks(); });

describe('rendererFromUrl', () => {
  it.each(['?renderer=3d', '?scenario=x&renderer=3d'])('%s is 3D', search => {
    expect(rendererFromUrl(search)).toBe('3d');
  });

  it.each(['', '?renderer=2d', '?renderer=3D ', '?scenario=x'])('"%s" is 2D', search => {
    expect(rendererFromUrl(search)).toBe('2d');
  });
});

describe('loadPixi3d', () => {
  it('resolves undefined and warns once when the import fails', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(loadPixi3d()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('resolveRenderer', () => {
  it('is 2D at once without the switch', () => {
    expect(resolveRenderer('')).toBe('2d');
  });

  it('falls back to 2D when the 3D library cannot be loaded', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(resolveRenderer('?renderer=3d')).resolves.toBe('2d');
  });
});

describe('startProbe', () => {
  it('falls back to the 2D table and warns once when the probe cannot start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fallBack = vi.fn();
    await expect(startProbe({} as HTMLElement, fallBack)).resolves.toBeUndefined();
    expect(fallBack).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
