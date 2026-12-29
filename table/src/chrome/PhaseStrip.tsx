// The phase strip, under the turn ribbon (shown and hidden with L):
// every step of the turn with the current one lit. Clicking a step sets or
// clears this seat's priority stop there, separately for own and opponents' turns.

import { useState, type MouseEvent } from 'react';
import { useStore } from 'zustand';
import type { StopStep } from '@night/core/protocol/protocol';
import { appActions, appStores } from '../app';
import { stripCells, turnKind, type TurnKind } from './phase-strip';

const KIND_LABEL: Record<TurnKind, string> = { mine: 'My turn', theirs: 'Their turns' };

/** A click must not leave a button focused: Space would then press it again. */
const keepFocus = (e: MouseEvent): void => e.preventDefault();

export function PhaseStrip() {
  const state = useStore(appStores.game, s => s.state);
  const over = useStore(appStores.game, s => s.over !== undefined);
  const shown = useStore(appStores.settings, s => s.phaseStrip);
  const stops = useStore(appStores.settings, s => s.stops);
  // The other turn kind, picked by hand; a new turn goes back to following.
  const [picked, setPicked] = useState<{ n: number; kind: TurnKind }>();
  if (state === undefined || over || !shown) return null;

  const kind = picked?.n === state.turn.n ? picked.kind : turnKind(state);

  return (
    <div className="phase-strip">
      <div className="phase-kinds">
        {(['mine', 'theirs'] as const).map(k => (
          <button key={k} aria-pressed={k === kind} onMouseDown={keepFocus}
            onClick={() => setPicked({ n: state.turn.n, kind: k })}>
            {KIND_LABEL[k]}
          </button>
        ))}
      </div>
      {stripCells(state, stops, kind).map(cell => (
        <button key={cell.step} className="phase-cell" data-table={`phase-${cell.step}`}
          aria-pressed={cell.stop} aria-current={cell.current ? 'step' : undefined}
          disabled={!cell.stoppable} onMouseDown={keepFocus}
          title={!cell.stoppable ? 'Always gives priority' : cell.stop ? 'Remove stop' : 'Set stop'}
          onClick={() => appActions.toggleStop(kind, cell.step as StopStep)}>
          {cell.label}
        </button>
      ))}
    </div>
  );
}
