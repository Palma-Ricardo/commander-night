// The `?renderer=3d` switch and the lazy load behind it: anything but an exact
// `renderer=3d` is the 2D table, and a failed load is a warning, never a throw.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadPixi3d, rendererFromUrl } from '../src/render/world3d/load';

vi.mock('@pixi/3d', () => { throw new Error('chunk missing'); });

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
