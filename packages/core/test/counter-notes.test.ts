import { describe, expect, it } from 'vitest';
import { counterNote } from '../src/state/counter-notes';

describe('counterNote', () => {
  it.each([
    ['+1/+1', 'It gets +1/+1 for each.'],
    ['-1/-1', 'It gets -1/-1 for each.'],
    ['flying', 'It has flying.'],
    ['first strike', 'It has first strike.'],
  ])('says what %s does', (name, note) => { expect(counterNote(name)).toBe(note); });

  it.each([
    'loyalty', 'defense', 'charge', 'shield', 'stun', 'finality',
    'deathtouch', 'double strike', 'haste', 'hexproof', 'indestructible', 'lifelink', 'menace', 'reach', 'trample',
    'vigilance',
  ])('has a note for %s', name => { expect(counterNote(name)).toMatch(/^[A-Z].*\.$/); });

  it('reads the name in any case', () => {
    expect(counterNote('Shield')).toBe(counterNote('shield'));
  });

  it.each(['oil', 'lore', '', 'constructor'])('has none for %j', name => { expect(counterNote(name)).toBeUndefined(); });
});
