// Seat preferences (protocol §9 `prefs`): the priority stops and trigger
// auto-order XMage should apply to this seat, and the wiring that keeps the
// bridge told.

import { STOP_STEPS, type StopStep, type Stops } from '../protocol/protocol';
import type { Stores } from '../stores';
import { isFullControl, type ControlsState } from '../stores/controls';
import type { SettingsState } from '../stores/settings';

export interface SeatPrefs { stops: Stops; autoOrderTriggers: boolean }

/** Full Control stops everywhere and orders nothing; otherwise the player's
 *  settings. Steps come out in turn order, so equal sets compare equal. */
export function effectivePrefs(s: SettingsState, c: ControlsState): SeatPrefs {
  const full = isFullControl(c);
  const inTurnOrder = (steps: StopStep[]): StopStep[] =>
    STOP_STEPS.filter(step => full || steps.includes(step));
  return {
    stops: { mine: inTurnOrder(s.stops.mine), theirs: inTurnOrder(s.stops.theirs) },
    autoOrderTriggers: full ? false : s.autoOrderTriggers,
  };
}

/** Send the seat's preferences when a game's first state arrives and whenever
 *  they change after that. The game start also applies the persisted Auto Tap
 *  choice, both to the solver's switch and (through `setAutoMana`) to XMage.
 *  Preferences that are refused go out again at the next change or game event.
 *  Returns the unsubscribe. */
export function wirePrefsSync(
  stores: Stores,
  send: (p: SeatPrefs) => Promise<void>,
  setAutoMana: (enabled: boolean) => void,
): () => void {
  let gameId: string | undefined;
  let lastSent: string | undefined;

  const sync = (): void => {
    const current = stores.game.getState().state?.gameId;
    const started = current !== gameId;
    gameId = current;
    if (current === undefined) return;

    const prefs = effectivePrefs(stores.settings.getState(), stores.controls.getState());
    const key = JSON.stringify(prefs);
    if (started || key !== lastSent) {
      lastSent = key;
      send(prefs).catch(err => {
        console.warn('[prefs]', err);
        if (lastSent === key) lastSent = undefined;   // newer ones may have gone out since
      });
    }
    if (started) {
      const { autoTap } = stores.settings.getState();
      // Set the switch now: a resumed payment can arrive before the ack does.
      stores.game.setState({ autoMana: autoTap });
      setAutoMana(autoTap);
    }
  };

  const unsubs = [stores.game, stores.settings, stores.controls].map(store => store.subscribe(sync));
  sync();
  return () => unsubs.forEach(unsubscribe => unsubscribe());
}
