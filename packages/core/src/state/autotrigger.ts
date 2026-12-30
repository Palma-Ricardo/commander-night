// Ordering triggered abilities on the player's behalf, when they have asked for
// that: the first one offered goes on the stack first. XMage takes the setting
// too, but only orders triggers with the same rule text and targets itself; any
// other mix still asks.

import type { AnswerValue, Prompt } from '../protocol/protocol';
import type { Stores } from '../stores';
import { isFullControl } from '../stores/controls';
import { isSkippedAsk, promptKey } from '../stores/prompt';

/** XMage's trigger-order ask (HumanPlayer's wording), as the bridge delivers
 *  it: a target choice among the waiting abilities. */
function isTriggerOrderAsk(p: Prompt): boolean {
  return p.kind === 'chooseTargets' && p.message.startsWith('Pick triggered ability');
}

/** Answer trigger-order asks while the setting is on and Full Control is off.
 *  Returns the unsubscribe.
 *
 *  As in wireAutoPass, an ask that has had any answer submitted is never
 *  answered from here again, so a refused one goes back to the player. Nor is
 *  one a skip was sent against. */
export function wireAutoTriggerOrder(
  stores: Stores, answer: (promptId: number, a: AnswerValue) => void): () => void {
  let submitted: string | undefined;   // the last ask seen with an answer on its way

  const evaluate = (): void => {
    const prompt = stores.prompt.getState();
    const { pending: p, inflight } = prompt;
    if (p?.kind !== 'chooseTargets' || !isTriggerOrderAsk(p)) return;
    const key = promptKey(p);
    if (inflight) { submitted = key; return; }
    const first = p.candidates[0];
    if (submitted === key || isSkippedAsk(prompt) || first === undefined) return;
    if (!stores.settings.getState().autoOrderTriggers || isFullControl(stores.controls.getState())) return;

    const { state, syncMode } = stores.game.getState();
    if (state === undefined || syncMode !== 'live') return;   // the keyframe re-runs this
    submitted = key;
    answer(p.promptId, { type: 'object', objectId: first });
  };

  const unsubs = [
    stores.prompt.subscribe(evaluate),
    stores.settings.subscribe(evaluate),
    stores.controls.subscribe(evaluate),
    stores.game.subscribe(evaluate),
  ];
  return () => unsubs.forEach(unsubscribe => unsubscribe());
}
