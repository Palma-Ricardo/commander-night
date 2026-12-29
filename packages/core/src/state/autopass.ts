// Auto Pass and Pass Until Response: answering priority asks on the player's
// behalf. Auto Pass skips the asks where the player has nothing to do. Pass
// Until Response is armed by hand and also skips the ones where they could act,
// until an opponent puts something on the stack that they can respond to.
//
// Both read what XMage says is playable (protocol §8) and only ever send the
// plain pass. Any doubt leaves the ask to the player.

import type { AnswerValue, GameState, Prompt, Step } from '../protocol/protocol';
import type { Stores } from '../stores';
import { isFullControl, type ControlsState } from '../stores/controls';
import { isSkippedAsk, promptKey } from '../stores/prompt';
import type { SettingsState } from '../stores/settings';
import { me, type PlayableAction } from './selectors';

export interface PassContext { state: GameState; settings: SettingsState; controls: ControlsState }

/** The answer the Pass button gives (state/prompt-controls.ts). */
const PASS: AnswerValue = { type: 'confirm', value: false };

function offers(p: Prompt, kinds: readonly PlayableAction['kind'][]): boolean {
  return p.kind === 'priority'
    && Object.values(p.playable).some(actions => actions.some(a => kinds.includes(a.kind)));
}

/** A priority ask offers a land, spell or non-mana ability. */
export function hasLegalAction(p: Prompt): boolean {
  return offers(p, ['play', 'cast', 'ability']);
}

/** Like hasLegalAction, but only 'cast' and 'ability' entries count. */
export function hasResponse(p: Prompt): boolean {
  return offers(p, ['cast', 'ability']);
}

/** Priority to act or pass, as opposed to a combat declaration. */
export function isPlainPriority(p: Prompt): p is Extract<Prompt, { kind: 'priority' }> {
  return p.kind === 'priority' && p.combat === undefined;
}

/** Passing with mana floating makes XMage ask about losing it. A seat we cannot
 *  find has an unknown pool, which counts as not empty. */
function poolIsEmpty(state: GameState): boolean {
  const pool = me(state)?.manaPool;
  return pool !== undefined && Object.values(pool).every(n => n === 0);
}

/** The player asked to be stopped here. Stops only apply on an empty stack. */
function atStop({ state, settings }: PassContext): boolean {
  if (state.stack.length > 0) return false;
  const mine = state.turn.activePlayerId === state.me.playerId;
  const stops: readonly (Step | undefined)[] = mine ? settings.stops.mine : settings.stops.theirs;
  return stops.includes(state.turn.step);
}

export function autoPassVerdict(p: Prompt, ctx: PassContext): 'pass' | 'hold' {
  const pass = isPlainPriority(p)
    && ctx.settings.autoPass && !isFullControl(ctx.controls)
    && ctx.controls.tapQueue.length === 0
    && !hasLegalAction(p)
    && poolIsEmpty(ctx.state)
    && ctx.state.turn.step !== undefined
    && !atStop(ctx);
  return pass ? 'pass' : 'hold';
}

/** Only meaningful while `controls.passUntil` is set. */
export function passUntilVerdict(p: Prompt, ctx: PassContext): 'pass' | 'stop' {
  const { state, controls } = ctx;
  const seen = controls.passUntil?.stackIds ?? [];
  const opponentActed = state.stack.some(item =>
    !seen.includes(item.id) && item.controllerId !== state.me.playerId);
  const pass = isPlainPriority(p)
    && poolIsEmpty(state)
    && !atStop(ctx)
    && !(opponentActed && hasResponse(p));
  return pass ? 'pass' : 'stop';
}

/** Answer priority asks as the verdicts say. Returns the unsubscribe.
 *
 *  XMage takes exactly one answer per ask, so an ask that has had any answer
 *  submitted, ours or the player's, is never answered from here again. That
 *  also keeps a refused answer, which clears `inflight` with the same ask still
 *  pending, from being resent in a loop: the ask goes back to the player. The
 *  same goes for an ask a skip was sent against, which XMage has dropped. */
export function wireAutoPass(
  stores: Stores, answer: (promptId: number, a: AnswerValue) => void): () => void {
  let submitted: string | undefined;   // the last ask seen with an answer on its way
  let judged: string | undefined;      // the last ask weighed against a current state

  const disarm = (): void => {
    if (stores.controls.getState().passUntil !== undefined) stores.controls.setState({ passUntil: undefined });
  };

  const evaluate = (): void => {
    const prompt = stores.prompt.getState();
    const { pending: p, inflight } = prompt;
    if (p === undefined) return;
    if (!isPlainPriority(p)) { disarm(); return; }
    const key = promptKey(p);
    if (inflight) {
      if (submitted !== key) disarm();   // someone else answered it: the player is acting again
      submitted = key;
      return;
    }
    if (submitted === key || isSkippedAsk(prompt)) { disarm(); return; }

    const { state, syncMode } = stores.game.getState();
    if (state === undefined || syncMode !== 'live') return;   // the keyframe re-runs this
    judged = key;
    const ctx: PassContext = { state, settings: stores.settings.getState(), controls: stores.controls.getState() };

    if (ctx.controls.passUntil !== undefined && passUntilVerdict(p, ctx) === 'stop') {
      // Disarming re-enters through the controls subscription, which gives Auto
      // Pass its look at this ask. An ask we stopped on because the player can
      // respond has a legal action, so Auto Pass holds it.
      disarm();
      return;
    }
    if (ctx.controls.passUntil !== undefined || autoPassVerdict(p, ctx) === 'pass') {
      submitted = key;
      answer(p.promptId, PASS);
    }
  };

  // A state change only matters to an ask that arrived without a current state.
  // Once held, an ask is not passed because the board moved under it: during a
  // rollback the state changes first, while XMage has already dropped the ask.
  const onGame = (): void => {
    const p = stores.prompt.getState().pending;
    if (p !== undefined && promptKey(p) !== judged) evaluate();
  };

  const unsubs = [
    stores.prompt.subscribe(evaluate),
    stores.settings.subscribe(evaluate),
    stores.controls.subscribe(evaluate),
    stores.game.subscribe(onGame),
  ];
  return () => unsubs.forEach(unsubscribe => unsubscribe());
}
