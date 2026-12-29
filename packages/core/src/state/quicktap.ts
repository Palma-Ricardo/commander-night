// Quick Tap and Float All Mana: tapping several mana sources as one gesture.
// XMage takes one answer per ask, so the taps wait in `controls.tapQueue` and go
// out one per priority ask. Anything unexpected drops the rest of the queue.

import type { AnswerValue, GameState, Id, Prompt } from '../protocol/protocol';
import type { Stores } from '../stores';
import type { ControlsState } from '../stores/controls';
import { isSkippedAsk, promptKey } from '../stores/prompt';
import { commanderColorsOf, sourceProduction } from './automana';
import { isPlainPriority } from './autopass';
import { me } from './selectors';

function canTapForMana(p: Prompt, id: Id): boolean {
  return isPlainPriority(p) && p.playable[id]?.some(a => a.kind === 'mana') === true;
}

/** My untapped permanents the pending priority ask lists with a 'mana' action and whose
 *  production needs no choice (sourceProduction returns exactly one alternative). Board order.
 *  A source listed with a second ability is a choice too: XMage asks which one to use. */
export function floatAllSources(state: GameState, p: Prompt): Id[] {
  const player = me(state);
  if (player === undefined || !isPlainPriority(p)) return [];
  const colors = commanderColorsOf(player);
  return player.battlefield
    .filter(card => !card.tapped && canTapForMana(p, card.id)
      && p.playable[card.id]?.length === 1
      && sourceProduction(card, colors)?.length === 1)
    .map(card => card.id);
}

/** Subset of `picked` that the pending priority ask lists with a 'mana' action. */
export function quickTapSources(p: Prompt, picked: Id[]): Id[] {
  return [...new Set(picked)].filter(id => canTapForMana(p, id));
}

/** Sources to show as already tapped: the tap in flight and the ones behind it. */
export function pendingTaps({ tapping, tapQueue }: ControlsState): Id[] {
  return tapping === undefined ? tapQueue : [tapping, ...tapQueue];
}

/** Send the queued taps, one per priority ask. Returns the unsubscribe.
 *
 *  As in wireAutoPass, an ask that has had any answer submitted is never
 *  answered from here again: a refused tap leaves its ask to the player and
 *  drops the queue. So does a tap whose source is still untapped at the next ask,
 *  and a skip sent against the pending one. */
export function wireTapQueue(
  stores: Stores, answer: (promptId: number, a: AnswerValue) => void): () => void {
  let submitted: string | undefined;   // the last ask seen with an answer on its way

  const stop = (): void => {
    const { tapQueue, tapping } = stores.controls.getState();
    if (tapQueue.length > 0 || tapping !== undefined) {
      stores.controls.setState({ tapQueue: [], tapping: undefined });
    }
  };

  const evaluate = (): void => {
    const prompt = stores.prompt.getState();
    const { pending: p, inflight } = prompt;
    if (p === undefined) return;
    if (!isPlainPriority(p)) { stop(); return; }
    const key = promptKey(p);
    if (inflight) {
      if (submitted !== key) stop();   // someone else answered it: the player has moved on
      submitted = key;
      return;
    }
    if (submitted === key || isSkippedAsk(prompt)) { stop(); return; }

    const { state, syncMode } = stores.game.getState();
    if (state === undefined || syncMode !== 'live') return;   // the keyframe re-runs this
    const { tapQueue: [head, ...rest], tapping } = stores.controls.getState();
    // XMage ignores a tap it does not accept and just asks again.
    const ignored = me(state)?.battlefield.some(card => card.id === tapping && !card.tapped) === true;
    if (head === undefined || ignored || !canTapForMana(p, head)) { stop(); return; }
    submitted = key;
    // Answer before popping: popping the last tap with the ask still open would
    // let Auto Pass answer it.
    answer(p.promptId, { type: 'object', objectId: head });
    stores.controls.setState({ tapQueue: rest, tapping: head });
  };

  const unsubs = [
    stores.prompt.subscribe(evaluate),
    stores.controls.subscribe(evaluate),
    stores.game.subscribe(evaluate),
  ];
  return () => unsubs.forEach(unsubscribe => unsubscribe());
}
