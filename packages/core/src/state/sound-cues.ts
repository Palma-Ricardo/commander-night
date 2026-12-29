// Which sounds a batch of game events (protocol §7.1) calls for, from my seat.

import type { GameEvent, GameState, Id } from '../protocol/protocol';

export type SoundCue = 'shuffle' | 'turn' | 'damage' | 'tap' | 'cast';

/** `me` is absent for spectators, so the me-only cues never match. */
function cueFor(event: GameEvent, me: Id | undefined): SoundCue | undefined {
  switch (event.k) {
    case 'shuffle': return 'shuffle';
    case 'tap': return 'tap';
    case 'move': return event.to === 'stack' && event.verb === 'cast' ? 'cast' : undefined;
    case 'damage': return me !== undefined && event.targetId === me ? 'damage' : undefined;
    case 'life': return event.playerId === me && event.to < event.from ? 'damage' : undefined;
    // A step event carries activePlayerId only when it changes, i.e. on a turn's
    // first step (which is not always UNTAP: that step has no priority). So an
    // extra turn right after my own plays no `turn` cue: the event omits the field.
    case 'step': return me !== undefined && event.activePlayerId === me ? 'turn' : undefined;
    default: return undefined;
  }
}

/** Each cue at most once, in the order its first event occurs. */
export function soundCues(events: GameEvent[], state: GameState): SoundCue[] {
  const cues = events.map(event => cueFor(event, state.me?.playerId));
  return [...new Set(cues.filter(cue => cue !== undefined))];
}
