// The furniture model on its own: what a state puts on the felt, with no scene and
// no Pixi text. Every glyph measures 8 px, so a chip's width can be read off its label.

import { Text, TextStyle } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { seatColorNumber, type GameState, type Id, type Player } from '@night/core';
import { seatLayouts } from '../src/layout/world';
import { buildFurniture, CommanderMemo, type MeasureText } from '../src/scene/furniture';
import { labelWidth, measureLabel, type LabelStyle } from '../src/scene/FurnitureLabels';
import { fourSeats, mkCommander, mkCreature, mkPerm } from './helpers';
import { standInCanvas } from './scene-harness';

const measure: MeasureText = text => text.length * 8;

function build(state: GameState) {
  const commanders = new CommanderMemo();
  commanders.remember(state);
  const seats = seatLayouts(state);
  const model = buildFurniture({ state, seats, commanders, prompt: undefined }, measure);
  return {
    model,
    seat: (id: Id) => seats.find(s => s.player.id === id)!,
    chips: (id: Id) => model.placards.find(p => p.playerId === id)!.chips,
  };
}

/** Four seats; p1 has the commanders `cmd-1` and `cmd-2`, p3 has `cmd-3`. */
function seated(p2: Partial<Player> = {}): GameState {
  const state = fourSeats();
  const [one, two, three] = state.players;
  one!.commandZone = [
    { ...mkCommander('Krenko, Mob Boss'), id: 'cmd-1' }, { ...mkCommander('Tymna the Weaver'), id: 'cmd-2' },
  ];
  three!.commandZone = [{ ...mkCommander('Atraxa'), id: 'cmd-3' }];
  Object.assign(two!, p2);
  return state;
}

/** p1's 2/2 attacks p2, unblocked. */
function attacked(state: GameState): GameState {
  const attacker = mkPerm('p1', mkCreature());
  state.players[0]!.battlefield.push(attacker);
  state.combat = [{ attackerIds: [attacker.id], defenderId: 'p2', blockerIds: [], blocked: false }];
  return state;
}

const damage = (...rows: [Id, number][]): Partial<Player> =>
  ({ commanderDamage: rows.map(([fromCommanderId, amount]) => ({ fromCommanderId, amount })) });
const poison: Partial<Player> = { counters: [{ name: 'poison', count: 3 }] };

describe('the furniture model', () => {
  it('outlines each mat in its seat\u2019s color, my own heavier and solid', () => {
    const state = seated();
    const { model, seat } = build(state);
    for (const { id } of state.players) {
      const mine = id === state.me.playerId;
      expect(model.shapes).toContainEqual({
        rect: seat(id).mat, stroke: { width: mine ? 4 : 3, color: seatColorNumber(state, id), alpha: mine ? 1 : 0.75 },
      });
    }
  });

  it('puts 40 life with no chips on a bare placard', () => {
    const state = seated({ life: 40 });
    const { model, seat } = build(state);
    const { placard, corner } = seat('p2');
    expect(model.placards.find(p => p.playerId === 'p2')).toEqual({ playerId: 'p2', rect: placard, life: 40, chips: [] });
    expect(model.placardShapes.filter(s => s.rect.x === placard.x && s.rect.y === placard.y)).toEqual([{
      rect: placard, fill: { color: 0x1a1610, alpha: 1 },
      stroke: { width: 2, color: seatColorNumber(state, 'p2'), alpha: 1 },
    }]);
    expect(model.placardShapes).toHaveLength(4);
    expect(model.placardLabels.filter(l => l.key!.startsWith('p2:'))).toEqual([expect.objectContaining({
      key: 'p2:life', text: '40', ax: corner.left ? 1 : 0, ay: 0.5,
      anchor: { x: corner.left ? placard.x + placard.w - 8 : placard.x + 8, y: placard.y + placard.h / 2 },
    })]);
  });

  it('turns what is on a far seat’s plates about them, and its other text in place', () => {
    const counters = [{ name: 'poison', count: 3 }, { name: 'energy', count: 2 }];
    const state = seated();
    state.players[2]!.counters = counters;
    const { model, seat } = build(state);
    const { nameplate, placard } = seat('p3');
    const middle = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => ({ x: x + w / 2, y: y + h / 2 });
    const turns = new Map([...model.labels, ...model.placardLabels].map(l => [l.key, l.turned]));
    expect(turns.get('p3:name')).toEqual({ about: middle(nameplate) });
    expect(turns.get('p3:life')).toEqual({ about: middle(placard) });
    expect(turns.get('p3:placard:poison')).toEqual({ about: middle(placard) });
    // The strip of counters is off the plate, and turns about its own middle.
    expect(turns.get('p3:chip:counter:energy')).toEqual({ about: { x: middle(nameplate).x, y: expect.any(Number) } });
    expect(turns.get('p3:chip:counter:energy')!.about!.y).not.toBe(middle(nameplate).y);
    expect([turns.get('p3:pile:library'), turns.get('p3:hand')]).toEqual([{}, {}]);
    for (const [key, turn] of turns) if (/^p[12]:/.test(key)) expect(turn).toBeUndefined();
  });

  it('sheds names, then the smallest commander damage, then poison, and incoming damage never', () => {
    const two = damage(['cmd-1', 12], ['cmd-2', 11]);
    const three = damage(['cmd-1', 12], ['cmd-2', 11], ['cmd-3', 10]);
    expect(build(seated({ life: 40, ...two })).chips('p2')).toEqual(['Kre 12', 'Tym 11']);
    expect(build(seated({ life: 40, ...two, ...poison })).chips('p2')).toEqual(['12', '11', '☠ 3']);
    const under = (life: number) => build(attacked(seated({ life, ...three, ...poison }))).chips('p2');
    expect(under(40)).toEqual(['⚔ 2', '12', '☠ 3', '+2']);
    expect(under(400)).toEqual(['⚔ 2', '☠ 3', '+3']);
    expect(under(4_000_000)).toEqual(['⚔ 2', '+4']);
  });

  it('sizes a chip box by its measured label, and hides the labels that lost their place', () => {
    const { model } = build(attacked(seated({ life: 400, ...damage(['cmd-1', 12]), ...poison })));
    const shown = model.placardLabels.filter(l => l.key!.startsWith('p2:') && l.hidden !== true);
    expect(shown.map(l => l.text)).toEqual(['400', '⚔ 2', '☠ 3', '12']);
    expect(model.placardLabels.filter(l => l.hidden).map(l => l.text)).toEqual(['Kre 12']);
    for (const l of shown.slice(1)) {
      const box = model.placardShapes.find(s => s.rect.x + s.rect.w / 2 === l.anchor.x)!;
      expect(box.rect.w).toBe(l.text.length * 8 + 10);
    }
  });

  it('warns of incoming damage until the damage is dealt', () => {
    const state = attacked(seated());
    expect(build(state).chips('p2')).toEqual(['⚔ 2']);
    state.turn = { ...state.turn, phase: 'COMBAT', step: 'COMBAT_DAMAGE' };
    expect(build(state).chips('p2')).toEqual([]);
  });
});

describe('measureLabel', () => {
  standInCanvas(0.6);

  it('gives the width the drawn label has', () => {
    const styles: LabelStyle[] = [
      { fontFamily: 'Georgia, serif', fontSize: 30, fontWeight: '700' },
      { fontFamily: 'ui-monospace, monospace', fontSize: 15, letterSpacing: 1 },
      { fontFamily: 'ui-monospace, monospace', fontSize: 13, fontWeight: '700' },
    ];
    for (const style of styles) {
      for (const ax of [0, 0.5, 1]) {
        const node = new Text({ text: '⚔ 137', style: new TextStyle(style) });
        node.anchor.set(ax, 0.5);
        expect(measureLabel('⚔ 137', style)).toBe(labelWidth(node));
        node.destroy({ style: true });
      }
    }
  });
});
