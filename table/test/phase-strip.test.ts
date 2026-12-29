import { describe, expect, it } from 'vitest';
import type { GameState, Step } from '@night/core/protocol/protocol';
import { DEFAULT_SETTINGS } from '@night/core/stores/settings';
import { stripCells } from '../src/chrome/phase-strip';

const state = (activePlayerId: string, step?: Step): GameState =>
  ({ me: { playerId: 'me' }, turn: { n: 3, activePlayerId, step } } as unknown as GameState);

const { stops } = DEFAULT_SETTINGS;
const cell = (cells: ReturnType<typeof stripCells>, step: Step) => cells.find(c => c.step === step)!;

describe('stripCells', () => {
  it('has one cell per step with priority, in turn order', () => {
    expect(stripCells(state('me', 'DRAW'), stops).map(c => c.step)).toEqual([
      'UPKEEP', 'DRAW', 'PRE_MAIN', 'BEGIN_COMBAT', 'DECLARE_ATTACKERS', 'DECLARE_BLOCKERS',
      'FIRST_COMBAT_DAMAGE', 'COMBAT_DAMAGE', 'END_COMBAT', 'POST_MAIN', 'END_TURN',
    ]);
    expect(cell(stripCells(state('me', 'DRAW'), stops), 'DRAW').label).toBe('Draw');
  });

  it('marks only the current step', () => {
    expect(stripCells(state('me', 'END_COMBAT'), stops).filter(c => c.current).map(c => c.step))
      .toEqual(['END_COMBAT']);
  });

  it('marks no step current before the first turn', () => {
    expect(stripCells(state('me'), stops).some(c => c.current)).toBe(false);
  });

  it('reads my stops on my turn', () => {
    const cells = stripCells(state('me', 'DRAW'), stops);
    expect(cell(cells, 'PRE_MAIN').stop).toBe(true);
    expect(cell(cells, 'POST_MAIN').stop).toBe(true);
    expect(cell(cells, 'UPKEEP').stop).toBe(false);
  });

  it("reads their stops on an opponent's turn", () => {
    const cells = stripCells(state('them', 'DRAW'), stops);
    expect(cells.filter(c => c.stoppable).map(c => c.stop)).toEqual(Array(7).fill(false));
  });

  it('can show the other turn kind', () => {
    const cells = stripCells(state('them', 'DRAW'), stops, 'mine');
    expect(cell(cells, 'PRE_MAIN').stop).toBe(true);
    expect(cell(cells, 'DRAW').current).toBe(true);
  });

  it('always stops at the combat declaration and damage steps', () => {
    for (const active of ['me', 'them']) {
      const fixed = stripCells(state(active, 'DRAW'), stops).filter(c => !c.stoppable);
      expect(fixed.map(c => c.step)).toEqual(
        ['DECLARE_ATTACKERS', 'DECLARE_BLOCKERS', 'FIRST_COMBAT_DAMAGE', 'COMBAT_DAMAGE']);
      expect(fixed.every(c => c.stop)).toBe(true);
    }
  });
});
