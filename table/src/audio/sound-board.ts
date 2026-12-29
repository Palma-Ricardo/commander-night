// What to play and how loud. The audio library stays behind `SoundPlayer`
// (pixi-player.ts), so this runs in node.

import { soundCues, type SoundCue } from '@night/core';
import type { GameStoreState } from '@night/core/stores/game';
import { PING_SOUND_GAP_MS } from '../tuning';
import { nextVariant } from './variants';

export interface SoundPlayer { play(name: string, volume: number): void }

export function createSoundBoard(player: SoundPlayer, now: () => number) {
  const counters = new Map<string, number>();
  let volume = 1;
  let muted = false;
  let pingedAt = Number.NEGATIVE_INFINITY;
  return {
    play(cue: SoundCue | 'ping'): void {
      if (muted) return;
      if (cue === 'ping') {
        const t = now();
        if (t - pingedAt < PING_SOUND_GAP_MS) return;
        pingedAt = t;
      }
      player.play(nextVariant(cue, counters), volume);
    },
    setVolume(v: number): void { volume = v; },
    setMuted(m: boolean): void { muted = m; },
  };
}

/** The cues for a paint of the game store. None on the first paint after mount,
 *  which shows events that are already past, nor for a keyframe, which is a new
 *  baseline (join, resume, resync) rather than a transition. So keyframes mode
 *  and the `?demo=juice` reel, all keyframes, have no event sounds. */
export function paintCues(game: GameStoreState, firstPaint: boolean): SoundCue[] {
  if (firstPaint || !game.lastAppliedWasPatch || game.state === undefined) return [];
  return soundCues(game.lastEvents, game.state);
}
