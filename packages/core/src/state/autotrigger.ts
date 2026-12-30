// Ordering triggered abilities on the player's behalf, when they have asked for
// that: the first one offered goes on the stack first. XMage takes the setting
// too, but only orders triggers with the same rule text and targets itself; any
// other mix still asks.

import type { AnswerValue, Prompt } from '../protocol/protocol';
import type { Stores } from '../stores';
import { wireAutoAnswer } from './autoanswer';

/** The first ability of XMage's trigger-order ask (HumanPlayer's wording). The bridge
 *  delivers it as a target choice among the waiting abilities. */
function firstTrigger(p: Prompt): AnswerValue | undefined {
  if (p.kind !== 'chooseTargets' || !p.message.startsWith('Pick triggered ability')) return undefined;
  const first = p.candidates[0];
  return first === undefined ? undefined : { type: 'object', objectId: first };
}

/** Answer trigger-order asks while the setting is on and Full Control is off.
 *  Returns the unsubscribe. */
export function wireAutoTriggerOrder(
  stores: Stores, answer: (promptId: number, a: AnswerValue) => void): () => void {
  return wireAutoAnswer(stores, 'autoOrderTriggers', firstTrigger, answer);
}
