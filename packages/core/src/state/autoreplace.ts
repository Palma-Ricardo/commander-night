// Answering XMage's replacement-order ask on the player's behalf, when they
// have asked for that: the first effect offered goes first.

import type { AnswerValue, Prompt } from '../protocol/protocol';
import type { Stores } from '../stores';
import { wireAutoAnswer } from './autoanswer';

/** XMage's replacement-order ask (HumanPlayer's wording), as the bridge
 *  delivers it — any subtitle is folded in after the prefix (protocol §8). */
export function isReplacementOrderAsk(p: Prompt): boolean {
  return p.kind === 'chooseOption' && p.message.startsWith('Choose replacement effect to resolve first');
}

function firstEffect(p: Prompt): AnswerValue | undefined {
  if (p.kind !== 'chooseOption' || !isReplacementOrderAsk(p)) return undefined;
  const first = p.options[0];
  return first === undefined ? undefined : { type: 'option', key: first.key };
}

/** Answer replacement-order asks while the setting is on and Full Control is
 *  off. Returns the unsubscribe. */
export function wireAutoReplacement(
  stores: Stores, answer: (promptId: number, a: AnswerValue) => void): () => void {
  return wireAutoAnswer(stores, 'autoReplacement', firstEffect, answer);
}
