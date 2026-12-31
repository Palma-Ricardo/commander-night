// The furniture model on its own: what a state puts on the felt, with no scene and
// no Pixi text. Every glyph is 0.6 of its size wide, so a chip's width can be read off its label.

import { Text, TextStyle } from 'pixi.js';
import { describe, expect, it } from 'vitest';
import { seatColorNumber, type GameState, type Id, type Player } from '@night/core';
import type { Point, Rect } from '../src/layout/types';
import { MIDDLE, seatLayouts } from '../src/layout/world';
import { buildFurniture, CommanderMemo, placardParts, type MeasureText } from '../src/scene/furniture';
import { labelWidth, measureLabel, type LabelStyle } from '../src/scene/FurnitureLabels';
import { fourSeats, mkCommander, mkCreature, mkPerm } from './helpers';
import { standInCanvas } from './scene-harness';

const measure: MeasureText = (text, style) => text.length * 0.6 * Number(style.fontSize);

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
const counters = (...rows: [string, number][]): Partial<Player> =>
  ({ counters: rows.map(([name, count]) => ({ name, count })) });
const inside = (r: Rect, box: Rect): boolean =>
  r.x >= box.x && r.y >= box.y && r.x + r.w <= box.x + box.w && r.y + r.h <= box.y + box.h;
const middle = ({ x, y, w, h }: Rect): Point => ({ x: x + w / 2, y: y + h / 2 });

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

  it('puts 40 life on a bare placard, with no damage from each opponent', () => {
    const state = seated({ life: 40 });
    const { model, seat } = build(state);
    const { placard } = seat('p2');
    expect(model.placards.find(p => p.playerId === 'p2'))
      .toEqual({ playerId: 'p2', rect: placard, life: 40, chips: [], commander: ['0', '0', '0'] });
    expect(model.placardShapes.filter(s => s.rect.x === placard.x && s.rect.y === placard.y)).toEqual([{
      rect: placard, fill: { color: 0x1a1610, alpha: 1 },
      stroke: { width: 3, color: seatColorNumber(state, 'p2'), alpha: 1 },
    }]);
    expect(model.placardShapes.filter(s => inside(s.rect, placard))).toHaveLength(4);
    expect(model.placardLabels.filter(l => l.key.startsWith('p2:')).map(l => l.text)).toEqual(['40', '0', '0', '0']);
    expect(model.placardLabels[0]).toMatchObject({ ax: 0.5, ay: 0.5, anchor: middle(placardParts(seat('p1')).life) });
  });

  it('lays a placard out from the table\u2019s center: life, the counters, then commander damage', () => {
    const { seat } = build(seated());
    for (const id of ['p1', 'p2', 'p3', 'p4']) {
      const { placard, corner } = seat(id);
      const { life, counters: between, commander } = placardParts(seat(id));
      for (const r of [life, between, ...commander]) expect(inside(r, placard)).toBe(true);
      const from = (r: Rect): [number, number] =>
        (corner.left ? [MIDDLE.x - r.x - r.w, MIDDLE.x - r.x] : [r.x - MIDDLE.x, r.x + r.w - MIDDLE.x]);
      expect(from(life)[1]).toBeLessThan(from(between)[0]);
      expect(commander).toHaveLength(3);
      commander.forEach((r, i) => {
        expect(from(between)[1]).toBeLessThan(from(r)[0]);
        expect(r.x).toBe(commander[0]!.x);
        // From the top down, as the player reads them.
        if (i > 0) expect(Math.sign(r.y - commander[i - 1]!.y)).toBe(corner.bottom ? 1 : -1);
      });
    }
  });

  it('has a chip for each opponent in turn order, in their color, and dims a 0', () => {
    const state = seated(damage(['cmd-3', 7]));
    const { model } = build(state);
    const seats = seatLayouts(state);
    seats.forEach((seat, d) => {
      const next = [1, 2, 3].map(i => seats[(d + i) % 4]!.player.id);
      placardParts(seat).commander.forEach((rect, i) => {
        const owner = next[i]!, color = seatColorNumber(state, owner);
        const hit = seat.player.id === 'p2' && owner === 'p3';
        const chip = model.placardShapes.find(s => s.rect.x === rect.x && s.rect.y === rect.y)!;
        expect(chip).toMatchObject({ rect, fill: { color } });
        expect(chip.fill!.alpha === 1).toBe(hit);
        expect(model.placardLabels.find(l => l.key === `${seat.player.id}:placard:cmdr:${owner}`))
          .toMatchObject({ text: hit ? '7' : '0', anchor: middle(rect) });
      });
    });
  });

  it('gives a shorter table a chip for each opponent there is', () => {
    const state = seated();
    state.players.length = 2;
    expect(build(state).model.placards.map(p => p.commander)).toEqual([['0'], ['0']]);
  });

  it('shows what each of a pair of commanders dealt, the most first', () => {
    const { model } = build(seated(damage(['cmd-1', 4], ['cmd-2', 12], ['cmd-3', 5])));
    const { commander } = model.placards.find(p => p.playerId === 'p2')!;
    expect([...commander].sort()).toEqual(['0', '12/4', '5']);
  });

  it('puts damage from a commander of nobody known, or of the player\u2019s own, among the counters', () => {
    const state = seated(damage(['stranger', 5]));
    Object.assign(state.players[0]!, damage(['cmd-1', 3]));
    const { model } = build(state);
    const shown = (id: Id) => model.placards.find(p => p.playerId === id)!;
    expect(shown('p2')).toMatchObject({ chips: ['5'], commander: ['0', '0', '0'] });
    expect(shown('p1')).toMatchObject({ chips: ['3'], commander: ['0', '0', '0'] });
  });

  it.each([[20, 9, false], [21, 10, true]])('rings lethal damage and poison: %i and %i, %s', (dealt, count, lethal) => {
    const { model, seat } = build(seated({ ...damage(['cmd-3', dealt]), ...counters(['poison', count]) }));
    const labels = ['p2:placard:poison', 'p2:placard:cmdr:p3'].map(key => model.placardLabels.find(l => l.key === key)!);
    const { commander } = placardParts(seat('p2'));
    const rings = model.placardShapes.filter(s => s.stroke?.color === 0xd2452f && s.stroke.width === 4);
    expect(rings.map(s => middle(s.rect))).toEqual(lethal ? labels.map(l => l.anchor) : []);
    if (lethal) expect(commander).toContainEqual(rings[1]!.rect);
  });

  it('does not add two commanders up to a lethal 21', () => {
    const { model } = build(seated(damage(['cmd-1', 20], ['cmd-2', 20])));
    expect(model.placardShapes.filter(s => s.stroke?.color === 0xd2452f)).toEqual([]);
  });

  it('fits six different counters beside incoming damage', () => {
    const six = counters(['poison', 10], ['energy', 12], ['rad', 13], ['experience', 14], ['ticket', 15], ['verse', 16]);
    const state = attacked(seated(six));
    const { model, seat, chips } = build(state);
    expect(chips('p2')).toEqual(['⚔ 2', '☠ 10', '⚡ 12', '☢ 13', 'XP 14', 'tic 15', 'ver 16']);
    const { counters: between } = placardParts(seat('p2'));
    const labels = model.placardLabels.filter(l => chips('p2').includes(l.text));
    expect(labels).toHaveLength(7);
    const boxes = labels.map(l => {
      const box = model.placardShapes.filter(s => s.fill !== undefined
        && middle(s.rect).x === l.anchor.x && middle(s.rect).y === l.anchor.y).at(-1)!.rect;
      expect(box.w).toBeGreaterThan(measure(l.text, l.style));
      expect(inside(box, between)).toBe(true);
      return box;
    });
    boxes.forEach((a, i) => boxes.slice(i + 1).forEach(b => {
      expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
    }));
  });

  it('writes a counter\u2019s name out while there is room', () => {
    expect(build(seated(counters(['ticket', 2]))).chips('p2')).toEqual(['ticket 2']);
    expect(build(seated(counters(['a very long name', 2]))).chips('p2')).toEqual(['a v 2']);
  });

  it('counts what cannot fit, dropping the other counters first and incoming damage never', () => {
    const many = Array.from({ length: 30 }, (_, i): [string, number] => [`c${i}`, i]);
    const chips = build(attacked(seated({ ...damage(['stranger', 5]), ...counters(...many, ['poison', 3]) }))).chips('p2');
    expect(chips.slice(0, 3)).toEqual(['⚔ 2', '5', '☠ 3']);
    expect(chips.at(-1)).toBe(`+${33 - (chips.length - 1)}`);
  });

  it('shrinks a long life total into its place', () => {
    for (const life of [7, 40, 140, 4_000_000]) {
      const { model, seat } = build(seated({ life }));
      const label = model.placardLabels.find(l => l.key === 'p2:life')!;
      expect(measure(label.text, label.style)).toBeLessThanOrEqual(placardParts(seat('p2')).life.w);
      if (life <= 99) expect(label.style.fontSize).toBe(100);
    }
  });

  it('turns what is on a far seat’s plates, and its other text', () => {
    const state = seated();
    Object.assign(state.players[2]!, counters(['poison', 3], ['energy', 2]));
    const { model, seat } = build(state);
    const turns = new Map([...model.labels, ...model.placardLabels].map(l => [l.key, l.turned]));
    expect(turns.get('p3:name')).toEqual({ about: middle(seat('p3').nameplate) });
    for (const key of ['life', 'placard:poison', 'placard:energy', 'placard:cmdr:p1', 'pile:library', 'hand']) {
      expect(turns.get(`p3:${key}`), key).toEqual({});
    }
    for (const [key, turn] of turns) {
      const far = !seat(key.slice(0, 2)).corner.bottom;
      expect(turn !== undefined, key).toBe(far);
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
