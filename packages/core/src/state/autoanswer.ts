// One wiring for the asks that are answered on the player's behalf when a setting says so.

import type { AnswerValue, Prompt } from '../protocol/protocol';
import type { Stores } from '../stores';
import { isFullControl } from '../stores/controls';
import { isSkippedAsk, promptKey } from '../stores/prompt';

/** Answer the asks that `answerTo` has an answer for, while `setting` is on and Full
 *  Control is off. Returns the unsubscribe.
 *
 *  As in wireAutoPass, an ask that has had any answer submitted is never answered from
 *  here again, so a refused one goes back to the player. Nor is one a skip was sent
 *  against. */
export function wireAutoAnswer(
  stores: Stores,
  setting: 'autoReplacement' | 'autoOrderTriggers',
  answerTo: (p: Prompt) => AnswerValue | undefined,
  answer: (promptId: number, a: AnswerValue) => void,
): () => void {
  let submitted: string | undefined;   // the last ask seen with an answer on its way

  const evaluate = (): void => {
    const prompt = stores.prompt.getState();
    const { pending: p, inflight } = prompt;
    const value = p && answerTo(p);
    if (p === undefined || value === undefined) return;
    const key = promptKey(p);
    if (inflight) { submitted = key; return; }
    if (submitted === key || isSkippedAsk(prompt)) return;
    if (!stores.settings.getState()[setting] || isFullControl(stores.controls.getState())) return;

    const { state, syncMode } = stores.game.getState();
    if (state === undefined || syncMode !== 'live') return;   // the keyframe re-runs this
    submitted = key;
    answer(p.promptId, value);
  };

  const unsubs = [
    stores.prompt.subscribe(evaluate),
    stores.settings.subscribe(evaluate),
    stores.controls.subscribe(evaluate),
    stores.game.subscribe(evaluate),
  ];
  return () => unsubs.forEach(unsubscribe => unsubscribe());
}
