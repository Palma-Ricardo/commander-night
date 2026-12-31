import { describe, expect, it } from 'vitest';
import {
  CARD_H, CARD_W, CENTER_GAP, displaySeats, gapRect, HAND_GAP, layoutWorld, MAT_INSET, MIDDLE, NAMEPLATE, OPP_HAND_MAX, opponentHandHalfWidth,
  PLACARD, PLACARD_GAP, RAIL, seatLayouts, seatOfPlayer, seatQuadrantRect, TAP_ANGLE, WORLD,
  type SeatLayout,
} from '../src/layout/world';
import type { Card, GameState, Id, Permanent, Spot } from '@night/core';
import { boardRect, spotToWorld } from '../src/layout/board-rect';
import { spotOf } from '@night/core/state/grid';
import type { PlacedActor, Point } from '../src/layout/types';
import { cellSpot, cid, fourSeats, mkCard, mkCreature, mkLand, mkPerm, mkPlayer, mkState } from './helpers';

const byKey = (placed: PlacedActor[]): Map<string, PlacedActor> => new Map(placed.map(p => [p.key, p]));
/** The default grid's first cell for a permanent, or a land, of `seat`: its center's y. */
const rowY = (seat: SeatLayout, lands: boolean): number =>
  spotToWorld([seat], { seat: seat.player.id, ...cellSpot(0, lands) })!.y;
const inRect = (p: PlacedActor, r: { x: number; y: number; w: number; h: number }, pad = 0): boolean =>
  p.placement.x >= r.x - pad && p.placement.x <= r.x + r.w + pad &&
  p.placement.y >= r.y - pad && p.placement.y <= r.y + r.h + pad;

describe('displaySeats', () => {
  // 1.4.60 hands us `players` in the OPPOSITE direction to play — turns advance by
  // decreasing index (verified on three live taps, see displaySeats) — so display
  // order walks it backwards to put whoever plays next at display 1.
  it('puts me at display seat 0, then the rest in turn order (players[] reversed)', () => {
    const state = fourSeats();
    const seats = displaySeats(state);
    expect(seats.map(p => p.id)).toEqual(['p1', 'p4', 'p3', 'p2']);
    expect(seats[0]!.id).toBe(state.me.playerId);
  });

  it('rotates the array when me is not players[0]', () => {
    const state = mkState(
      [mkPlayer('p1', 'A'), mkPlayer('p2', 'B'), mkPlayer('p3', 'C'), mkPlayer('p4', 'D')],
      'p3',
    );
    expect(displaySeats(state).map(p => p.id)).toEqual(['p3', 'p2', 'p1', 'p4']);
    expect(seatOfPlayer(state, 'p3')).toBe(0);
    expect(seatOfPlayer(state, 'p1')).toBe(2);
    expect(seatOfPlayer(state, 'nobody')).toBe(-1);
  });

  it('display 1 is the player who takes the next turn', () => {
    // players[] descending = turn order, so from me at index 0 the next turn is
    // players[n-1]; the seat after that is players[n-2], and so on.
    const state = fourSeats();
    const seats = displaySeats(state);
    const order = state.players.map(p => p.id);
    const meIdx = order.indexOf(state.me.playerId);
    for (let d = 1; d < order.length; d++) {
      const expected = order[(((meIdx - d) % order.length) + order.length) % order.length];
      expect(seats[d]!.id).toBe(expected);
    }
  });
});

describe('layoutWorld', () => {
  it('places every enumerated object as a distinct actor', () => {
    const state = fourSeats();
    const placed = layoutWorld(state, {});
    const keys = byKey(placed);
    expect(keys.size).toBe(placed.length);   // no key collisions

    for (const pl of state.players) {
      for (const perm of pl.battlefield) expect(keys.has(perm.id)).toBe(true);
      for (const c of pl.graveyard) expect(keys.has(c.id)).toBe(true);
      for (const c of pl.exile) expect(keys.has(c.id)).toBe(true);
      for (const c of pl.commandZone) expect(keys.has(c.id)).toBe(true);
    }
  });

  it('is deterministic — identical input, identical placements', () => {
    const state = fourSeats();
    expect(layoutWorld(state, {})).toEqual(layoutWorld(state, {}));
  });

  it('takes no viewport: the signature is state and spots only', () => {
    // Compile-time contract (design §6.2). A runtime witness: two very different
    // "windows" cannot change the result because there is no window argument.
    expect(layoutWorld.length).toBe(2);
  });

  it('assigns each seat to its mockup quadrant (you bottom-left, clockwise)', () => {
    const state = fourSeats();
    const placed = layoutWorld(state, {});
    // Quadrant is keyed on DISPLAY seat, which is not the players[] index — that
    // list runs opposite to turn order (see displaySeats).
    state.players.forEach(pl => {
      const quad = seatQuadrantRect(seatOfPlayer(state, pl.id));
      const board = placed.filter(p => p.placement.ownerId === pl.id && p.placement.zone === 'battlefield');
      expect(board.length).toBeGreaterThan(0);
      // battlefield rows sit inside the owner's quadrant (half a card of overflow ok)
      for (const b of board) expect(inRect(b, quad, 90)).toBe(true);
    });
  });

  it('renders opponent hands as face-down backs, count = handSize; not my own', () => {
    const state = fourSeats();
    const placed = layoutWorld(state, {});
    for (const pl of state.players) {
      const backs = placed.filter(p => p.key.startsWith(`${pl.id}:hand:`));
      if (pl.id === state.me.playerId) {
        expect(backs.length).toBe(0);           // my hand is screen-space
      } else {
        expect(backs.length).toBe(pl.handSize);
        expect(backs.every(b => !b.placement.faceUp && b.card === undefined)).toBe(true);
      }
    }
  });

  it('caps an opponent fan at ten and dissolves its ends (#11)', () => {
    const them = mkPlayer('p2', 'Them', { handSize: 22 });
    const state = mkState([mkPlayer('p1', 'You', { human: true }), them], 'p1');
    const backs = layoutWorld(state, {}).filter(p => p.key.startsWith('p2:hand:'));
    expect(backs.length).toBe(OPP_HAND_MAX);
    const alphas = backs.map(b => b.placement.alpha ?? 1);
    expect(alphas[0]).toBeLessThan(0.5);                       // the outermost is nearly gone
    expect(alphas[0]).toBeLessThan(alphas[1]!);                // ...ramping inward
    expect(alphas[Math.floor(OPP_HAND_MAX / 2)]).toBe(1);      // the middle is solid
    expect(alphas.at(-1)).toBe(alphas[0]);                     // symmetric: both ends dissolve
    // The fan is no wider than one that fits, so it cannot run into the neighbour.
    const capped = opponentHandHalfWidth(22);
    expect(capped).toBe(opponentHandHalfWidth(OPP_HAND_MAX));
  });

  it('a hand at the cap is drawn plainly — the fade only means "there is more"', () => {
    const them = mkPlayer('p2', 'Them', { handSize: OPP_HAND_MAX });
    const state = mkState([mkPlayer('p1', 'You', { human: true }), them], 'p1');
    const backs = layoutWorld(state, {}).filter(p => p.key.startsWith('p2:hand:'));
    expect(backs.length).toBe(OPP_HAND_MAX);
    for (const b of backs) expect(b.placement.alpha).toBeUndefined();
  });

  it('caps the library back-stack but shows the pile', () => {
    const state = mkState([mkPlayer('p1', 'You', { human: true, librarySize: 70 })], 'p1');
    const lib = layoutWorld(state, {}).filter(p => p.placement.zone === 'library');
    expect(lib.length).toBe(8);                 // LIBRARY_MAX_VISIBLE, not 70
    expect(lib.every(p => !p.placement.faceUp)).toBe(true);
  });

  it('a revealed topCard rides the library pile face-up, under its real id (§6)', () => {
    const top = mkCard('Future Sight Peek', ['SORCERY']);
    const state = mkState(
      [mkPlayer('p1', 'You', { human: true, librarySize: 70, topCard: top })], 'p1');
    const lib = layoutWorld(state, {}).filter(p => p.placement.zone === 'library');
    expect(lib.length).toBe(8);                             // top replaces one back
    const face = lib.filter(p => p.placement.faceUp);
    expect(face.length).toBe(1);
    expect(face[0]!.objectId).toBe(top.id);                 // hover/affordance address it
    expect(face[0]!.card?.name).toBe('Future Sight Peek');
    // it sits on top: further from the camera than every back (y shrinks with depth)
    const minBackY = Math.min(...lib.filter(p => !p.placement.faceUp).map(p => p.placement.y));
    expect(face[0]!.placement.y).toBeLessThan(minBackY);
  });

  it('a curse sits in front of the cursed player, not its caster (#26)', () => {
    const caster = mkPlayer('p1', 'Caster', { human: true });
    const victim = mkPlayer('p2', 'Victim', {});
    const curse: Permanent = {
      ...mkPerm('p1', mkCard('Curse of Opulence', ['ENCHANTMENT'], { subtypes: ['Aura', 'Curse'] })),
      attachedTo: 'p2',
    };
    caster.battlefield = [...caster.battlefield, curse];
    const placed = layoutWorld(mkState([caster, victim], 'p1'), {});
    const hit = placed.find(p => p.objectId === curse.id);
    expect(hit).toBeDefined();
    expect(hit!.placement.ownerId).toBe('p2');            // the cursed seat's grid
    expect(hit!.placement.zone).toBe('battlefield');
    // and only once — the caster's grid withheld it
    expect(placed.filter(p => p.objectId === curse.id).length).toBe(1);
  });

  it('a topCard on a one-card library is the whole pile', () => {
    const top = mkCard('Last One', ['INSTANT']);
    const state = mkState(
      [mkPlayer('p1', 'You', { human: true, librarySize: 1, topCard: top })], 'p1');
    const lib = layoutWorld(state, {}).filter(p => p.placement.zone === 'library');
    expect(lib.length).toBe(1);
    expect(lib[0]!.placement.faceUp).toBe(true);
    expect(lib[0]!.objectId).toBe(top.id);
  });

  it('lays spells toward the seam and lands strictly behind them', () => {
    const you = mkPlayer('p1', 'You', {
      human: true,
      battlefield: [
        mkPerm('p1', mkCreature('A')), mkPerm('p1', mkCreature('B')),
        mkPerm('p1', mkLand('L1')), mkPerm('p1', mkLand('L2')),
      ],
    });
    const placed = layoutWorld(mkState([you], 'p1'), {});
    const spells = placed.filter(p => p.placement.zone === 'battlefield' && !p.card?.types.includes('LAND'));
    const lands = placed.filter(p => p.placement.zone === 'battlefield' && p.card?.types.includes('LAND'));
    // You are the bottom-left seat: the seam is above (smaller y), so lands (behind)
    // have a strictly larger y than every spell.
    const maxSpellY = Math.max(...spells.map(p => p.placement.y));
    const minLandY = Math.min(...lands.map(p => p.placement.y));
    expect(minLandY).toBeGreaterThan(maxSpellY);
  });

  it('pins lands to the rail row, below every non-land permanent', () => {
    const you = mkPlayer('p1', 'You', {
      human: true,
      battlefield: [mkPerm('p1', mkCreature('A')), mkPerm('p1', mkLand('L1')), mkPerm('p1', mkLand('L2'))],
    });
    const seat = seatLayouts(mkState([you], 'p1'))[0]!;
    const placed = layoutWorld(mkState([you], 'p1'), {});
    const lands = placed.filter(p => p.placement.zone === 'battlefield' && p.card?.types.includes('LAND'));
    // The land row is the board's last, at the rail, not tucked up behind
    // the spells — so it is pinned to the bottom regardless of how few spells there are.
    for (const l of lands) expect(l.placement.y).toBeCloseTo(rowY(seat, true), 5);
    expect(rowY(seat, true)).toBeGreaterThan(rowY(seat, false));   // rail is below the seam for you
  });

  it('draws lands the size of spells', () => {
    const you = mkPlayer('p1', 'You', {
      human: true,
      battlefield: [mkPerm('p1', mkCreature('A')), mkPerm('p1', mkLand('L1'))],
    });
    const state = mkState([you], 'p1');
    const placed = layoutWorld(state, {});
    const spell = placed.find(p => p.card?.name === 'A')!;
    const land = placed.find(p => p.card?.name === 'L1')!;
    expect(land.placement.scale).toBe(spell.placement.scale);
  });

  it('the land row clears the nameplate when every land is tapped, at any seat', () => {
    // A tapped card's lowest corner reaches past its cell, toward the plate.
    const state = fourSeats();
    for (const p of state.players) {
      p.battlefield = Array.from({ length: 16 }, (_, i) => ({ ...mkPerm(p.id, mkLand(`L${i}`)), tapped: true }));
    }
    const placed = layoutWorld(state, {}).filter(p => p.placement.zone === 'battlefield');
    const reach = (CARD_W / 2) * Math.sin(TAP_ANGLE) + (CARD_H / 2) * Math.cos(TAP_ANGLE);
    for (const { player, nameplate: n, corner } of seatLayouts(state)) {
      for (const { placement: { y } } of placed.filter(p => p.placement.ownerId === player.id)) {
        const clear = corner.bottom ? n.y - (y + reach) : y - reach - (n.y + n.h);
        expect(clear).toBeGreaterThanOrEqual(10);
        expect(clear).toBeLessThan(12);   // ...and is no farther from it than that
      }
    }
  });

  it('moves an animated land up to the creature rows, and home again when it wears off', () => {
    // A 3/3 Forest fights, so it has to stand with the creatures — leaving it in the
    // mana row makes it march to a battle lane from the back of the quadrant.
    const animated = mkCard('Forest', ['LAND', 'CREATURE'], {
      id: 'awoken', supertypes: ['Basic'], power: '3', toughness: '3',
    });
    const dormant = mkCard('Forest', ['LAND'], { id: 'awoken', supertypes: ['Basic'] });
    const board = (forest: Card) => mkPlayer('p1', 'You', {
      human: true,
      battlefield: [
        mkPerm('p1', mkCreature('A')),
        mkPerm('p1', mkCard('Island', ['LAND'], { id: 'plain-land' })),
        mkPerm('p1', forest),
      ],
    });
    const seat = seatLayouts(mkState([board(animated)], 'p1'))[0]!;
    const yOf = (pl: PlacedActor[], id: string): number =>
      pl.find(p => p.placement.zone === 'battlefield' && p.card?.id === id)!.placement.y;

    const awake = layoutWorld(mkState([board(animated)], 'p1'), {});
    expect(yOf(awake, 'awoken')).toBeCloseTo(rowY(seat, false), 5);      // with the creatures
    expect(yOf(awake, 'plain-land')).toBeCloseTo(rowY(seat, true), 5);   // the plain land stays put

    // Same permanent, animation ended: the type line is back to LAND, so is the card.
    const asleep = layoutWorld(mkState([board(dormant)], 'p1'), {});
    expect(yOf(asleep, 'awoken')).toBeCloseTo(rowY(seat, true), 5);
  });

  it('handles a crowded board (20 permanents) with no collisions', () => {
    const bf = Array.from({ length: 20 }, (_, i) =>
      mkPerm('p1', i % 3 === 0 ? mkLand(`L${i}`) : mkCreature(`C${i}`)));
    const placed = layoutWorld(mkState([mkPlayer('p1', 'You', { human: true, battlefield: bf })], 'p1'), {});
    const board = placed.filter(p => p.placement.zone === 'battlefield');
    expect(board.length).toBe(20);
    expect(new Set(board.map(p => p.key)).size).toBe(20);
    expect(new Set(board.map(p => `${p.placement.x},${p.placement.y}`)).size).toBe(20);
  });

  it('handles empty zones and empty state without crashing', () => {
    const bare = mkPlayer('p1', 'You', { human: true, battlefield: [], graveyard: [], exile: [], commandZone: [], librarySize: 0, handSize: 0 });
    expect(() => layoutWorld(mkState([bare], 'p1'), {})).not.toThrow();
    expect(layoutWorld(mkState([bare], 'p1'), {}).length).toBe(0);
  });

  it('keeps the stack off the felt (it is a screen-space pile now)', () => {
    const state = mkState([mkPlayer('p1', 'You', { human: true })], 'p1', {
      stack: [{ id: cid('stk'), kind: 'spell', controllerId: 'p1', text: [], card: mkCard('Cultivate', ['SORCERY']) }],
    });
    expect(layoutWorld(state, {}).some(p => p.placement.zone === 'stack')).toBe(false);
  });

  it('every world actor stays within the felt', () => {
    const placed = layoutWorld(fourSeats(), {});
    for (const p of placed) {
      expect(p.placement.x).toBeGreaterThanOrEqual(-40);
      expect(p.placement.x).toBeLessThanOrEqual(WORLD.w + 40);
      expect(p.placement.y).toBeGreaterThanOrEqual(-40);
      expect(p.placement.y).toBeLessThanOrEqual(WORLD.h + 40);
    }
  });
});

describe('card spots (protocol §10.2)', () => {
  const at = (placed: PlacedActor[], id: Id): Point => {
    const { x, y } = placed.find(p => p.key === id)!.placement;
    return { x, y };
  };
  const mine = (state: GameState, spot: { u: number; v: number }, seat = 'p1'): Point =>
    spotToWorld(seatLayouts(state), { seat, ...spot })!;
  const alone = (...battlefield: Permanent[]): GameState => mkState([
    mkPlayer('p1', 'You', { human: true, battlefield }), mkPlayer('p2', 'Ana', { battlefield: [] }),
  ], 'p1');

  it('five Forests are five cards at five places', () => {
    const forests = Array.from({ length: 5 },
      () => mkPerm('p1', mkCard('Forest', ['LAND'], { supertypes: ['Basic'] })));
    const placed = layoutWorld(alone(...forests), {}).filter(p => p.placement.zone === 'battlefield');
    expect(placed.map(p => p.key).sort()).toEqual(forests.map(f => f.id).sort());
    const xs = placed.map(p => p.placement.x).sort((a, b) => a - b);
    for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!).toBeGreaterThan(CARD_W);
  });

  it('a card lies at its spot, and stays there when another leaves', () => {
    const [a, b, c] = ['A', 'B', 'C'].map(n => mkPerm('p1', mkCreature(n))) as [Permanent, Permanent, Permanent];
    const spots: Record<Id, Spot> = {
      [a.id]: { seat: 'p1', ...cellSpot(0) }, [b.id]: { seat: 'p1', ...cellSpot(1) },
      [c.id]: { seat: 'p1', u: 0.4, v: 0.55 },
    };
    const before = layoutWorld(alone(a, b, c), spots);
    expect(at(before, c.id)).toEqual(mine(alone(), { u: 0.4, v: 0.55 }));
    const after = layoutWorld(alone(b, c), spots);
    expect(at(after, b.id)).toEqual(at(before, b.id));
    expect(at(after, c.id)).toEqual(at(before, c.id));
  });

  it('a card without a spot takes the first free cell of the grid', () => {
    const a = mkPerm('p1', mkCreature('A'));
    const b = mkPerm('p1', mkCreature('B'));
    const state = alone(b, a);
    const placed = layoutWorld(state, { [a.id]: { seat: 'p1', ...cellSpot(0) } });
    expect(at(placed, b.id)).toEqual(mine(state, cellSpot(1)));
    expect(at(layoutWorld(state, { [a.id]: { seat: 'gone', u: 0.5, v: 0.5 } }), a.id))
      .toEqual(mine(state, cellSpot(1)));
  });

  it('a card without a spot goes past a land that was moved among the permanents', () => {
    const land = mkPerm('p1', mkLand());
    const bear = mkPerm('p1', mkCreature());
    const placed = layoutWorld(alone(bear, land), { [land.id]: { seat: 'p1', ...spotOf(4, 3) } });
    expect(at(placed, bear.id)).toEqual(mine(alone(), cellSpot(2)));   // it lies over the first two cells
  });

  it('a card at the very edge of the grid stays whole on its own board', () => {
    const state = fourSeats();
    state.players.forEach(p => { p.battlefield = [0, 1, 2, 3].map(() => mkPerm(p.id, mkCreature())); });
    const corners = [spotOf(0, 0), spotOf(0, 28), spotOf(75, 0), spotOf(75, 28)];
    const spots = Object.fromEntries(state.players.flatMap(p =>
      p.battlefield.map((c, i) => [c.id, { seat: p.id, ...corners[i]! }])));
    const placed = layoutWorld(state, spots);
    for (const p of state.players) {
      const b = boardRect(seatLayouts(state)[seatOfPlayer(state, p.id)]!);
      for (const c of p.battlefield) {
        const { x, y } = at(placed, c.id);
        expect(Math.min(x - b.x, b.x + b.w - x)).toBeGreaterThanOrEqual(CARD_W / 2);
        expect(Math.min(y - b.y, b.y + b.h - y)).toBeGreaterThanOrEqual(CARD_H / 2);
      }
    }
  });

  it('an aura goes where its host goes, whatever spot of its own is on record', () => {
    const host = mkPerm('p1', mkCreature('Host'));
    const aura = { ...mkPerm('p1', mkCard('Rancor', ['ENCHANTMENT'])), attachedTo: host.id };
    const offset = (u: number, v: number) => {
      const placed = layoutWorld(alone(host, aura), {
        [host.id]: { seat: 'p1', u, v }, [aura.id]: { seat: 'p1', u: 0.9, v: 0.9 },
      });
      const h = at(placed, host.id), a = at(placed, aura.id);
      expect(h).toEqual(mine(alone(), { u, v }));
      return { x: a.x - h.x, y: a.y - h.y };
    };
    const here = offset(0.2, 0.3), there = offset(0.7, 0.6);
    expect(there.x).toBeCloseTo(here.x, 6);
    expect(there.y).toBeCloseTo(here.y, 6);
    expect(Math.hypot(here.x, here.y)).toBeLessThan(80);
  });

  it('a curse keeps to the grid of the cursed player, past the cards already there', () => {
    const bear = mkPerm('p2', mkCreature());
    const curse = { ...mkPerm('p1', mkCard('Curse', ['ENCHANTMENT'])), attachedTo: 'p2' };
    const state = mkState([
      mkPlayer('p1', 'You', { human: true, battlefield: [curse] }), mkPlayer('p2', 'Ana', { battlefield: [bear] }),
    ], 'p1');
    const placed = layoutWorld(state, {
      [bear.id]: { seat: 'p2', ...cellSpot(0) }, [curse.id]: { seat: 'p1', u: 0.5, v: 0.5 },
    });
    expect(at(placed, curse.id)).toEqual(mine(state, cellSpot(1), 'p2'));
  });

  it('an attacker leaves its spot for the lane, and is back at it after combat', () => {
    const a = mkPerm('p1', mkCreature('A'));
    const state = alone(a);
    const spots = { [a.id]: { seat: 'p1', u: 0.3, v: 0.6 } };
    const fighting = layoutWorld({
      ...state, combat: [{ attackerIds: [a.id], defenderId: 'p2', blockerIds: [], blocked: false }],
    }, spots);
    expect(at(fighting, a.id).y).toBeLessThan(WORLD.h / 2);     // across the seam
    expect(at(layoutWorld(state, spots), a.id)).toEqual(mine(state, { u: 0.3, v: 0.6 }));
  });
});

describe('seatLayouts furniture', () => {
  it('gives each seat a nameplate and four pile anchors inside its quadrant', () => {
    const state = fourSeats();
    seatLayouts(state).forEach((seat, i) => {
      const quad = seatQuadrantRect(i);
      expect(seat.nameplate.x).toBeGreaterThanOrEqual(quad.x - 4);
      expect(seat.nameplate.x + seat.nameplate.w).toBeLessThanOrEqual(quad.x + quad.w + 4);
      for (const zone of ['library', 'graveyard', 'exile', 'command'] as const) {
        const a = seat.piles[zone];
        expect(a.x).toBeGreaterThanOrEqual(quad.x - 60);
        expect(a.x).toBeLessThanOrEqual(quad.x + quad.w + 60);
      }
    });
  });
});

describe('table dressing: placards, mats and the nameplate (E3b)', () => {
  const center: Point = { x: WORLD.w / 2, y: WORLD.h / 2 };
  const seats = seatLayouts(fourSeats());

  it('puts each placard in its quadrant\u2019s corner at the table center', () => {
    expect(seats).toHaveLength(4);
    for (const { placard: p, quadrant: q, corner } of seats) {
      expect({ w: p.w, h: p.h }).toEqual(PLACARD);
      expect(p.x).toBeGreaterThanOrEqual(q.x);
      expect(p.x + p.w).toBeLessThanOrEqual(q.x + q.w);
      expect(p.y).toBeGreaterThanOrEqual(q.y);
      expect(p.y + p.h).toBeLessThanOrEqual(q.y + q.h);
      // the edges facing the two seams
      expect(corner.left ? center.x - (p.x + p.w) : p.x - center.x).toBe(PLACARD_GAP / 2);
      expect(corner.bottom ? p.y - center.y : center.y - (p.y + p.h)).toBe(PLACARD_GAP / 2);
    }
  });

  it('keeps the four placards apart', () => {
    for (const [i, a] of seats.entries()) {
      for (const b of seats.slice(i + 1)) {
        const { placard: p } = a, { placard: o } = b;
        expect(p.x < o.x + o.w && o.x < p.x + p.w && p.y < o.y + o.h && o.y < p.y + p.h).toBe(false);
      }
    }
  });

  it('keeps each placard between the seam and the first spell row', () => {
    for (const seat of seats) {
      const p = seat.placard;
      const farEdge = seat.corner.bottom ? p.y + p.h : p.y;
      const rowEdge = rowY(seat, false) - seat.out * (CARD_H / 2);
      expect(Math.abs(farEdge - center.y)).toBeLessThan(Math.abs(rowEdge - center.y));
      const board = boardRect(seat);
      expect(p.y + p.h <= board.y || p.y >= board.y + board.h).toBe(true);
    }
  });

  it('makes a grid of two by two about the table\u2019s center, inside the gap', () => {
    expect([PLACARD, PLACARD_GAP]).toEqual([{ w: 400, h: 236 }, 8]);
    const rects = seats.map(s => s.placard);
    const left = Math.min(...rects.map(r => r.x)), right = Math.max(...rects.map(r => r.x + r.w));
    const top = Math.min(...rects.map(r => r.y)), bottom = Math.max(...rects.map(r => r.y + r.h));
    expect([right - left, bottom - top]).toEqual([2 * PLACARD.w + PLACARD_GAP, 2 * PLACARD.h + PLACARD_GAP]);
    expect([(left + right) / 2, (top + bottom) / 2]).toEqual([MIDDLE.x, MIDDLE.y]);
    const gap = gapRect();
    expect(left).toBeGreaterThanOrEqual(gap.x);
    expect(right).toBeLessThanOrEqual(gap.x + gap.w);
    expect(top).toBeGreaterThanOrEqual(gap.y);
    expect(bottom).toBeLessThanOrEqual(gap.y + gap.h);
  });

  it('insets each mat from its quadrant, so neighbors\u2019 mats are apart', () => {
    expect(MAT_INSET).toBe(8);
    for (const { mat, quadrant: q } of seats) {
      expect(mat).toEqual({ x: q.x + 8, y: q.y + 8, w: q.w - 16, h: q.h - 16 });
    }
    const [you, next, across, last] = seats.map(s => s.mat);
    expect(you!.y - (next!.y + next!.h)).toBe(16);
    expect(last!.y - (across!.y + across!.h)).toBe(16);
    expect(last!.x - (you!.x + you!.w)).toBe(16);
    expect(across!.x - (next!.x + next!.w)).toBe(16);
  });

  it('has a 200-wide nameplate that an opponent\u2019s fan still clears', () => {
    expect(NAMEPLATE.w).toBe(200);
    for (const seat of seats.slice(1)) {
      const { nameplate: n, handFan } = seat;
      expect(n.w).toBe(200);
      const half = opponentHandHalfWidth(seat.player.handSize);
      expect(half).toBeGreaterThan(0);
      const gap = seat.corner.left ? handFan.x - half - (n.x + n.w) : n.x - (handFan.x + half);
      expect(gap).toBeCloseTo(HAND_GAP);
    }
  });
});

describe('piles are tidy', () => {
  it('stacks each pile away-and-outward — a fixed step, no scatter or rotation', () => {
    // A graveyard of several cards: each card steps a fixed amount toward the far
    // edge (away from the camera, -y) and outward toward its corner (-x for a
    // left seat), and none is rotated (design: tidy stacks that read as height).
    const gy = Array.from({ length: 5 }, (_, i) => mkCard(`G${i}`, ['CREATURE']));
    const you = mkPlayer('p1', 'You', { human: true, graveyard: gy });   // bottom-left seat
    const pile = layoutWorld(mkState([you], 'p1'), {}).filter(p => p.placement.zone === 'graveyard');
    expect(pile.length).toBe(5);
    const anchorX = pile[0]!.placement.x;
    const anchorY = pile[0]!.placement.y;
    pile.forEach((p, i) => {
      expect(p.placement.rotation).toBe(0);
      expect(p.placement.x).toBeCloseTo(anchorX - i * 1.6, 5);   // outward (left seat), exact step
      expect(p.placement.y).toBeCloseTo(anchorY - i * 2.2, 5);   // away from the camera, exact step
    });
  });
});

describe('attachments nest under their host', () => {
  // A bear wearing a sword and an aura, plus a bare bear to compare grid slots.
  const enchanted = (opts: { hostTapped?: boolean } = {}) => {
    const host = mkPerm('p1', mkCreature('Host'), opts.hostTapped ?? false);
    const aura = { ...mkPerm('p1', mkCard('Pacifism', ['ENCHANTMENT'])), attachedTo: host.id };
    const gear = { ...mkPerm('p1', mkCard('Bonesplitter', ['ARTIFACT'])), attachedTo: host.id };
    const bare = mkPerm('p1', mkCreature('Bare'));
    host.attachments = [aura.id, gear.id];
    const you = mkPlayer('p1', 'You', { human: true, battlefield: [aura, host, gear, bare] });
    return { state: mkState([you], 'p1'), host, aura, gear, bare };
  };

  it('tucks each attachment onto its host instead of giving it a grid slot', () => {
    const { state, host, aura, gear, bare } = enchanted();
    const placed = byKey(layoutWorld(state, {}));
    const h = placed.get(host.id)!.placement;
    const a = placed.get(aura.id)!.placement;
    const g = placed.get(gear.id)!.placement;
    // Both attachments sit on the host's cell, peeking past its top edge (smaller
    // y is toward the far edge = up the screen for every seat), stepped so each
    // one's name bar shows. Neither took a column of its own.
    for (const at of [a, g]) {
      expect(Math.abs(at.x - h.x)).toBeLessThan(40);
      expect(at.y).toBeLessThan(h.y);
      expect(h.y - at.y).toBeLessThan(80);
    }
    expect(a.y).not.toBeCloseTo(g.y, 0);                    // stepped, not co-located
    // The bare creature is the host's only grid neighbour: the board is two cells.
    expect(placed.get(bare.id)!.placement.y).toBeCloseTo(h.y, 5);
    const cellXs = new Set([h.x, placed.get(bare.id)!.placement.x]);
    expect(cellXs.size).toBe(2);
  });

  it('renders the host over its attachments (layout order is z order)', () => {
    const { state, host, aura, gear } = enchanted();
    const order = layoutWorld(state, {}).map(p => p.key);
    expect(order.indexOf(aura.id)).toBeLessThan(order.indexOf(host.id));
    expect(order.indexOf(gear.id)).toBeLessThan(order.indexOf(host.id));
  });

  it('turns the whole cluster with a tapped host, keeping each tap state', () => {
    const { state, host, aura } = enchanted({ hostTapped: true });
    const placed = byKey(layoutWorld(state, {}));
    const h = placed.get(host.id)!.placement;
    const a = placed.get(aura.id)!.placement;
    expect(h.rotation).not.toBe(0);
    expect(a.rotation).toBeCloseTo(h.rotation, 5);   // the kit leans with its host
    expect(a.tapped).toBe(false);                    // …but reports its own tap state
  });

  it('marches a creature into the battle lane with its kit on', () => {
    const { state, host, aura, gear } = enchanted();
    state.players.push(mkPlayer('p2', 'Ana', { battlefield: [] }));   // someone to swing at
    const grid = byKey(layoutWorld(state, {}));
    state.combat = [{ attackerIds: [host.id], defenderId: 'p2', blockerIds: [], blocked: false }];
    const placed = byKey(layoutWorld(state, {}));
    const h = placed.get(host.id)!.placement;
    expect(h.x).not.toBeCloseTo(grid.get(host.id)!.placement.x, 0);   // it left the grid
    for (const id of [aura.id, gear.id]) {
      const at = placed.get(id)!.placement;
      expect(Math.hypot(at.x - h.x, at.y - h.y)).toBeLessThan(80);    // came along
    }
  });

  it('follows its host across the table — an aura on an opponent’s creature', () => {
    const host = mkPerm('p2', mkCreature('Theirs'));
    const aura = { ...mkPerm('p1', mkCard('Pacifism', ['ENCHANTMENT'])), attachedTo: host.id };
    const you = mkPlayer('p1', 'You', { human: true, battlefield: [aura] });
    const them = mkPlayer('p2', 'Ana', { battlefield: [host] });
    const placed = byKey(layoutWorld(mkState([you, them], 'p1'), {}));
    const h = placed.get(host.id)!.placement;
    const a = placed.get(aura.id)!.placement;
    expect(Math.hypot(a.x - h.x, a.y - h.y)).toBeLessThan(80);
    expect(inRect(placed.get(aura.id)!, seatQuadrantRect(1), 90)).toBe(true);
    // It dims and brightens with the board it is lying on (§7.3), not with mine.
    expect(a.ownerId).toBe('p2');
  });

  it('keeps an unresolvable or cyclic attachment in the grid, never vanished', () => {
    const stray = { ...mkPerm('p1', mkCard('Curse', ['ENCHANTMENT'])), attachedTo: 'p1' };   // attached to a *player*
    const a = mkPerm('p1', mkCard('A', ['ENCHANTMENT']));
    const b = mkPerm('p1', mkCard('B', ['ENCHANTMENT']));
    const cyc = [{ ...a, attachedTo: b.id }, { ...b, attachedTo: a.id }];                    // corrupt: A↔B
    const you = mkPlayer('p1', 'You', { human: true, battlefield: [stray, ...cyc] });
    const placed = byKey(layoutWorld(mkState([you], 'p1'), {}));
    for (const p of [stray, a, b]) expect(placed.has(p.id)).toBe(true);
    // …each in its own cell, and nothing placed twice.
    const xs = new Set([stray, a, b].map(p => placed.get(p.id)!.placement.x));
    expect(xs.size).toBe(3);
  });
});

describe('combat: the three battle lanes (§7.2/§9)', () => {
  const SEAM_X = WORLD.w / 2;
  const SEAM_Y = WORLD.h / 2;

  // p2 (display 3, bottom-right) attacks p1 (bottom-left): the vertical-seam lane.
  // Turn order runs clockwise (§7.2) and players[] is its reverse, so the seat
  // sharing your vertical seam is players[1] — the LAST to play before you.
  const combatState = (blocked: boolean): { state: ReturnType<typeof fourSeats>; atkId: string; blkId: string } => {
    const state = fourSeats();
    const atk = state.players[1]!.battlefield.find(p => p.types.includes('CREATURE'))!;
    const blk = state.players[0]!.battlefield.find(p => p.types.includes('CREATURE'))!;
    state.combat = [{
      attackerIds: [atk.id], defenderId: 'p1',
      blockerIds: blocked ? [blk.id] : [], blocked,
    }];
    return { state, atkId: atk.id, blkId: blk.id };
  };

  it('a side-neighbour attacker marches to the vertical seam and crosses it, unrotated', () => {
    const { state, atkId } = combatState(false);
    const grid = byKey(layoutWorld({ ...state, combat: undefined }, {}));
    const placed = byKey(layoutWorld(state, {}));
    const attacker = placed.get(atkId)!;
    // p2 sits bottom-right: its column is x > SEAM_X. The attacker crosses the line…
    expect(attacker.placement.x).toBeLessThan(SEAM_X);
    // …centred on its own (bottom) stretch of the border, clear of the corner zone…
    expect(attacker.placement.y).toBeGreaterThan(SEAM_Y + 150);
    expect(attacker.placement.y).toBeLessThan(WORLD.h - 100);
    // …edge lanes carry no rotation, and it genuinely left its grid slot.
    expect(attacker.placement.rotation).toBe(0);
    expect(attacker.placement.x).not.toBeCloseTo(grid.get(atkId)!.placement.x, 0);
    expect(attacker.placement.zone).toBe('battlefield');
    expect(attacker.placement.ownerId).toBe('p2');
  });

  it('a blocked attacker backs onto its own side of the border', () => {
    const b = combatState(true);
    const o = combatState(false);
    const blocked = byKey(layoutWorld(b.state, {})).get(b.atkId)!;
    const open = byKey(layoutWorld(o.state, {})).get(o.atkId)!;
    expect(blocked.placement.x).toBeGreaterThan(SEAM_X);             // its own (right) side
    expect(blocked.placement.x).toBeGreaterThan(open.placement.x);   // behind its unblocked spot
  });

  it('a blocker stands directly across the border, in line with its attacker', () => {
    const { state, atkId, blkId } = combatState(true);
    const placed = byKey(layoutWorld(state, {}));
    const grid = byKey(layoutWorld({ ...state, combat: undefined }, {}));
    const atk = placed.get(atkId)!.placement;
    const blk = placed.get(blkId)!.placement;
    expect(blk.zone).toBe('battlefield');
    expect(blk.ownerId).toBe('p1');
    expect(blk.x).not.toBeCloseTo(grid.get(blkId)!.placement.x, 0);  // left its grid slot
    expect(blk.x).toBeLessThan(SEAM_X);                              // the defender's side
    expect(blk.y).toBeCloseTo(atk.y, 5);                             // in line across the seam
    expect(blk.rotation).toBe(atk.rotation);                         // matching rotation
    const dist = Math.hypot(blk.x - atk.x, blk.y - atk.y);
    expect(dist).toBeGreaterThan(100);                               // a face-off, not a pile-up
    expect(dist).toBeLessThan(180);
  });

  it('the seat across the table fights along the horizontal seam, centred on its stretch', () => {
    const state = fourSeats();
    const both = state.players[0]!.battlefield.filter(p => p.types.includes('CREATURE'));
    const atk = both[0]!;
    state.combat = [{ attackerIds: [atk.id], defenderId: 'p4', blockerIds: [], blocked: false }];
    const attacker = byKey(layoutWorld(state, {})).get(atk.id)!;
    // p1 (bottom-left) → p4 (display 1, top-left): crosses the horizontal seam, on
    // its own column, clear of the centre corner (that belongs to the diagonal lane).
    expect(attacker.placement.y).toBeLessThan(SEAM_Y);
    expect(attacker.placement.y).toBeGreaterThan(SEAM_Y - 60);
    expect(attacker.placement.x).toBeLessThan(SEAM_X - 150);
    expect(attacker.placement.rotation).toBe(0);
    // The line-up is centred: two attackers straddle the single attacker's spot.
    state.combat = [{ attackerIds: both.map(p => p.id), defenderId: 'p4', blockerIds: [], blocked: false }];
    const pair = byKey(layoutWorld(state, {}));
    const xs = both.map(p => pair.get(p.id)!.placement.x);
    expect((xs[0]! + xs[1]!) / 2).toBeCloseTo(attacker.placement.x, 5);
  });

  it('the diagonal seat is fought at the centre corner, tilted 45° toward it', () => {
    const state = fourSeats();
    const atk = state.players[0]!.battlefield.find(p => p.types.includes('CREATURE'))!;
    state.combat = [{ attackerIds: [atk.id], defenderId: 'p3', blockerIds: [], blocked: false }];
    const attacker = byKey(layoutWorld(state, {})).get(atk.id)!;
    // p1 (bottom-left) → p3 (top-right): at the table's centre, leaning up-right.
    expect(Math.abs(attacker.placement.x - SEAM_X)).toBeLessThan(60);
    expect(Math.abs(attacker.placement.y - SEAM_Y)).toBeLessThan(60);
    expect(attacker.placement.rotation).toBeCloseTo(Math.PI / 4, 5);
  });

  it('an attacker sent at a planeswalker takes the lane toward its controller', () => {
    const state = fourSeats();
    const atk = state.players[0]!.battlefield.find(p => p.types.includes('CREATURE'))!;
    const walker = mkPerm('p4', mkCard('Walker', ['PLANESWALKER']));
    state.players[3]!.battlefield.push(walker);
    const attackerOf = (defenderId: Id): PlacedActor => byKey(layoutWorld({
      ...state, combat: [{ attackerIds: [atk.id], defenderId, blockerIds: [], blocked: false }],
    }, {})).get(atk.id)!;
    const attacker = attackerOf(walker.id);
    expect(attacker.placement.y).toBeLessThan(SEAM_Y);   // over the horizontal seam, onto p4's side
    expect(attacker.placement).toEqual(attackerOf('p4').placement);
  });

  it('combatants are placed exactly once — no double placement with the grid', () => {
    const { state } = combatState(true);
    const placed = layoutWorld(state, {});
    expect(new Map(placed.map(p => [p.key, p])).size).toBe(placed.length);
  });

  it.each([['p4', 'h'], ['p2', 'v'], ['p3', 'corner']])(
    'twenty identical attackers each keep a place of their own on the way to %s', defenderId => {
      const state = fourSeats();
      const army = Array.from({ length: 20 }, () => ({
        ...mkPerm('p1', mkCard('Saproling', ['CREATURE'], { power: '1', toughness: '1', token: true })), tapped: true,
      }));
      state.players[0]!.battlefield = army;
      state.combat = [{ attackerIds: army.map(p => p.id), defenderId, blockerIds: [], blocked: false }];
      const placed = byKey(layoutWorld(state, {}));
      const at = army.map(p => placed.get(p.id)!.placement);
      for (let i = 1; i < at.length; i++) {
        expect(Math.hypot(at[i]!.x - at[i - 1]!.x, at[i]!.y - at[i - 1]!.y)).toBeGreaterThan(20);
      }
      // …and the line-up stays on its own stretch of the border, not past the rail.
      for (const p of at) {
        expect(p.x).toBeGreaterThan(RAIL);
        expect(p.x).toBeLessThan(SEAM_X + 220);
        expect(p.y).toBeGreaterThan(SEAM_Y - 220);
        expect(p.y).toBeLessThan(WORLD.h - RAIL);
      }
    });

  it('a stale combat id degrades to the ordinary grid, never a vanished card', () => {
    const { state, atkId } = combatState(false);
    state.combat = [{ attackerIds: ['no-such-id'], defenderId: 'p1', blockerIds: [], blocked: false }];
    const placed = byKey(layoutWorld(state, {}));
    expect(placed.has(atkId)).toBe(true);   // back in its grid slot
    const grid = byKey(layoutWorld({ ...state, combat: undefined }, {}));
    expect(placed.get(atkId)!.placement).toEqual(grid.get(atkId)!.placement);
  });
});
