// Settings store: defaults, the versioned persist, and its round trip.

import { describe, expect, it } from 'vitest';
import { createSettingsStore, DEFAULT_SETTINGS, persistSettings } from '../src/stores/settings';
import { KEYS, memoryKV } from '../src/stores/storage';

describe('settings store', () => {
  it('defaults', () => {
    expect(createSettingsStore(memoryKV()).getState()).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toEqual({
      keyframesMode: false, autoTap: true, autoOrderTriggers: true, autoReplacement: false,
      autoPass: true, stops: { mine: ['PRE_MAIN', 'POST_MAIN'], theirs: [] }, phaseStrip: false,
      volume: 0.6, muted: false, stackHidden: false,
    });
  });

  const load = (stored: object) => {
    const kv = memoryKV();
    kv.set(KEYS.settings, JSON.stringify(stored));
    return createSettingsStore(kv).getState();
  };

  it('keeps a v4 persist, stops included, and adds the sound defaults', () => {
    const v4 = {
      keyframesMode: false, autoTap: false, autoOrderTriggers: false, autoReplacement: true,
      autoPass: false, stops: { mine: ['UPKEEP'], theirs: ['END_TURN'] }, phaseStrip: true,
    };
    expect(load({ v: 4, ...v4 })).toEqual({ ...v4, volume: 0.6, muted: false, stackHidden: false });
  });

  it('fills the fields a partial persist lacks, whatever its version', () => {
    expect(load({ v: 3, autoPass: false })).toEqual({ ...DEFAULT_SETTINGS, autoPass: false });
    expect(load({ muted: true })).toEqual({ ...DEFAULT_SETTINGS, muted: true });
  });

  it('replaces only the mistyped fields', () => {
    for (const stops of [null, 'x', { mine: ['UPKEEP'] }, { mine: 'UPKEEP', theirs: [] }]) {
      expect(load({ v: 5, stops, autoTap: 'no', muted: 1, autoPass: false }))
        .toEqual({ ...DEFAULT_SETTINGS, autoPass: false });
    }
  });

  it('loads a hidden stack, and defaults a non-boolean to shown', () => {
    expect(load({ stackHidden: true }).stackHidden).toBe(true);
    expect(load({ stackHidden: 'yes' }).stackHidden).toBe(false);
  });

  it('clamps volume to [0, 1] and defaults a non-number', () => {
    expect(load({ volume: 7 }).volume).toBe(1);
    expect(load({ volume: -1 }).volume).toBe(0);
    expect(load({ volume: 0.25 }).volume).toBe(0.25);
    expect(load({ volume: 'x' }).volume).toBe(0.6);
    expect(load({ volume: null }).volume).toBe(0.6);   // what NaN persists as
  });

  it('discards an unreadable persist', () => {
    for (const raw of ['{nope', 'null', '7', '[]']) {
      const kv = memoryKV();
      kv.set(KEYS.settings, raw);
      expect(createSettingsStore(kv).getState()).toEqual(DEFAULT_SETTINGS);
      expect(kv.get(KEYS.settings)).toBeNull();
    }
  });

  it('round-trips through persistSettings', () => {
    const kv = memoryKV();
    const changed = {
      ...DEFAULT_SETTINGS,
      autoPass: false,
      volume: 0.3,
      muted: true,
      stops: { mine: DEFAULT_SETTINGS.stops.mine, theirs: ['END_TURN' as const] },
    };
    persistSettings(kv, changed);
    expect(createSettingsStore(kv).getState()).toEqual(changed);
  });
});
