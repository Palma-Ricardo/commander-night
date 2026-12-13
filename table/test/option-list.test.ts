// The long chooseOption list (the creature-type pick): XMage's in-play hints are
// recovered from the label and pinned, everything else is sorted and filterable.

import { describe, expect, it } from 'vitest';
import { groupOptions, hintOf } from '../src/chrome/option-list';

const o = (key: string, text = key) => ({ key, text });
const keys = (list: { key: string }[]) => list.map(x => x.key);

// The shapes XMage's ChoiceCreatureType.onChooseStart produces, in hash order.
const types = [
  o('Zombie'), o('Bear', 'Bear (opponent)'), o('Custodes'), o('Human', 'Human (me)'),
  o('elf'), o('Wizard', 'Wizard (me)'), o('Elf', 'Elf (me, opponent)'), o('Ape'),
];

describe('hintOf', () => {
  it('reads the suffix XMage appended to the key', () => {
    expect(hintOf(o('Human', 'Human (me)'))).toBe('me');
    expect(hintOf(o('Elf', 'Elf (me, opponent)'))).toBe('me, opponent');
  });

  it('ignores labels that are not key + suffix', () => {
    expect(hintOf(o('Zombie'))).toBeUndefined();
    expect(hintOf(o('m1', 'Destroy target creature (sorcery speed)'))).toBeUndefined();
  });
});

describe('groupOptions', () => {
  it('pins hinted options — "me" before opponent-only — and sorts the rest', () => {
    const g = groupOptions(types, '');
    expect(keys(g.pinned)).toEqual(['Elf', 'Human', 'Wizard', 'Bear']);
    expect(keys(g.rest)).toEqual(['Ape', 'Custodes', 'elf', 'Zombie']);
  });

  it('filters only the unpinned options, case-insensitively', () => {
    const g = groupOptions(types, '  ZOM ');
    expect(keys(g.pinned)).toEqual(['Elf', 'Human', 'Wizard', 'Bear']);
    expect(keys(g.rest)).toEqual(['Zombie']);
  });

  it('sorts numbers numerically', () => {
    expect(keys(groupOptions([o('10'), o('2'), o('1')], '').rest)).toEqual(['1', '2', '10']);
  });
});
