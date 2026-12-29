import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { nextVariant, VARIANTS } from '../src/audio/variants';

describe('sound variants', () => {
  it('cycles a cue through its files in order', () => {
    const counters = new Map<string, number>();
    expect([1, 2, 3, 4].map(() => nextVariant('tap', counters)))
      .toEqual(['tap-1', 'tap-2', 'tap-3', 'tap-1']);
  });

  it('counts each cue on its own', () => {
    const counters = new Map<string, number>();
    expect(nextVariant('damage', counters)).toBe('damage-1');
    expect(nextVariant('cast', counters)).toBe('cast-1');
    expect(nextVariant('damage', counters)).toBe('damage-2');
  });

  it('names only files that are served', () => {
    for (const name of Object.values(VARIANTS).flat()) {
      expect(existsSync(new URL(`../public/sounds/${name}.ogg`, import.meta.url)), name).toBe(true);
    }
  });
});
