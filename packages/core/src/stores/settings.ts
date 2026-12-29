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
}

export const DEFAULT_SETTINGS: SettingsState = {
  keyframesMode: false,
  autoTap: true,
  autoOrderTriggers: true,
  autoReplacement: false,
  autoPass: true,
  stops: { mine: ['PRE_MAIN', 'POST_MAIN'], theirs: [] },
  phaseStrip: false,
};

/** Persisted-shape version. Bumped to 4 for the control settings. Older,
 *  unversioned and incomplete persists are discarded — before 3 they could
 *  carry keyframesMode:true from when that was the development default. */
const SETTINGS_V = 4;

export function persistSettings(kv: KV, state: SettingsState): void {
  kv.set(KEYS.settings, JSON.stringify({ v: SETTINGS_V, ...state }));
}

/** The persisted settings, or undefined when any field is missing or mistyped. */
function parseSettings(raw: string): SettingsState | undefined {
  try {
    const { v, ...saved } = JSON.parse(raw) as Partial<SettingsState> & { v?: number };
    if (v !== SETTINGS_V) return undefined;
    const complete = Object.entries(DEFAULT_SETTINGS).every(([key, fallback]) =>
      typeof saved[key as keyof SettingsState] === typeof fallback);
    if (!complete || !Array.isArray(saved.stops?.mine) || !Array.isArray(saved.stops.theirs)) return undefined;
    return saved as SettingsState;
  } catch {
    return undefined;
  }
}

export const createSettingsStore = (kv: KV) =>
  createStore<SettingsState>(() => {
    const raw = kv.get(KEYS.settings);
    if (raw === null) return DEFAULT_SETTINGS;
    const saved = parseSettings(raw);
    if (saved !== undefined) return saved;
    kv.remove(KEYS.settings);   // stale shape — defaults win
    return DEFAULT_SETTINGS;
  });
