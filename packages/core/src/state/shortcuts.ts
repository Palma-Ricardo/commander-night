// Keyboard shortcut resolution (design §7): Space pass (priority without
// combat only), Enter primary affirmative or else Pass Until Response,
// Shift+Enter and F4 end of turn, F6 my next turn, Z undo (a cast in progress is
// canceled as Esc would), L phase strip, Esc cancel/decline, A all-attack when
// offered. While Pass Until Response is armed, Enter and Esc stand it down. Pure
// and React-free — each client's chrome wires it to document keydown.
//
// Since prompts-on-the-table §8, the prompt-answering keys resolve through
// promptControls — the same module the corner cluster renders from — so a
// key and its button are structurally one meaning: Space is the pass
// control, Enter is the primary when there is one, A is the special. Esc fires the secondary
// only when its answer is a true {cancel} — never confirm-No: declining a
// mulligan or a "sacrifice?" ask from a stray keypress is exactly the kind
// of surprise the §7 fencing exists to prevent.
//
// Answer effects capture the promptId they resolved against (§7) and go
// through answerPrompt, which drops them if the prompt moved on.

import type { AnswerValue, GameActionValue } from '../protocol/protocol';
import type { PromptStoreState } from '../stores/prompt';
import { promptControls, type ControlSpec } from './prompt-controls';

export type ShortcutEffect =
  | { do: 'answer'; promptId: number; answer: AnswerValue }
  | { do: 'action'; action: GameActionValue }
  | { do: 'control'; control: 'passUntilResponse' | 'togglePhaseStrip' };

export function resolveShortcut(
  key: string,
  prompt: PromptStoreState,
  gameOver: boolean,
  mods?: { shift: boolean; passUntilArmed?: boolean },
): ShortcutEffect | undefined {
  if (gameOver) return undefined;
  const p = prompt.pending;
  const controls = promptControls(prompt);
  const fire = (c: ControlSpec | undefined): ShortcutEffect | undefined =>
    c !== undefined && c.enabled && p !== undefined
      ? { do: 'answer', promptId: p.promptId, answer: c.answer }
      : undefined;
  const decline = (): ShortcutEffect | undefined =>
    controls.secondary?.answer.type === 'cancel' ? fire(controls.secondary) : undefined;

  // With or without an ask pending: armed mostly means waiting on other players.
  // Any ask that is pending is a plain priority one, so this shadows no primary.
  if (mods?.passUntilArmed === true && (key === 'Escape' || (key === 'Enter' && !mods.shift))) {
    return { do: 'control', control: 'passUntilResponse' };
  }

  switch (key) {
    case ' ':
      return fire(controls.pass);

    case 'Enter':
      if (mods?.shift) return { do: 'action', action: { kind: 'skip', mode: 'endOfTurn' } };
      if (controls.primary !== undefined) return fire(controls.primary);
      return controls.pass !== undefined ? { do: 'control', control: 'passUntilResponse' } : undefined;

    case 'z':
    case 'Z':
      // Only ever a cancel. The `undo` action is not sent, even at the plain priority
      // ask it is meant for: the state after it is stale (protocol §9), so the table
      // would go on showing lands tapped that are not.
      return decline();
    case 'l':
    case 'L':
      return { do: 'control', control: 'togglePhaseStrip' };

    case 'Escape':
      return decline();

    case 'F4':
      return { do: 'action', action: { kind: 'skip', mode: 'endOfTurn' } };
    case 'F6':
      return { do: 'action', action: { kind: 'skip', mode: 'myNextTurn' } };

    case 'a':
    case 'A':
      return fire(controls.special);

    default:
      return undefined;
  }
}
