// Answering XMage's replacement-order ask on the player's behalf, when they
// have asked for that: the first effect offered goes first.

import type { AnswerValue, Prompt } from '../protocol/protocol';
import type { Stores } from '../stores';
import { isFullControl } from '../stores/controls';
import { isSkippedAsk, promptKey } from '../stores/prompt';

/** XMage's replacement-order ask (HumanPlayer's wording), as the bridge
 *  delivers it — any subtitle is folded in after the prefix (protocol §8). */
export function isReplacementOrderAsk(p: Prompt): boolean {
  return p.kind === 'chooseOption' && p.message.startsWith('Choose replacement effect to resolve first');
}

/** Answer replacement-order asks while the setting is on and Full Control is
 *  off. Returns the unsubscribe.
 *
 *  As in wireAutoPass, an ask that has had any answer submitted is never
 *  answered from here again, so a refused one goes back to the player. Nor is
 *  one a skip was sent against. */
export function wireAutoReplacement(
  stores: Stores, answer: (promptId: number, a: AnswerValue) => void): () => void {
  let submitted: string | undefined;   // the last ask seen with an answer on its way

  const evaluate = (): void => {
    const prompt = stores.prompt.getState();
    const { pending: p, inflight } = prompt;
    if (p?.kind !== 'chooseOption' || !isReplacementOrderAsk(p)) return;
    const key = promptKey(p);
    if (inflight) { submitted = key; return; }
    const first = p.options[0];
    if (submitted === key || isSkippedAsk(prompt) || first === undefined) return;
    if (!stores.settings.getState().autoReplacement || isFullControl(stores.controls.getState())) return;

    const { state, syncMode } = stores.game.getState();
    if (state === undefined || syncMode !== 'live') return;   // the keyframe re-runs this
    submitted = key;
    answer(p.promptId, { type: 'option', key: first.key });
  };

  const unsubs = [
    stores.prompt.subscribe(evaluate),
    stores.settings.subscribe(evaluate),
    stores.controls.subscribe(evaluate),
    stores.game.subscribe(evaluate),
  ];
  return () => unsubs.forEach(unsubscribe => unsubscribe());
}
