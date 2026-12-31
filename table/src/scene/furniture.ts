// What lies on the felt besides the cards, as data: mat outlines, pile footprints,
// nameplates, hand counts, and the life placards. A world renderer draws it. Text widths
// come from the caller, so nothing here needs Pixi.

import type { GameState, Id, NightScene, Player } from '@night/core';
import { commanderDamageRows, commanderNames } from '@night/core/state/selectors';
import { seatColorNumber } from '@night/core/state/seat-colors';
import type { PromptStoreState } from '@night/core/stores/prompt';
import {
  CARD_H, CARD_W, NAMEPLATE, OPP_HAND_MAX, opponentHandHalfWidth, PILE_FOOTPRINT, PILE_LABEL, PLACARD, type PileZone, type SeatLayout,
} from '../layout/world';
import { seatFacing } from '../layout/facing';
import type { Point, Rect } from '../layout/types';
import type { HalfTurn, KeyedLabelSpec, LabelStyle } from './FurnitureLabels';
import { HL_TARGET } from './interaction';

// The mockup's named tokens (design §7.2), like the felt's in render/world/felt.ts.
const BRASS = 0xc99a46;        // --brass
const BRASS_HI = 0xf2c86c;     // --brass-hi: life totals, your own plate's edge
const BRASS_DIM = 0x7e6330;    // --brass-dim: an opponent's plate edge
const BRASS_FILL = 0x2a2317;   // plate face (top of the mockup's plate gradient)
const BRASS_FILL_LO = 0x1a1610;// ...and its bottom
const OWN_FILL = 0x3a2e17;     // your own plate sits a stop brighter
const OWN_FILL_LO = 0x221b10;
const INK = 0xeae5d8;          // --ink
const INK_2 = 0xa6b0a9;        // --ink-2
const INK_3 = 0x6c7871;        // --ink-3
// Danger chips: incoming damage, poison, and a commander whose owner is unknown.
const DANGER = 0xd2452f;       // --danger
const DMG_INK = 0xffd9d2;
const DMG_FILL = 0x7a2318;
const DMG_EDGE = DANGER;
const HIT_FILL = 0x3b1a12;     // a nameplate taking unblocked damage
const HIT_FILL_LO = 0x23100b;
const PALE_CHIP_INK = 0x1a1a1a;   // on a yellow or white seat's commander-damage chip
const PLATE_CMDR_INK = 0xa98f5e;  // the mockup's `.cm` — brass gone quiet, under the name
const PLATE_PAD = 13;             // plate edge → its first mark
const PLATE_MARK_GUTTER = 17;     // …and the slot the active-player bead sits in, lit or not

const GHOST_STROKE = { width: 4, color: BRASS_HI, alpha: 0.9 };   // where a card I move will lie

const PLACARD_PAD = 12;           // placard edge → its parts
const PLACARD_PART_GAP = 10;      // life → the counters → commander damage
const PLACARD_LIFE = { w: 136, size: 100 };        // two digits fill it; a longer total is drawn smaller
const PLACARD_COUNTERS_AT = PLACARD_PAD + PLACARD_LIFE.w + PLACARD_PART_GAP;   // from the end at life
const PLACARD_CMDR = { w: 64, gap: 8, size: 40 };  // a chip of commander damage
const PLACARD_CHIP_PAD = 5;       // a chip's end → its text
const PLACARD_CHIP_GAP = 6;       // between chips, and between their rows
/** How the counters are written, the first way that fits them all: with their names, without,
 *  and small. */
const PLACARD_CHIP_STYLES = [
  { size: 28, h: 36, named: true }, { size: 28, h: 36, named: false }, { size: 20, h: 28, named: false },
];
const PLACARD_SEAT_STROKE = 3;
const PLACARD_RING_GAP = 2;       // a warning's stroke → what it is around
const LETHAL = { commander: 21, poison: 10, stroke: 4 };
// How heavy the edge of a plate gets while its player can be picked, is, or is hit.
const PLATE_ALERT = { target: 2.5, picked: 4, danger: 2 };
const PLACARD_ALERT = { target: 6, picked: 8, danger: 5 };

// Player counters (#26): the common ones have a mark; any other goes by its name.
const COUNTER_MARK: Record<string, string> = { poison: '☠', energy: '⚡', rad: '☢', experience: 'XP' };

interface ChipPaint { fill: number; edge?: number; ink: number; lethal?: boolean }
interface PlacardChip extends ChipPaint {
  key: string;
  label: string;
  short?: string;    // the label with less of its name, for a crowded placard
  urgency: number;   // the lowest is dropped first
}

// A furniture shape in world coords, drawn each frame as a projected quad so it
// keystones with the felt (T4): the pile footprints, nameplate plates, chip boxes.
export interface FurnitureShape {
  rect: Rect;
  fill?: { color: number; alpha: number };
  stroke?: { width: number; color: number; alpha: number };
  turned?: HalfTurn;
  /** Turned this far clockwise about its middle, radians. */
  lean?: number;
}

export interface FurnitureModel {
  shapes: FurnitureShape[];
  labels: KeyedLabelSpec[];
  /** The placards' own, which are drawn above the cards. */
  placardShapes: FurnitureShape[];
  placardLabels: KeyedLabelSpec[];
}

/** The width of a line of text, in world px. */
export type MeasureText = (text: string, style: LabelStyle) => number;

export interface FurnitureInput {
  state: GameState;
  seats: readonly SeatLayout[];
  /** Has already been shown `state`. */
  commanders: CommanderMemo;
  /** Rings the players it can target. */
  prompt: PromptStoreState | undefined;
  /** Where the cards I am moving will lie: their centers and turns. */
  ghosts?: readonly { at: Point; lean: number }[];
}

/** Where the parts of a placard lie on the table. */
export interface PlacardParts {
  life: Rect;
  /** One for each opponent in turn order, from the top as the player reads them. */
  commander: Rect[];
  counters: Rect;
}

/** The model, plus what each placard shows (for the test harness). */
export type BuiltFurniture = FurnitureModel & { placards: NightScene['placards'] };

/** Who each seat's commander is, accumulated over the game (§7.2 ".cm"). The wire
 *  shows a commander in the command zone or flagged on the battlefield (§6
 *  `commander`) but nowhere else, so a memo is what carries the plate's identity line
 *  through the turns the commander spends in a graveyard. Kept for one game, so a
 *  rematch does not inherit the last one's seats. */
export class CommanderMemo {
  private readonly namesOf = new Map<Id, string[]>();
  // Whose commander each card is, from the command zones seen this game: which
  // chip its damage is counted on.
  private readonly ownerOf = new Map<Id, Id>();
  private game?: Id;

  get owners(): ReadonlyMap<Id, Id> { return this.ownerOf; }
  names(playerId: Id): readonly string[] | undefined { return this.namesOf.get(playerId); }

  /** Fold in whatever the command zones show this state. Union, not replace: a
   *  partner pair shows up one at a time once either half is out. */
  remember(state: GameState): void {
    if (this.game !== state.gameId) {
      this.namesOf.clear();
      this.ownerOf.clear();
      this.game = state.gameId;
    }
    for (const p of state.players) {
      const seen = this.namesOf.get(p.id) ?? [];
      for (const name of commanderNames(p)) if (!seen.includes(name)) seen.push(name);
      if (seen.length > 0) this.namesOf.set(p.id, seen);
      for (const c of p.commandZone) {
        if (c.kind === 'commander' && !this.ownerOf.has(c.id)) this.ownerOf.set(c.id, p.id);
      }
    }
  }
}

export function buildFurniture(input: FurnitureInput, measure: MeasureText): BuiltFurniture {
  const { state, seats } = input;
  const out: BuiltFurniture = { shapes: [], labels: [], placardShapes: [], placardLabels: [], placards: [] };
  for (const seat of seats) {
    const mine = seat.player.id === state.me.playerId;
    out.shapes.push({
      rect: seat.mat,
      stroke: { width: mine ? 4 : 3, color: seatColorNumber(state, seat.player.id), alpha: mine ? 1 : 0.75 },
    });
    addPiles(out, seat);
    addNameplate(out, seat, input);
    addPlacard(out, seat, input, measure);
    addHandCount(out, seat, state.me.playerId);
  }
  for (const { at, lean } of input.ghosts ?? []) {
    out.shapes.push({
      rect: { x: at.x - CARD_W / 2, y: at.y - CARD_H / 2, w: CARD_W, h: CARD_H }, stroke: GHOST_STROKE, lean,
    });
  }
  return out;
}

/** Each seat's pile column (§7.2 ".zones"): a footprint quad (keystoned) under the
 *  real card stack plus a count label, so a 1-card graveyard reads apart from an
 *  18-card one. Empty zones are a faint outline (not a solid block that mimics a
 *  card); exile stays cold so "gone" never reads as "dead" (§8). */
function addPiles(out: BuiltFurniture, seat: SeatLayout): void {
  const { w, h } = PILE_FOOTPRINT;
  const p = seat.player;
  const counts: Record<PileZone, number> = {
    library: p.librarySize, graveyard: p.graveyard.length,
    exile: p.exile.length, command: p.commandZone.length,
  };
  for (const zone of ['library', 'graveyard', 'exile', 'command'] as PileZone[]) {
    const a = seat.piles[zone];
    const count = counts[zone];
    const cold = zone === 'exile';
    const rect: Rect = { x: a.x - w / 2, y: a.y - h / 2, w, h };
    // An occupied pile's footprint is the *edge of the stack under the top card*
    // (the mockup's `.pile-layer`): a shade lighter than the felt, with a hairline
    // of light on it. It used to be a black rectangle, which is what a hole in a
    // table looks like — not a stack of cards. Empty stays an outline.
    if (count === 0) {
      out.shapes.push({ rect, stroke: { width: 1.5, color: cold ? 0x486070 : 0xffffff, alpha: 0.11 } });
    } else {
      out.shapes.push({
        rect,
        fill: { color: cold ? 0x1c2228 : 0x232a26, alpha: 0.95 },
        stroke: { width: 1, color: 0xffffff, alpha: 0.09 },
      });
    }

    // The command zone is always 1–2 (the commander), so a count there is noise —
    // the zone tag alone. Every other pile carries its size.
    out.labels.push({
      key: `${p.id}:pile:${zone}`,
      text: zone === 'command' ? PILE_LABEL[zone] : `${PILE_LABEL[zone]} ${count}`,
      style: {
        fontFamily: 'ui-monospace, monospace', fontSize: 15, letterSpacing: 1,
        fill: count === 0 ? INK_3 : INK_2, fontWeight: '600',
      },
      ax: 0.5, ay: 0, anchor: { x: a.x, y: a.y + h / 2 + 6 }, ...toSeat(seat),
    });
  }
}

/** The public count of an opponent's held hand, beside their back-fan (§7.2
 *  ".held-n"). My own hand is the screen-space fan, so it carries no count here.
 *
 *  Once the fan is elided (#11) the glyph is no longer a footnote to something
 *  countable — it *is* the hand size, since the drawn backs stop at OPP_HAND_MAX
 *  and dissolve. So it steps up to the plate's own ink and weight there. */
function addHandCount(out: BuiltFurniture, seat: SeatLayout, meId: Id): void {
  const p = seat.player;
  if (p.id === meId || p.handSize === 0) return;
  const elided = p.handSize > OPP_HAND_MAX;
  const side = seat.corner.left ? 1 : -1;   // the glyph sits inboard of the fan
  out.labels.push({
    key: `${p.id}:hand`,
    text: `${p.handSize}`,
    style: {
      fontFamily: 'ui-monospace, monospace',
      fontSize: elided ? 21 : 16,
      fill: elided ? INK : 0x8b95a0,
      fontWeight: '700',
    },
    ax: side === 1 ? 0 : 1, ay: 0.5,
    anchor: { x: seat.handFan.x + side * (opponentHandHalfWidth(p.handSize) + 10), y: seat.handFan.y },
    ...toSeat(seat),
  });
}

function addNameplate(out: BuiltFurniture, seat: SeatLayout, input: FurnitureInput): void {
  const { state } = input;
  const n = NAMEPLATE;
  const p = seat.player;
  const box = seat.nameplate;
  // §9 attack: the defending player carries the state directly — the plate turns
  // to danger while unblocked damage is coming (the chalk arrow on the felt can
  // be occluded by cards). The amount is on the placard.
  const hit = incomingUnblockedDamage(state, p.id) > 0;
  // The plate is engraved brass, so it is lit from above: a lighter band over a
  // darker one, with the seam of light at the top edge (the mockup's
  // `linear-gradient(180deg, …)` — a keystoned quad can't carry a real gradient,
  // and two bands read the same at plate size). **Your own** plate sits a stop
  // brighter with the bright-brass edge, which is how the mockup says "this seat
  // is you" without a label (#3).
  const mine = p.id === state.me.playerId;
  const face = hit ? HIT_FILL : mine ? OWN_FILL : BRASS_FILL;
  const faceLo = hit ? HIT_FILL_LO : mine ? OWN_FILL_LO : BRASS_FILL_LO;
  const plate = { x: box.x, y: box.y, w: n.w, h: n.h };
  const turn = toSeat(seat, middleOf(plate));
  out.shapes.push({ rect: plate, fill: { color: faceLo, alpha: 1 } });
  out.shapes.push({
    rect: { ...plate, h: n.h * 0.52 },
    fill: { color: face, alpha: 1 },
    ...turn,
  });
  out.shapes.push({
    rect: plate,
    stroke: alertStroke(input.prompt, p.id, hit, PLATE_ALERT) ?? { width: 1.5, color: mine ? BRASS : BRASS_DIM, alpha: 1 },
  });
  const dead = isOut(p);
  // The plate reads left to right exactly as the mockup's does (§7.2 ".plate"):
  // a turn mark, then who they are over what they are playing. The turn mark's
  // gutter is reserved whether or not it is lit, so the plate does not reflow
  // every time the turn passes.
  const cy = box.y + n.h / 2;
  if (state.turn.activePlayerId === p.id) {
    // Whose turn it is, on the seat itself — the ribbon says it in words, but the
    // felt is where you are looking. A lit brass bead with the lamp's own glow.
    out.labels.push({
      key: `${p.id}:turn`,
      text: '●',
      style: {
        fontFamily: 'Georgia, serif', fontSize: 20, fill: dead ? 0x8a8375 : BRASS_HI,
        dropShadow: { color: BRASS, alpha: 0.9, blur: 8, distance: 0, angle: 0 },
      },
      ax: 0.5, ay: 0.5, anchor: { x: box.x + PLATE_PAD + 6, y: cy }, ...turn,
    });
  }
  // The name/commander column owns the rest of the plate.
  const whoX = box.x + PLATE_PAD + PLATE_MARK_GUTTER;
  const whoRoom = box.x + n.w - PLATE_PAD - whoX;
  const commander = input.commanders.names(p.id)?.join(' & ');
  out.labels.push({
    key: `${p.id}:name`,
    text: p.name,
    style: { fontFamily: 'Georgia, serif', fontSize: 19, fill: dead ? 0x8a8375 : INK, fontWeight: '600' },
    ax: 0, ay: commander === undefined ? 0.5 : 1,
    anchor: { x: whoX, y: commander === undefined ? cy : cy + 2 }, ...turn,
    maxWidth: whoRoom,
  });
  if (commander !== undefined) {
    out.labels.push({
      key: `${p.id}:commander`,
      text: commander,
      style: {
        fontFamily: 'Georgia, serif', fontSize: 14, fontStyle: 'italic',
        fill: dead ? 0x6f6a5f : PLATE_CMDR_INK,
      },
      ax: 0, ay: 0, anchor: { x: whoX, y: cy + 5 }, ...turn,
      maxWidth: whoRoom,
    });
  }
}

/** A box on a placard: `d` from the end nearest the table's center, and `v` from the top
 *  as its player reads it. */
function onPlacard({ placard: box, corner }: SeatLayout, d: number, v: number, w: number, h: number): Rect {
  return {
    x: corner.left ? box.x + box.w - d - w : box.x + d,
    y: corner.bottom ? box.y + v : box.y + box.h - v - h,
    w, h,
  };
}

/** From the table's center outward: life, the counters, and a column of commander damage. */
export function placardParts(seat: SeatLayout): PlacardParts {
  const h = PLACARD.h - 2 * PLACARD_PAD;
  const { w: cmdrW, gap } = PLACARD_CMDR;
  const cmdrAt = PLACARD.w - PLACARD_PAD - cmdrW;
  const cmdrH = (h - 2 * gap) / 3;
  return {
    life: onPlacard(seat, PLACARD_PAD, PLACARD_PAD, PLACARD_LIFE.w, h),
    counters: onPlacard(seat, PLACARD_COUNTERS_AT, PLACARD_PAD, cmdrAt - PLACARD_PART_GAP - PLACARD_COUNTERS_AT, h),
    commander: [0, 1, 2].map(i => onPlacard(seat, cmdrAt, PLACARD_PAD + i * (cmdrH + gap), cmdrW, cmdrH)),
  };
}

/** The seat's life, the damage each opponent's commanders have dealt it (§6), and whatever
 *  else counts on a player — incoming damage, poison, energy, … — on a plate at the table's
 *  center, so the four totals read together. Its text is turned to its player. */
function addPlacard(out: BuiltFurniture, seat: SeatLayout, input: FurnitureInput, measure: MeasureText): void {
  const { state } = input;
  const p = seat.player;
  const box = seat.placard;
  const parts = placardParts(seat);
  const turn = toSeat(seat);
  const incoming = incomingUnblockedDamage(state, p.id);
  const fill = { color: BRASS_FILL_LO, alpha: 1 };
  const seatStroke = { width: PLACARD_SEAT_STROKE, color: seatColorNumber(state, p.id), alpha: 1 };
  const alert = alertStroke(input.prompt, p.id, incoming > 0, PLACARD_ALERT);
  out.placardShapes.push({ rect: box, fill, stroke: alert ?? seatStroke });
  if (alert !== undefined) {
    // The seat's own stroke moves inside the alert, past a dark gap: a red seat in
    // danger, or a blue one targeted, has to read by weight, not by hue.
    out.placardShapes.push({
      rect: inset(box, (alert.width + seatStroke.width) / 2 + PLACARD_RING_GAP), stroke: seatStroke,
    });
  }

  /** A text in the middle of `rect`, smaller than its style has it if it is too long. */
  const write = (
    key: string, text: string, rect: Rect, style: LabelStyle & { fontSize: number }, room = rect.w,
  ): void => {
    const size = Math.min(style.fontSize, Math.floor(style.fontSize * room / measure(text, style)));
    out.placardLabels.push({
      key: `${p.id}:${key}`, text, style: { ...style, fontSize: size },
      ax: 0.5, ay: 0.5, anchor: middleOf(rect), ...turn,
    });
  };

  write('life', `${p.life}`, parts.life, {
    fontFamily: 'Georgia, serif', fontSize: PLACARD_LIFE.size, fontWeight: '700',
    fill: incoming > 0 ? DMG_INK : isOut(p) ? 0x8a8375 : BRASS_HI,
  });

  const chips = fitChips(counterChips(p, input, incoming), parts.counters, measure);
  for (const { chip, label, at: { d, v }, w, h, size } of chips) {
    const rect = onPlacard(seat, PLACARD_COUNTERS_AT + d, PLACARD_PAD + v, w, h);
    out.placardShapes.push(...chipShapes(rect, chip));
    write(`placard:${chip.key}`, label, rect, chipStyle(size, chip.ink), w - 2 * PLACARD_CHIP_PAD);
  }

  const dealt = commanderDamageRows(state, p, input.commanders.owners);
  const commander = opponentsInTurn(input.seats, seat).slice(0, parts.commander.length).map((opponent, i) => {
    const rect = parts.commander[i]!;
    const color = seatColorNumber(state, opponent);
    // Each commander kills on its own count, so a pair's are not added up.
    const amounts = dealt.filter(d => d.ownerId === opponent).map(d => d.amount);
    const text = amounts.length === 0 ? '0' : amounts.join('/');
    const none = amounts.every(n => n === 0);
    out.placardShapes.push(...(none
      ? [{ rect, fill: { color, alpha: 0.2 }, stroke: { width: 1.5, color, alpha: 0.6 } }]
      : chipShapes(rect, { fill: color, ink: INK, lethal: amounts.some(n => n >= LETHAL.commander) })));
    const ink = none ? INK_2 : isPale(color) ? PALE_CHIP_INK : INK;
    write(`placard:cmdr:${opponent}`, text, rect, chipStyle(PLACARD_CMDR.size, ink), rect.w - 2 * PLACARD_CHIP_PAD);
    return text;
  });
  out.placards.push({ playerId: p.id, rect: box, life: p.life, chips: chips.map(c => c.label), commander });
}

const chipStyle = (fontSize: number, fill: number) =>
  ({ fontFamily: 'ui-monospace, monospace', fontSize, fill, fontWeight: '700' }) as const;

/** The others at the table, from the one who plays after `seat`. `seats` is in turn order. */
function opponentsInTurn(seats: readonly SeatLayout[], seat: SeatLayout): Id[] {
  const i = seats.indexOf(seat);
  return [...seats.slice(i + 1), ...seats.slice(0, i)].map(s => s.player.id);
}

/** A chip's box. A count that kills has a ring around it, past a dark gap, so that it reads
 *  on a red chip too. */
function chipShapes(rect: Rect, { fill: color, edge, lethal }: ChipPaint): FurnitureShape[] {
  const fill = { color, alpha: 1 };
  if (lethal === true) {
    const { stroke: width } = LETHAL;
    return [
      { rect, stroke: { width, color: DANGER, alpha: 1 } },
      { rect: inset(rect, width / 2 + PLACARD_RING_GAP), fill },
    ];
  }
  return [{ rect, fill, ...(edge !== undefined && { stroke: { width: 1.5, color: edge, alpha: 1 } }) }];
}

interface FittedChip {
  chip: PlacardChip; label: string; size: number;
  /** From the end of the room that is nearest to life, and from its top. */
  at: { d: number; v: number };
  w: number; h: number;
}

/** The chips in rows, about the middle of `room`. When they are too many, names go first,
 *  then size, and only then whole chips: the least pressing, and among equals the last. A
 *  `+N` at the end counts those. */
function fitChips(all: readonly PlacardChip[], room: Rect, measure: MeasureText): FittedChip[] {
  const lay = (
    chips: readonly PlacardChip[], { size, h, named }: typeof PLACARD_CHIP_STYLES[number],
  ): FittedChip[] | undefined => {
    let d = 0, v = 0;
    const laid: FittedChip[] = [];
    for (const chip of chips) {
      const label = named ? chip.label : chip.short ?? chip.label;
      const wanted = Math.ceil(measure(label, chipStyle(size, chip.ink))) + 2 * PLACARD_CHIP_PAD;
      if (named && wanted > room.w) return undefined;
      const w = Math.min(wanted, room.w);
      if (d > 0 && d + w > room.w) { d = 0; v += h + PLACARD_CHIP_GAP; }
      laid.push({ chip, label, size, at: { d, v }, w, h });
      d += w + PLACARD_CHIP_GAP;
    }
    const spare = room.h - (v + h);
    return spare < 0 ? undefined : laid.map(c => ({ ...c, at: { d: c.at.d, v: c.at.v + spare / 2 } }));
  };
  for (const style of PLACARD_CHIP_STYLES) {
    const laid = lay(all, style);
    if (laid !== undefined) return laid;
  }
  const smallest = PLACARD_CHIP_STYLES.at(-1)!;
  const byUrgency = [...all].reverse().sort((a, b) => a.urgency - b.urgency);
  for (let n = 1; n < all.length; n++) {
    const dropped = new Set(byUrgency.slice(0, n));
    const more = { key: 'more', label: `+${n}`, urgency: 0, fill: BRASS_FILL, edge: BRASS, ink: INK };
    const laid = lay([...all.filter(c => !dropped.has(c)), more], smallest);
    if (laid !== undefined) return laid;
  }
  return [];
}

/** What counts on a player besides commander damage by an opponent, from life outward. */
function counterChips(p: Player, { state, commanders }: FurnitureInput, incoming: number): PlacardChip[] {
  const danger = { fill: DMG_FILL, edge: DMG_EDGE, ink: DMG_INK };
  const chips: PlacardChip[] = [];
  if (incoming > 0) chips.push({ key: 'incoming', label: `⚔ ${incoming}`, urgency: Infinity, ...danger });
  // A commander of nobody known, or the player's own in other hands, has no chip in the column.
  for (const { commanderId, ownerId, amount } of commanderDamageRows(state, p, commanders.owners)) {
    if (ownerId !== undefined && ownerId !== p.id) continue;
    chips.push({
      key: `cmdr:${commanderId}`, label: `${amount}`, urgency: amount, ...danger, lethal: amount >= LETHAL.commander,
    });
  }
  const counters = p.counters ?? [];
  for (const { name, count } of [...counters.filter(isPoison), ...counters.filter(c => !isPoison(c))]) {
    const mark = COUNTER_MARK[name.toLowerCase()];
    const chip = {
      key: name.toLowerCase(), label: `${mark ?? name} ${count}`,
      ...(mark === undefined && { short: `${name.slice(0, 3)} ${count}` }),
    };
    chips.push(isPoison({ name })
      ? { ...chip, urgency: Number.MAX_VALUE, ...danger, lethal: count >= LETHAL.poison }
      : { ...chip, urgency: 0, fill: BRASS_FILL, edge: BRASS, ink: INK });
  }
  return chips;
}

/** The stroke that takes over the edge of a player's nameplate and placard: the
 *  target ring while they are a chooseTargets candidate (§5.2 T8 — both are
 *  clickable and drag-release targets, so they must look like one; heavier once
 *  picked), else danger while they are being hit. */
function alertStroke(
  prompt: PromptStoreState | undefined, playerId: Id, hit: boolean, widths: typeof PLATE_ALERT,
): FurnitureShape['stroke'] {
  const target = plateTarget(prompt, playerId);
  if (target !== undefined) return { width: target.selected ? widths.picked : widths.target, color: HL_TARGET, alpha: 1 };
  return hit ? { width: widths.danger, color: DANGER, alpha: 1 } : undefined;
}

/** Whether a player's plates ring as a chooseTargets candidate (§5.2),
 *  and whether the multi-pick scratch already holds them. */
function plateTarget(prompt: PromptStoreState | undefined, playerId: Id): { selected: boolean } | undefined {
  if (prompt?.pending?.kind !== 'chooseTargets') return undefined;
  if (!prompt.pending.candidates.includes(playerId)) return undefined;
  return { selected: prompt.selected.includes(playerId) };
}

const inset = ({ x, y, w, h }: Rect, by: number): Rect => ({ x: x + by, y: y + by, w: w - 2 * by, h: h - 2 * by });

const middleOf = ({ x, y, w, h }: Rect): Point => ({ x: x + w / 2, y: y + h / 2 });

/** The turn of what is read from a seat's own side (see `HalfTurn`): none for a near one. */
function toSeat(seat: SeatLayout, about?: Point): { turned?: HalfTurn } {
  if (seatFacing(seat) === 0) return {};
  return { turned: about === undefined ? {} : { about } };
}

/** Dead, or gone from the game: their plates go gray. */
export function isOut(p: Player): boolean {
  return p.flags?.dead === true || p.flags?.left === true;
}

function isPoison(c: { name: string }): boolean {
  return c.name.toLowerCase() === 'poison';
}

/** Whether a fill is light enough to need dark ink. */
function isPale(color: number): boolean {
  return 0.299 * (color >> 16) + 0.587 * ((color >> 8) & 0xff) + 0.114 * (color & 0xff) > 160;
}

/** Total power of the unblocked attackers currently aimed at `playerId` (§9
 *  attack: the defender's plate carries the threat directly). Non-numeric power
 *  ("*") counts as 0 — an understatement beats a NaN. */
function incomingUnblockedDamage(state: GameState, playerId: Id): number {
  // The groups stay in state.combat until combat ends, but by these steps the damage
  // has been dealt. The first-strike step keeps the count: the regular strike is still
  // to come, and the wire does not say which attackers have hit.
  const step = state.turn.step;
  if (step === 'COMBAT_DAMAGE' || step === 'END_COMBAT') return 0;
  let total = 0;
  for (const g of state.combat ?? []) {
    if (g.defenderId !== playerId || g.blocked) continue;
    for (const aid of g.attackerIds) {
      for (const pl of state.players) {
        const perm = pl.battlefield.find(b => b.id === aid);
        if (perm !== undefined) { total += Number(perm.power) || 0; break; }
      }
    }
  }
  return total;
}
