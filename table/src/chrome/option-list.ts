// The ordering + filtering behind a long chooseOption list (OptionTiles) — the
// creature-type pick is the case that forced it: 415 types in XMage's hash order.
//
// XMage's ChoiceCreatureType marks the types already in play by rewriting the
// *label* (key "Human" → text "Human (me)", "Bear (opponent)", "Elf (me,
// opponent)"); its own client sorts those first by a sortData map we don't carry
// on the wire. So the hint is recovered from the label: text = key + " (…)".
// Hinted options are pinned above the rest (me before opponent-only), and the
// rest are alphabetical and filterable.
//
// Short lists (modes, colors) are left exactly as XMage sent them — mode order
// is meaningful, and there is nothing to search.

import type { Prompt } from '@night/core/protocol/protocol';

type Option = Extract<Prompt, { kind: 'chooseOption' }>['options'][number];

/** Lists longer than this get sorted, pinned and a filter box. */
export const SEARCHABLE_MIN = 13;

export interface OptionGroups {
  /** XMage's in-play suggestions, always shown, ahead of everything else. */
  pinned: Option[];
  /** Everything else: alphabetical, narrowed by the filter. */
  rest: Option[];
}

/** The hint XMage appended to this option's label ("me", "opponent", "me, opponent"), if any. */
export function hintOf(o: Option): string | undefined {
  if (o.text === o.key || !o.text.startsWith(`${o.key} (`) || !o.text.endsWith(')')) return undefined;
  return o.text.slice(o.key.length + 2, -1);
}

const byText = (a: Option, b: Option): number =>
  a.text.localeCompare(b.text, undefined, { numeric: true, sensitivity: 'base' });

export function groupOptions(options: readonly Option[], filter: string): OptionGroups {
  const q = filter.trim().toLowerCase();
  const pinned: Option[] = [];
  const rest: Option[] = [];
  for (const o of options) {
    if (hintOf(o) !== undefined) pinned.push(o);
    else if (q === '' || o.text.toLowerCase().includes(q)) rest.push(o);
  }
  // "me" (with or without "opponent") first, then opponent-only; each alphabetical.
  const rank = (o: Option): number => (hintOf(o)!.split(', ').includes('me') ? 0 : 1);
  pinned.sort((a, b) => rank(a) - rank(b) || byText(a, b));
  rest.sort(byText);
  return { pinned, rest };
}
