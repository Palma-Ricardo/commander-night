// settings store (design §12) — the player's choices, persisted under cn.settings.

import { createStore } from 'zustand/vanilla';
import type { Stops } from '../protocol/protocol';
import { KEYS, type KV } from './storage';

export interface SettingsState {
  keyframesMode: boolean;      // §6 debug escape hatch: hello sends
                               // stateMode:'keyframes'. Default OFF since C3 —
                               // patch mode is the real protocol.
  autoTap: boolean;
  autoOrderTriggers: boolean;
  autoReplacement: boolean;
  autoPass: boolean;
  stops: Stops;
  phaseStrip: boolean;
  volume: number;              // sound cue loudness, 0..1
  muted: boolean;
  stackHidden: boolean;        // the stack is tucked away off the table
}

export const DEFAULT_SETTINGS: SettingsState = {
  keyframesMode: false,
  autoTap: true,
  autoOrderTriggers: true,
  autoReplacement: false,
  autoPass: true,
  stops: { mine: ['PRE_MAIN', 'POST_MAIN'], theirs: [] },
  phaseStrip: false,
  volume: 0.6,
  muted: false,
  stackHidden: false,
};

/** Persisted-shape version, 5 since the sound settings. It is written but not
 *  checked: a load keeps each stored field that is still the right type. */
const SETTINGS_V = 5;

export function persistSettings(kv: KV, state: SettingsState): void {
  kv.set(KEYS.settings, JSON.stringify({ v: SETTINGS_V, ...state }));
}

/** The persisted settings with defaults for any missing or mistyped field, or
 *  undefined when the persist is not a JSON object at all. */
function parseSettings(raw: string): SettingsState | undefined {
  let saved: Partial<SettingsState>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
    saved = parsed;
  } catch {
    return undefined;
  }
  const kept = Object.fromEntries(Object.entries(DEFAULT_SETTINGS).map(([key, fallback]) => {
    const value = saved[key as keyof SettingsState];
    return [key, typeof value === typeof fallback ? value : fallback];
  })) as unknown as SettingsState;
  if (!Array.isArray(kept.stops?.mine) || !Array.isArray(kept.stops.theirs)) {
    kept.stops = DEFAULT_SETTINGS.stops;
  }
  kept.volume = Math.min(1, Math.max(0, kept.volume));
  return kept;
}

export const createSettingsStore = (kv: KV) =>
  createStore<SettingsState>(() => {
    const raw = kv.get(KEYS.settings);
    if (raw === null) return DEFAULT_SETTINGS;
    const saved = parseSettings(raw);
    if (saved !== undefined) return saved;
    kv.remove(KEYS.settings);   // unreadable — defaults win
    return DEFAULT_SETTINGS;
  });
