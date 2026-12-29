// The phase strip's view model: which steps it shows, which one is current and
// where this seat stops.

import { STOP_STEPS, type GameState, type Step, type Stops } from '@night/core/protocol/protocol';
import { stepLabel } from '@night/core/state/selectors';

export interface StripCell { step: Step; label: string; current: boolean;
                             stoppable: boolean; stop: boolean }

export type TurnKind = keyof Stops;

/** UNTAP and CLEANUP are omitted: nobody gets priority there. */
const STRIP_STEPS: readonly Step[] = [
  'UPKEEP', 'DRAW', 'PRE_MAIN', 'BEGIN_COMBAT', 'DECLARE_ATTACKERS', 'DECLARE_BLOCKERS',
  'FIRST_COMBAT_DAMAGE', 'COMBAT_DAMAGE', 'END_COMBAT', 'POST_MAIN', 'END_TURN',
];

export function turnKind(state: GameState): TurnKind {
  return state.turn.activePlayerId === state.me.playerId ? 'mine' : 'theirs';
}

/** One cell per step from UPKEEP to END_TURN. `stop` reads the stops of the
 *  current turn's kind unless `turn` picks one; a non-stoppable step always
 *  gives priority, so it reads as stopped. */
export function stripCells(state: GameState, stops: Stops, turn = turnKind(state)): StripCell[] {
  return STRIP_STEPS.map(step => {
    const stoppable = (STOP_STEPS as readonly Step[]).includes(step);
    return {
      step,
      label: stepLabel(step),
      current: step === state.turn.step,
      stoppable,
      stop: !stoppable || (stops[turn] as readonly Step[]).includes(step),
    };
  });
}
