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
    });
  });

  it('discards a v3 persist', () => {
    const kv = memoryKV();
    kv.set(KEYS.settings, JSON.stringify({ v: 3, keyframesMode: true }));
    expect(createSettingsStore(kv).getState()).toEqual(DEFAULT_SETTINGS);
    expect(kv.get(KEYS.settings)).toBeNull();
  });

  it('discards an unreadable persist', () => {
    for (const raw of ['{nope', 'null', JSON.stringify({ v: 4, keyframesMode: true })]) {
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
      stops: { mine: DEFAULT_SETTINGS.stops.mine, theirs: ['END_TURN' as const] },
    };
    persistSettings(kv, changed);
    expect(createSettingsStore(kv).getState()).toEqual(changed);
  });
});
