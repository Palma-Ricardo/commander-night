// The files behind each sound cue: public/sounds/<name>.ogg.

import type { SoundCue } from '@night/core';

export const VARIANTS: Record<SoundCue | 'ping', string[]> = {
  shuffle: ['shuffle'],
  turn: ['turn'],
  damage: ['damage-1', 'damage-2'],
  tap: ['tap-1', 'tap-2', 'tap-3'],
  cast: ['cast-1', 'cast-2', 'cast-3'],
  ping: ['ping'],
};

/** The cue's files in turn, so a repeated sound does not grate. */
export function nextVariant(cue: SoundCue | 'ping', counters: Map<string, number>): string {
  const names = VARIANTS[cue];
  const i = counters.get(cue) ?? 0;
  counters.set(cue, i + 1);
  return names[i % names.length]!;
}
