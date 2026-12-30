// What lies on the felt besides the cards, as data: mat outlines, pile footprints,
// nameplates and their counter chips, hand counts, and the life placards. A world
// renderer draws it. Text widths come from the caller, so nothing here needs Pixi.

import type { GameState, Id, NightScene, Player } from '@night/core';
import { commanderDamageRows, commanderNames } from '@night/core/state/selectors';
import { seatColorNumber } from '@night/core/state/seat-colors';
import type { PromptStoreState } from '@night/core/stores/prompt';
import {
  NAMEPLATE, OPP_HAND_MAX, opponentHandHalfWidth, PILE_FOOTPRINT, PILE_LABEL, type PileZone, type SeatLayout,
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

const PLACARD_PAD = 8;            // placard edge → life, and → the last chip
const PLACARD_LIFE_GAP = 8;       // life → the first chip
const PLACARD_CHIP_GAP = 4;
const PLACARD_CHIP_H = 24;
// How heavy the edge of a plate gets while its player can be picked, is, or is hit.
const PLATE_ALERT = { target: 2.5, picked: 4, danger: 2 };
const PLACARD_ALERT = { target: 4, picked: 5, danger: 3.5 };

// Player-counter chips (#26): the common counters get a glyph; anything else
// shows its own name. Poison is on the placard.
const COUNTER_ICON: Record<string, string> = {
  energy: '⚡ energy', experience: '✦ xp',
};
interface SeatChip { key: string; label: string }
interface PlacardChip {
  key: string;
  label: string;
  short?: string;    // the label without its name, for a crowded placard
  urgency: number;   // the lowest is dropped first
  fill: number; edge?: number; ink: number;
}

// A furniture shape in world coords, drawn each frame as a projected quad so it
// keystones with the felt (T4): the pile footprints, nameplate plates, chip boxes.
export interface FurnitureShape {
  rect: Rect;
  fill?: { color: number; alpha: number };
  stroke?: { width: number; color: number; alpha: number };
  turned?: HalfTurn;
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
  // Whose commander each card is, from the command zones seen this game, and how
  // many each player has: what colors and names the commander-damage chips.
  private readonly ownerOf = new Map<Id, Id>();
  private readonly counts = new Map<Id, number>();
  private game?: Id;

  get owners(): ReadonlyMap<Id, Id> { return this.ownerOf; }
  names(playerId: Id): readonly string[] | undefined { return this.namesOf.get(playerId); }
  count(playerId: Id): number { return this.counts.get(playerId) ?? 0; }

  /** Fold in whatever the command zones show this state. Union, not replace: a
   *  partner pair shows up one at a time once either half is out. */
  remember(state: GameState): void {
    if (this.game !== state.gameId) {
      this.namesOf.clear();
      this.ownerOf.clear();
      this.counts.clear();
      this.game = state.gameId;
    }
    for (const p of state.players) {
      const seen = this.namesOf.get(p.id) ?? [];
      for (const name of commanderNames(p)) if (!seen.includes(name)) seen.push(name);
      if (seen.length > 0) this.namesOf.set(p.id, seen);
      for (const c of p.commandZone) {
        if (c.kind !== 'commander' || this.ownerOf.has(c.id)) continue;
        this.ownerOf.set(c.id, p.id);
        this.counts.set(p.id, this.count(p.id) + 1);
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
    addNameplate(out, seat, input, measure);
    addPlacard(out, seat, input, measure);
    addHandCount(out, seat, state.me.playerId);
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

function addNameplate(out: BuiltFurniture, seat: SeatLayout, input: FurnitureInput, measure: MeasureText): void {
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
  // Player counters (§6: energy, experience, …) — visible where the player is,
  // not buried in a panel (#26). Poison kills, so it is on the placard.
  addSeatChips(out, seat, (p.counters ?? []).filter(c => !isPoison(c)).map(c => ({
    key: `counter:${c.name}`, label: `${COUNTER_ICON[c.name.toLowerCase()] ?? c.name} ${c.count}`,
  })), measure);
}

/** The seat's life and what kills it — incoming damage, commander damage per
 *  commander in its owner's color (§6), poison — on a plate at the table
 *  center, so the four totals read together (E3b §6.3). Life sits at the seam
 *  end and the chips run outward from it; any that cannot fit are counted in a
 *  last `+N`. */
function addPlacard(out: BuiltFurniture, seat: SeatLayout, input: FurnitureInput, measure: MeasureText): void {
  const { state } = input;
  const p = seat.player;
  const box = seat.placard;
  const turn = toSeat(seat, middleOf(box));
  const incoming = incomingUnblockedDamage(state, p.id);
  const fill = { color: BRASS_FILL_LO, alpha: 1 };
  const seatStroke = { width: 2, color: seatColorNumber(state, p.id), alpha: 1 };
  const alert = alertStroke(input.prompt, p.id, incoming > 0, PLACARD_ALERT);
  out.placardShapes.push({ rect: box, fill, stroke: alert ?? seatStroke });
  if (alert !== undefined) {
    // The seat's own stroke moves inside the alert, past a dark gap: a red seat in
    // danger, or a blue one targeted, has to read by weight, not by hue.
    const inset = alert.width / 2 + 1 + seatStroke.width / 2;
    const rect = { x: box.x + inset, y: box.y + inset, w: box.w - 2 * inset, h: box.h - 2 * inset };
    out.placardShapes.push({ rect, stroke: seatStroke });
  }

  const cy = box.y + box.h / 2;
  const seamAtRight = seat.corner.left;
  // A distance from the seam end, as a table x.
  const at = (d: number): number => (seamAtRight ? box.x + box.w - d : box.x + d);
  const life = `${p.life}`;
  const lifeStyle: LabelStyle = {
    fontFamily: 'Georgia, serif', fontSize: 30, fontWeight: '700',
    fill: incoming > 0 ? DMG_INK : isOut(p) ? 0x8a8375 : BRASS_HI,
  };
  out.placardLabels.push({
    key: `${p.id}:life`, text: life, style: lifeStyle,
    ax: seamAtRight ? 1 : 0, ay: 0.5, anchor: { x: at(PLACARD_PAD), y: cy }, ...turn,
  });

  // Every chip tried gets a label; the ones not chosen stay hidden, so a chip that
  // comes back once there is room is already rastered.
  const put = (chip: PlacardChip) => {
    const style: LabelStyle = {
      fontFamily: 'ui-monospace, monospace', fontSize: 16, fill: chip.ink, fontWeight: '700',
    };
    const item: KeyedLabelSpec = {
      key: `${p.id}:placard:${chip.key}`, text: chip.label, style,
      ax: 0.5, ay: 0.5, anchor: { x: at(PLACARD_PAD), y: cy }, ...turn, hidden: true,
    };
    out.placardLabels.push(item);
    return { ...chip, item, w: Math.round(measure(chip.label, style)) + 10 };
  };
  const all = placardChips(p, input, incoming).map(put);
  const start = PLACARD_PAD + measure(life, lifeStyle) + PLACARD_LIFE_GAP;
  const fits = (chips: { w: number }[]): boolean => chips.length === 0 ||
    start + chips.reduce((sum, c) => sum + c.w, 0) + PLACARD_CHIP_GAP * (chips.length - 1) <= box.w - PLACARD_PAD;
  const more = (n: number) =>
    put({ key: `+${n}`, label: `+${n}`, urgency: 0, fill: BRASS_FILL, edge: BRASS, ink: INK });
  let chips = all;
  // Damage that can kill is hidden last: the names go first (the fill still says
  // whose commander it is), and only then whole chips, the least pressing first.
  if (!fits(chips)) {
    chips = all.map(c => (c.short === undefined ? c : put({ ...c, key: `${c.key}:short`, label: c.short })));
  }
  const kept = chips;
  const byUrgency = [...kept].sort((a, b) => a.urgency - b.urgency);
  for (let n = 1; n <= kept.length && !fits(chips); n++) {
    const dropped = byUrgency.slice(0, n);
    chips = [...kept.filter(c => !dropped.includes(c)), more(n)];
  }

  let d = start;
  for (const c of chips) {
    const x = seamAtRight ? at(d + c.w) : at(d);
    out.placardShapes.push({
      rect: { x, y: cy - PLACARD_CHIP_H / 2, w: c.w, h: PLACARD_CHIP_H },
      fill: { color: c.fill, alpha: 1 },
      ...(c.edge !== undefined && { stroke: { width: 1, color: c.edge, alpha: 1 } }),
      ...turn,
    });
    c.item.hidden = false;
    c.item.anchor = { x: x + c.w / 2, y: cy };
    d += c.w + PLACARD_CHIP_GAP;
  }
  out.placards.push({ playerId: p.id, rect: box, life: p.life, chips: chips.map(c => c.label) });
}

function placardChips(p: Player, { state, commanders }: FurnitureInput, incoming: number): PlacardChip[] {
  const danger = { fill: DMG_FILL, edge: DMG_EDGE, ink: DMG_INK };
  const chips: PlacardChip[] = [];
  if (incoming > 0) chips.push({ key: 'incoming', label: `⚔ ${incoming}`, urgency: Infinity, ...danger });
  for (const row of commanderDamageRows(state, p, commanders.owners)) {
    const { ownerId } = row;
    const key = `cmdr:${row.commanderId}`;
    const amount = { key, label: `${row.amount}`, urgency: row.amount };
    if (ownerId === undefined) { chips.push({ ...amount, ...danger }); continue; }
    const fill = seatColorNumber(state, ownerId);
    const named = commanders.count(ownerId) > 1;
    chips.push({
      ...amount,
      ...(named && { label: `${row.commander.slice(0, 3)} ${row.amount}`, short: amount.label }),
      fill, ink: isPale(fill) ? PALE_CHIP_INK : INK,
    });
  }
  for (const c of p.counters ?? []) {
    if (isPoison(c)) chips.push({ key: 'poison', label: `☠ ${c.count}`, urgency: Number.MAX_VALUE, ...danger });
  }
  return chips;
}

/** Player counters (#26), in a strip on the *rail side* of the plate (below a
 *  near seat, above a far seat), centred under it: a strip running off the right
 *  of the plate went straight under an opponent's inboard hand fan, which hid it
 *  (reviewed 2026-07-23). Chip boxes keystone; their text billboards. */
function addSeatChips(out: BuiltFurniture, seat: SeatLayout, seatChips: SeatChip[], measure: MeasureText): void {
  if (seatChips.length === 0) return;
  const h = 18;
  const gap = 5;
  const centerX = seat.nameplate.x + NAMEPLATE.w / 2;
  const cy = seat.bandY + seat.out * (NAMEPLATE.h / 2 + h / 2 + 2);
  const turn = toSeat(seat, { x: centerX, y: cy });
  const style: LabelStyle = { fontFamily: 'ui-monospace, monospace', fontSize: 13, fill: INK, fontWeight: '700' };
  // The strip is centred, so a chip's x waits on every chip's measured width.
  const chips = seatChips.map(c => ({ ...c, w: Math.round(measure(c.label, style)) + 12 }));
  const totalW = chips.reduce((s, c) => s + c.w, 0) + gap * (chips.length - 1);
  let x = centerX - totalW / 2;
  for (const chip of chips) {
    out.shapes.push({
      rect: { x, y: cy - h / 2, w: chip.w, h },
      fill: { color: BRASS_FILL, alpha: 1 },
      stroke: { width: 1, color: BRASS, alpha: 1 },
      ...turn,
    });
    out.labels.push({
      key: `${seat.player.id}:chip:${chip.key}`, text: chip.label, style,
      ax: 0, ay: 0.5, anchor: { x: x + 6, y: cy }, ...turn,
    });
    x += chip.w + gap;
  }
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
