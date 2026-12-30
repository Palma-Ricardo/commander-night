// What a counter does, for a reader who has just met one. Pure, like card-details.

/** Those that give the ability they are named for (rule 122.1b). */
const KEYWORDS = [
  'flying', 'first strike', 'double strike', 'deathtouch', 'decayed', 'exalted', 'haste', 'hexproof',
  'indestructible', 'lifelink', 'menace', 'reach', 'shadow', 'trample', 'vigilance',
];

const NOTES = new Map<string, string>([
  ['+1/+1', 'It gets +1/+1 for each.'],
  ['-1/-1', 'It gets -1/-1 for each.'],
  ['loyalty', 'Its abilities add or remove these, and damage removes them. With none left it goes to the graveyard.'],
  ['defense', 'Damage removes these. With none left the battle is defeated.'],
  ['charge', 'No effect of its own: the card says what it is for.'],
  ['shield', 'If it would be dealt damage or destroyed by an effect, one of these is removed instead.'],
  ['stun', 'If it would untap, one of these is removed instead.'],
  ['finality', 'If it would go to the graveyard from the battlefield, it is exiled instead.'],
  ...KEYWORDS.map((name): [string, string] => [name, `It has ${name}.`]),
]);

/** A short note on what counters of this kind do; none for a kind that only its card gives
 *  a meaning, or that is not in the table. */
export function counterNote(name: string): string | undefined {
  return NOTES.get(name.toLowerCase());
}
