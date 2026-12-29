// The details panel's lines: what a card is, and what has happened to it.

import { describe, expect, it } from 'vitest';
import type { Card, GameState, Permanent } from '../src/protocol/protocol';
import { cardDetails } from '../src/state/card-details';

const card = (id: string, name: string, over: Partial<Card> = {}): Card => ({
  id, name, set: 'M21', number: '1', manaValue: 0,
  types: [], subtypes: [], supertypes: [], colors: [], text: [], ...over,
});

const permanent = (id: string, name: string, over: Partial<Permanent> = {}): Permanent =>
  ({ ...card(id, name), controllerId: 'p1', tapped: false, ...over });

const table = (battlefield: Permanent[], hand: Card[] = []): GameState => ({
  players: [{
    id: 'p1', name: 'Ricardo', battlefield, graveyard: [], exile: [], commandZone: [],
  }],
  stack: [],
  me: { playerId: 'p1', hand },
}) as unknown as GameState;

const bears = permanent('bears', 'Grizzly Bears', {
  types: ['CREATURE'], supertypes: ['Legendary'], subtypes: ['Elf', 'Druid'],
  power: '3', toughness: '3', damage: 2, tapped: true, summoningSick: true,
  counters: [{ name: '+1/+1', count: 2 }], attachments: ['rancor'],
});
// XMage ships "0"/"0" power and toughness for non-creatures too.
const rancor = permanent('rancor', 'Rancor', {
  types: ['ENCHANTMENT'], subtypes: ['Aura'], power: '0', toughness: '0', attachedTo: 'bears',
});

describe('cardDetails', () => {
  it('describes a creature with everything on it, in order', () => {
    expect(cardDetails(table([bears, rancor]), 'bears')).toEqual([
      { kind: 'types', text: 'Legendary Creature - Elf Druid' },
      { kind: 'stats', text: '3/3, 2 damage' },
      { kind: 'counter', text: '+1/+1 ×2' },
      { kind: 'status', text: 'Tapped, Summoning sick' },
      { kind: 'link', text: 'Carries Rancor' },
    ]);
  });

  it('says what an Aura is attached to, with no stats', () => {
    expect(cardDetails(table([bears, rancor]), 'rancor')).toEqual([
      { kind: 'types', text: 'Enchantment - Aura' },
      { kind: 'link', text: 'Attached to Grizzly Bears' },
    ]);
  });

  it('names a player something is attached to', () => {
    const curse = permanent('curse', 'Curse', { attachedTo: 'p1' });
    expect(cardDetails(table([curse]), 'curse')).toEqual([{ kind: 'link', text: 'Attached to Ricardo' }]);
  });

  it('drops links whose ids resolve to nothing', () => {
    const lost = permanent('lost', 'Lost', { attachedTo: 'gone', attachments: ['gone'] });
    expect(cardDetails(table([lost]), 'lost')).toEqual([]);
  });

  it('joins every status flag', () => {
    const all = permanent('all', 'All', {
      tapped: true, summoningSick: true, token: true, copy: true, faceDown: true,
      transformed: true, flipped: true, commander: true,
    });
    expect(cardDetails(table([all]), 'all')).toEqual([{
      kind: 'status',
      text: 'Tapped, Summoning sick, Token, Copy, Face-down, Transformed, Flipped, Commander',
    }]);
  });

  it('shows loyalty for a planeswalker and defense for a battle only', () => {
    const walker = card('w', 'Walker', { types: ['PLANESWALKER'], power: '0', toughness: '0', loyalty: '4', defense: '0' });
    const battle = card('b', 'Siege', { types: ['BATTLE'], power: '0', toughness: '0', loyalty: '0', defense: '3' });
    const s = table([], [walker, battle]);
    expect(cardDetails(s, 'w')).toContainEqual({ kind: 'stats', text: 'Loyalty 4' });
    expect(cardDetails(s, 'b')).toContainEqual({ kind: 'stats', text: 'Defense 3' });
  });

  it('gives a hand card only what its fields support', () => {
    const mystic = card('h', 'Elvish Mystic', {
      types: ['CREATURE'], subtypes: ['Elf', 'Druid'], power: '1', toughness: '1',
    });
    expect(cardDetails(table([], [mystic]), 'h')).toEqual([
      { kind: 'types', text: 'Creature - Elf Druid' },
      { kind: 'stats', text: '1/1' },
    ]);
  });

  it('says what an ability\'s source is, but not what has happened to it', () => {
    const s = table([bears]);
    s.stack = [{ id: 'howl', kind: 'ability', text: ['Howl'], card: bears }];
    expect(cardDetails(s, 'howl')).toEqual([{ kind: 'types', text: 'Legendary Creature - Elf Druid' }]);
    expect(cardDetails(s, 'bears')).toContainEqual({ kind: 'status', text: 'Tapped, Summoning sick' });
  });

  it('is empty for an unknown id', () => {
    expect(cardDetails(table([bears]), 'nope')).toEqual([]);
  });
});
