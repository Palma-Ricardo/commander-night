// Derived-state selectors (design §13 unit tier): status line (incl. mulligan
// fallback and prompt takeover), seat split, object lookup, commander-damage
// matrix, and the §7 prompt-driven affordances.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { decode } from '../src/protocol/codec';
import type { GameState, LogEntry, Permanent, Prompt, StateKeyframe } from '../src/protocol/protocol';
import {
  affordanceFor, combatLines, commanderDamageRows, commanderNames, commanderOwner, findObject, isBoardReachable,
  me, opponents,
  rematchCode, statusLine, targetName, unreachableCandidates,
} from '../src/state/selectors';
import { emptyScratch, type PromptStoreState } from '../src/stores/prompt';

function sample<T>(name: string): T {
  const text = fs.readFileSync(
    fileURLToPath(new URL(`../../../docs/protocol/samples/${name}`, import.meta.url)), 'utf8');
  const r = decode(text, { strict: true });
  if (!r.ok || r.msg === null) throw new Error(`sample ${name} did not decode`);
  return r.msg as T;
}

const state = (): GameState =>
  structuredClone(sample<StateKeyframe>('game.state.json').state);

const scratchWith = (over: Partial<PromptStoreState>): PromptStoreState =>
  ({ ...emptyScratch(), ...over });

describe('players', () => {
  it('me/opponents split preserves seat rotation', () => {
    const s = state();
    expect(me(s)?.name).toBe('Ricardo');
    expect(opponents(s).map(p => p.name)).toEqual(['ai_1']);
  });
});

describe('object lookup', () => {
  it('finds cards across zones', () => {
    const s = state();
    expect(findObject(s, 'perm-1')?.name).toBe('Command Tower');
    expect(findObject(s, 'gy-1')?.name).toBe('Arcane Signet');
    expect(findObject(s, 'cmd-1')?.name).toBe('Lathril, Blade of the Elves');
    expect(findObject(s, 'hand-1')?.name).toBe('Elvish Mystic');
    expect(findObject(s, 'stack-1')?.name).toBe('Reality Shift');
    expect(findObject(s, 'nope')).toBeUndefined();
  });

  it('targetName prefers players, falls back to objects', () => {
    const s = state();
    expect(targetName(s, 'p2')).toBe('ai_1');
    expect(targetName(s, 'perm-1')).toBe('Command Tower');
    expect(targetName(s, 'gone')).toBe('unknown target');
  });
});

describe('statusLine', () => {
  it('derives step + waiting-for from state (protocol §2)', () => {
    expect(statusLine(state())).toBe('T3 · First main — waiting for Ricardo');
  });

  it('a pending prompt message takes over', () => {
    expect(statusLine(state(), 'Pay {1}{U}')).toBe('Pay {1}{U}');
  });

  it('falls back to Mulligans while turn structure is absent (§6)', () => {
    const s = state();
    delete s.turn.phase;
    delete s.turn.step;
    delete s.turn.activePlayerId;
    delete s.turn.priorityPlayerId;
    expect(statusLine(s)).toBe('Mulligans');
  });
});

describe('commander damage (data on the victim, §6)', () => {
  it('resolves commander names from any zone', () => {
    const s = state();
    const victim = s.players.find(p => p.id === 'p2')!;
    expect(commanderDamageRows(s, victim)).toEqual([
      { commanderId: 'cmd-1', commander: 'Lathril, Blade of the Elves', amount: 5, ownerId: 'p1' },
    ]);
  });

  it('empty when absent', () => {
    const s = state();
    expect(commanderDamageRows(s, s.players[0]!)).toEqual([]);
  });
});

describe('commander owners (§6)', () => {
  const victimOf = (s: GameState) => s.players.find(p => p.id === 'p2')!;
  /** The sample's commander moved from p1's command zone onto a battlefield. */
  const cast = (s: GameState, controllerId: string) => {
    const owner = s.players.find(p => p.id === 'p1')!;
    const card = owner.commandZone[0]!;
    owner.commandZone = [];
    const perm: Permanent = { ...card, controllerId, tapped: false, commander: true };
    s.players.find(p => p.id === controllerId)!.battlefield.push(perm);
  };

  it('is the player whose command zone holds it', () => {
    const s = state();
    s.players[1]!.commandZone = s.players[0]!.commandZone;
    s.players[0]!.commandZone = [];
    expect(commanderOwner(s, 'cmd-1')).toBe('p2');
    expect(commanderDamageRows(s, victimOf(s))[0]).toMatchObject({ commanderId: 'cmd-1', ownerId: 'p2' });
  });

  it('comes from the battlefield once the commander is cast', () => {
    const s = state();
    cast(s, 'p1');
    expect(commanderOwner(s, 'cmd-1')).toBe('p1');
    expect(commanderDamageRows(s, victimOf(s))[0]!.ownerId).toBe('p1');
  });

  it('ignores a battlefield permanent not flagged as a commander', () => {
    const s = state();
    expect(commanderOwner(s, 'perm-1')).toBeUndefined();
  });

  it('falls back to the remembered owner when the commander is nowhere visible', () => {
    const s = state();
    s.players[0]!.commandZone = [];
    expect(commanderDamageRows(s, victimOf(s), new Map([['cmd-1', 'p1']]))[0]!.ownerId).toBe('p1');
  });

  it('is unknown with no sighting and no memory', () => {
    const s = state();
    s.players[0]!.commandZone = [];
    expect(commanderOwner(s, 'cmd-1')).toBeUndefined();
    expect(commanderDamageRows(s, victimOf(s))).toEqual([
      { commanderId: 'cmd-1', commander: 'unknown commander', amount: 5 },
    ]);
  });

  it('keeps the remembered owner of a stolen commander', () => {
    const s = state();
    cast(s, 'p2');
    expect(commanderDamageRows(s, victimOf(s), new Map([['cmd-1', 'p1']]))[0]!.ownerId).toBe('p1');
  });
});

describe('commanderNames (§6, the two places a commander shows as one)', () => {
  it('reads the command zone', () => {
    const p = state().players.find(x => x.id === 'p1')!;
    expect(commanderNames(p)).toEqual(['Lathril, Blade of the Elves']);
  });

  it('reads a flagged permanent once the commander is cast and the zone empties', () => {
    const p = state().players.find(x => x.id === 'p1')!;
    p.commandZone = [];
    p.battlefield[0] = { ...p.battlefield[0]!, name: 'Lathril, Blade of the Elves', commander: true };
    expect(commanderNames(p)).toEqual(['Lathril, Blade of the Elves']);
  });

  it('does not double-count the same commander in both places', () => {
    const p = state().players.find(x => x.id === 'p1')!;
    p.battlefield[0] = { ...p.battlefield[0]!, name: 'Lathril, Blade of the Elves', commander: true };
    expect(commanderNames(p)).toEqual(['Lathril, Blade of the Elves']);
  });

  it('is empty for a player whose commander is in neither place', () => {
    const p = state().players.find(x => x.id === 'p2')!;
    expect(commanderNames(p)).toEqual([]);
  });
});

describe('combatLines', () => {
  it('renders attacker → defender with blockers', () => {
    const s = state();
    s.combat = [{ attackerIds: ['perm-1'], defenderId: 'p2', blockerIds: [], blocked: false }];
    expect(combatLines(s)).toEqual(['Command Tower → ai_1']);
  });
});

describe('affordanceFor (§7)', () => {
  const priority = sample<Prompt>('game.prompt.priority.json');

  it('priority: non-mana actions highlight; mana-only never does', () => {
    const scratch = scratchWith({ pending: priority });
    const aff = affordanceFor(scratch, '3f2a9d1e-6c47-4b2e-9a10-8e5d21f7b0c4');
    expect(aff).toMatchObject({ kind: 'action' });

    const manaOnly = {
      ...priority,
      playable: { 'land-9': [{ kind: 'mana' as const, text: '{T}: Add {G}.' }] },
    };
    expect(affordanceFor(scratchWith({ pending: manaOnly }), 'land-9'))
      .toMatchObject({ kind: 'manaOnly' });
    expect(affordanceFor(scratchWith({ pending: manaOnly }), 'other')).toBeUndefined();
  });

  it('combat: candidates and declared toggle affordances; playable ignored', () => {
    const combat = sample<Prompt>('game.prompt.priority.combat.json');
    const scratch = scratchWith({ pending: combat });
    if (combat.kind !== 'priority' || combat.combat === undefined) throw new Error('bad sample');
    const cand = combat.combat.candidates[0]!;
    expect(affordanceFor(scratch, cand)).toEqual({ kind: 'combatCandidate', role: combat.combat.role });
    for (const d of combat.combat.declared) {
      expect(affordanceFor(scratch, d)).toEqual({ kind: 'combatDeclared', role: combat.combat.role });
    }
  });

  it('chooseTargets: candidates carry selection state', () => {
    const targets = sample<Prompt>('game.prompt.chooseTargets.json');
    const scratch = scratchWith({ pending: targets, selected: ['aaa-1'] });
    expect(affordanceFor(scratch, 'aaa-1')).toEqual({ kind: 'target', selected: true });
    expect(affordanceFor(scratch, 'bbb-2')).toEqual({ kind: 'target', selected: false });
    expect(affordanceFor(scratch, 'zzz')).toBeUndefined();
  });

  it('payMana: sources highlight, cantPay flows through', () => {
    const pay = sample<Prompt>('game.prompt.payMana.json');
    const scratch = scratchWith({ pending: pay, cantPay: ['land-2'] });
    expect(affordanceFor(scratch, 'land-1')).toEqual({ kind: 'source', cantPay: false });
    expect(affordanceFor(scratch, 'land-2')).toEqual({ kind: 'source', cantPay: true });
  });

  it('no pending prompt → no affordances anywhere', () => {
    expect(affordanceFor(scratchWith({}), 'perm-1')).toBeUndefined();
  });
});

describe('rematchCode (§10 rematch convention)', () => {
  const chat = (seq: number, text: string, kind: 'chat' | 'game' = 'chat'): LogEntry =>
    ({ t: 'game.log', seq, gameId: 'g1', ts: 0, kind, text, playerId: 'p2' });

  it('matches the posted line, latest wins, tolerant of arrow mangling', () => {
    expect(rematchCode([chat(1, 'Rematch → AB12CD')])).toBe('AB12CD');
    expect(rematchCode([chat(1, 'Rematch -> AB12CD')])).toBe('AB12CD');
    expect(rematchCode([chat(1, 'Rematch AB12CD ')])).toBe('AB12CD');
    expect(rematchCode([chat(1, 'Rematch → OLD111'), chat(2, 'Rematch → NEW222')])).toBe('NEW222');
  });

  it('ignores non-chat lines, mid-sentence mentions, and plain chatter', () => {
    expect(rematchCode([chat(1, 'Rematch → AB12CD', 'game')])).toBeUndefined();
    expect(rematchCode([chat(1, 'shall we Rematch → AB12CD?')])).toBeUndefined();
    expect(rematchCode([chat(1, 'rematch anyone?')])).toBeUndefined();
    expect(rematchCode([])).toBeUndefined();
  });
});

// Live-caught 2026-07-19: "Select a nonland card from ai_2 graveyard" rendered
// a required chooseTargets whose only candidates sat in a graveyard — a face
// pile (§8), so nothing highlighted and the dock exposed zero enabled
// controls. The dock now offers unreachable candidates itself (§13).
describe('board reachability (no-dead-end targets)', () => {
  it('battlefield, my hand, command zone and stack are clickable on the board', () => {
    const s = state();
    for (const id of ['perm-1', 'hand-1', 'cmd-1', 'stack-1']) {
      expect(isBoardReachable(s, id), id).toBe(true);
    }
  });

  it('graveyard cards and ids outside this seat’s view are not', () => {
    const s = state();
    expect(isBoardReachable(s, 'gy-1')).toBe(false);
    expect(isBoardReachable(s, 'nobody-knows-this-id')).toBe(false);
  });

  it('an ability on the stack is clickable as itself, not as its source card', () => {
    const s = state();
    s.stack = [{ id: 'dies-trigger', kind: 'ability', text: [], card: findObject(s, 'gy-1')! }];
    expect(isBoardReachable(s, 'dies-trigger')).toBe(true);
    expect(isBoardReachable(s, 'gy-1')).toBe(false);   // a face pile must still offer it
  });

  it('unreachableCandidates strands exactly the pile/unknown ones, labelled', () => {
    const s = state();
    const stranded = unreachableCandidates(s, ['perm-1', 'gy-1', 'ghost-9']);
    expect(stranded.map(x => x.id)).toEqual(['gy-1', 'ghost-9']);
    expect(stranded[0]!.card?.id).toBe('gy-1');
    expect(stranded[0]!.label).not.toBe('');
    expect(stranded[1]!.card).toBeUndefined();   // unknown id still answerable
  });
});
