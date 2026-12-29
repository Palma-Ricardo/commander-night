// The card details panel's lines: what an object is and what has happened to
// it, from the state alone. Pure — headless-testable, React-free.

import type { Card, GameState, Id, Permanent } from '../protocol/protocol';
import { findObject, objectName } from './selectors';

export interface DetailLine { kind: 'types' | 'stats' | 'counter' | 'status' | 'link'; text: string }

/** Lines in display order, each only when there is something to say; none for
 *  an id the state does not know. An ability on the stack gets its source's types. */
export function cardDetails(state: GameState, objectId: Id): DetailLine[] {
  const card = findObject(state, objectId);
  if (card === undefined) return [];
  const isAbility = state.stack.some(item => item.id === objectId && item.kind === 'ability');
  const perm = state.players.flatMap(p => p.battlefield).find(p => p.id === objectId);
  const lines: DetailLine[] = [];
  const add = (kind: DetailLine['kind'], text: string) => {
    if (text !== '') lines.push({ kind, text });
  };

  const types = [...card.supertypes, ...card.types].map(titleCase).join(' ');
  add('types', [types, card.subtypes.join(' ')].filter(part => part !== '').join(' - '));
  if (isAbility) return lines;   // the rest is about its source
  add('stats', stats(card, perm));
  for (const c of card.counters ?? []) add('counter', `${c.name} ×${c.count}`);
  add('status', statusFlags(card, perm).join(', '));

  if (perm?.attachedTo !== undefined) {
    const host = state.players.find(p => p.id === perm.attachedTo)?.name
      ?? objectName(state, perm.attachedTo);
    if (host !== undefined) add('link', `Attached to ${host}`);
  }
  const carried = (perm?.attachments ?? [])
    .map(id => objectName(state, id))
    .filter(name => name !== undefined);
  if (carried.length > 0) add('link', `Carries ${carried.join(', ')}`);
  return lines;
}

/** The wire's card types are enum names (`CREATURE`). */
function titleCase(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/** Gated by type: XMage ships "0" power, toughness, loyalty and defense on
 *  cards that have none. */
function stats(card: Card, perm: Permanent | undefined): string {
  if (card.types.includes('CREATURE') && card.power !== undefined && card.toughness !== undefined) {
    const damage = perm?.damage ?? 0;
    return `${card.power}/${card.toughness}${damage > 0 ? `, ${damage} damage` : ''}`;
  }
  if (card.types.includes('PLANESWALKER') && card.loyalty !== undefined) return `Loyalty ${card.loyalty}`;
  if (card.types.includes('BATTLE') && card.defense !== undefined) return `Defense ${card.defense}`;
  return '';
}

function statusFlags(card: Card, perm: Permanent | undefined): string[] {
  const flags: [boolean | undefined, string][] = [
    [perm?.tapped, 'Tapped'],
    [perm?.summoningSick, 'Summoning sick'],
    [card.token, 'Token'],
    [perm?.copy, 'Copy'],
    [card.faceDown, 'Face-down'],
    [perm?.transformed, 'Transformed'],
    [perm?.flipped, 'Flipped'],
    [perm?.commander, 'Commander'],
  ];
  return flags.filter(([on]) => on === true).map(([, label]) => label);
}
