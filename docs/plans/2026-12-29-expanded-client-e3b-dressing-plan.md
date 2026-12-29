# Expanded Client E3b — Table Dressing Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the table say whose things are whose and what state they are in: seat-colored placemat outlines, life placards at the center holding life and what kills you, commander damage in the attacker's color, hover that opens the card and its details without Alt, and a hide control for the stack pile.

**Architecture:** Client only; no bridge or protocol change. Outlines and placards are world furniture (`FurnitureShape` quads plus `FurnitureLabels` text in `TableScene`), positioned by new rects on `SeatLayout`. Pure selectors in `@night/core` supply commander-damage owners and the details lines. The hover delay runs on the scene's frame clock. The stack is hidden by laying it out off screen, never by removing its actors.

**Tech Stack:** TypeScript, PixiJS 8, React chrome, zustand vanilla stores, vitest, Playwright (scenario harness).

**Spec:** `docs/plans/2026-12-28-expanded-client-design.md` §6.3 "E3b — table dressing". Branch `expanded-e3b-dressing`, cut from `expanded-e3a-arrangement`.

## Global Constraints

- No bridge, protocol or `docs/protocol/v1.md` change. If a task seems to need one, stop and report.
- Seat colors are `SEAT_COLORS` in `packages/core/src/state/seat-colors.ts` (`#e5484d`, `#f5d90a`, `#3e8ef7`, `#f2f2f2`), indexed by `state.players` order so every viewer agrees. Do not retune them, the danger reds or the brass.
- Furniture is drawn only through `shapeSpecs` and `furnitureLabels`; nothing new is baked into the felt texture and no new DOM overlay is pinned to the table.
- The stack's actors always exist while `state.stack` is non-empty. Hiding changes where they are laid out, not whether they exist.
- Prompts always win: a hidden stack shows itself while the pending prompt has a candidate on the stack; the hover delay never opens a preview during a drag or while a mouse button is down.
- The wheel scrolls and Alt+wheel zooms, exactly as today. Alt still opens the preview at once.
- Tests are deterministic: injected clocks or the scene's `dt`, no sleeps, no `Math.random`, nothing that depends on AI play or shuffle order.
- E3a behavior must not regress: card spots, move drags, Tidy, hand reorder, combat lanes.
- Desktop only. American English. Comments wrapped at the file's width.
- `table/vite.config` keeps `resolve.dedupe`. After a build, `grep -c carousel table/dist/assets/index-*.js` ≥ 1.

## Review Focus

1. **A commander that is not in a command zone when the client first sees the game** (reload mid-game with the commander on the battlefield or in a graveyard). Expected: its damage chip still gets an owner color when the owner can be worked out from the battlefield, and the dark-red fallback otherwise, never a wrong seat's color. Test in Task 1.
2. **A three-digit life total and four chips on one placard.** Expected: nothing spills over the center seam into another seat's placard; chips that do not fit shrink to a `+N` chip. Test in Task 3.
3. **The pointer rests on a card that then moves or leaves** (it resolves, is destroyed, or slides to a new spot). Expected: the delay restarts or the preview closes; a preview never opens for a card that is no longer under the pointer. Test in Task 4.
4. **The stack is hidden and a prompt asks for a target on the stack** (a counterspell). Expected: the pile shows itself and spreads as today, and hides again when the prompt is answered. Test in Task 5.
5. **A details panel open while the card changes** (it taps, gets a counter). Expected: the panel shows the new state, since it reads the live object and not the snapshot taken at hover time. Test in Task 4.

---

### Task 1: Core selectors and the setting

**Files:**
- Modify: `packages/core/src/state/seat-colors.ts`, `packages/core/src/state/selectors.ts`, `packages/core/src/stores/settings.ts`, `packages/core/src/index.ts` (exports, if the package lists them)
- Create: `packages/core/src/state/card-details.ts`
- Test: `packages/core/test/seat-colors.test.ts`, `selectors.test.ts`, `settings.test.ts`, new `card-details.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // seat-colors.ts
  export function seatColorNumber(state: GameState, playerId: Id): number;   // 0xe5484d …, same indexing as seatColor

  // selectors.ts — replaces today's CommanderDamageRow
  export interface CommanderDamageRow { commanderId: Id; commander: string; amount: number; ownerId?: Id }
  export function commanderOwner(state: GameState, commanderId: Id): Id | undefined;
  export function commanderDamageRows(
    state: GameState, victim: Player, knownOwners?: ReadonlyMap<Id, Id>,
  ): CommanderDamageRow[];

  // card-details.ts
  export interface DetailLine { kind: 'types' | 'stats' | 'counter' | 'status' | 'link'; text: string }
  export function cardDetails(state: GameState, objectId: Id): DetailLine[];

  // settings.ts
  SettingsState.stackHidden: boolean;   // default false
  ```
- `commanderOwner` looks only at this state: the player whose `commandZone` holds an object with that id; else the player whose `battlefield` holds a permanent with that id and `commander === true`, using the permanent's owner field if the protocol `Card`/`Permanent` shape carries one and its controller otherwise. Read `packages/core/src/protocol/protocol.ts:73-113` to see which exists.
- `commanderDamageRows` resolves `ownerId` from `knownOwners` first (the scene's memo, Task 3), then `commanderOwner`. Sorting stays by amount, highest first.
- `cardDetails` returns, in this order and only when present: one `types` line (supertypes and types, then subtypes after a plain hyphen: `Legendary Creature - Elf Druid`); one `stats` line (`3/3`, plus `, 2 damage` when damage > 0; or `Loyalty 4`; or `Defense 3`); one `counter` line per counter (`+1/+1 ×2`); one `status` line joining the true flags from `Tapped, Summoning sick, Token, Copy, Face-down, Transformed, Flipped, Commander`; one `link` line `Attached to <name>` when `attachedTo` resolves; one `link` line `Carries <name>, <name>` when `attachments` resolve. An id that resolves to nothing returns `[]`. Cards that are not permanents get only the lines their fields support.

- [ ] **Step 1: Write the failing tests**

  `seat-colors.test.ts`: `seatColorNumber` returns `0xe5484d` for `players[0]`, `0xf2f2f2` for an unseated id.

  `selectors.test.ts`:
  - a commander in player B's command zone: `commanderOwner` is B; the row for a victim has `ownerId` B and `commanderId` set.
  - commander on the battlefield with `commander: true` and no command-zone entry: owner resolved from the battlefield.
  - commander nowhere visible, `knownOwners` has it: `ownerId` from the map.
  - commander nowhere visible, no map: `ownerId` undefined, `commander` is `'unknown commander'`.
  - `knownOwners` wins over a battlefield controller (a stolen commander keeps its owner).

  `card-details.test.ts`: a tapped, summoning-sick 3/3 creature with two +1/+1 counters, 2 damage and one Aura gives exactly `types`, `stats` (`3/3, 2 damage`), `counter` (`+1/+1 ×2`), `status` (`Tapped, Summoning sick`), `link` (`Carries Rancor`); the Aura gives `Attached to Grizzly Bears`; a hand card gives only `types` and `stats`; an unknown id gives `[]`.

  `settings.test.ts`: `stackHidden` defaults to false; a persisted `true` loads as true; a persisted non-boolean loads as false.

- [ ] **Step 2: Run to see them fail** — `npm test -w packages/core` (check the workspace name in the root `package.json`). Expected: the new cases fail on missing exports.
- [ ] **Step 3: Implement** the four pieces above. Update every caller of `CommanderDamageRow` (`TableScene.ts:2777`) so the workspace still type-checks; the chip look changes in Task 3, not here.
- [ ] **Step 4: Run** — `npm test`. Expected: core and table both pass.
- [ ] **Step 5: Commit** — `core: commander damage owners, card details, stack-hidden setting`

### Task 2: Layout: placard and mat rects

**Files:**
- Modify: `table/src/layout/world.ts`
- Test: `table/test/world.test.ts`

**Interfaces:**
- Produces on `SeatLayout`:
  ```ts
  mat: Rect;       // the quadrant inset by MAT_INSET on every side
  placard: Rect;   // PLACARD.w × PLACARD.h, in the quadrant's center corner
  ```
  and exports `export const PLACARD = { w: 172, h: 38 } as const;`, `export const MAT_INSET = 8;`.
- `placard` sits in the corner of the quadrant that touches the table center, `PLACARD_GAP = 4` in from both seams. That corner is kept clear already: `SEAM_MARGIN` (46) is the gap between the seam and the first spell row, and `CORNER_CLEAR` (180) keeps combat lanes off the border near the center. The placard must fit inside both; assert it.
- `NAMEPLATE.w` goes from 250 to 200. The opponent hand fan and anything else hung on the plate's width follow from the existing formulas.

- [ ] **Step 1: Write the failing tests** in `world.test.ts`:
  - for each of the four display seats, `placard` lies inside `quadrant`, its nearest corner is `PLACARD_GAP` from the table center on both axes, and the four placards do not overlap.
  - `placard` does not intersect the seat's board rectangle (`boardRect(seat)`) at its first spell row: the placard's far edge from the seam is closer to the seam than `boardTopY - CARD_H / 2` (use the exported row anchor; export a constant if the test needs one).
  - `PLACARD.w + PLACARD_GAP <= 180` and `PLACARD.h + PLACARD_GAP <= 46` (the two clear zones).
  - `mat` is the quadrant inset by 8; two neighbors' mats are 16 apart.
  - the nameplate is 200 wide and an opponent's hand fan still clears it by `HAND_GAP`.
- [ ] **Step 2: Run to see them fail** — `npm test -w table -- world`.
- [ ] **Step 3: Implement** in `seatGeometry`. Fix any existing layout test whose numbers moved only because the plate got narrower; do not loosen an assertion to do it.
- [ ] **Step 4: Run** — `npm test -w table`.
- [ ] **Step 5: Commit** — `table: placard and mat geometry; narrower nameplate`

### Task 3: Mat outlines, placards, colored commander damage

**Files:**
- Modify: `table/src/scene/TableScene.ts` (`drawFurniture`, `drawNameplate`, `drawSeatChips`, `rememberCommanders`, `seatPoint`, the two plate hit tests near lines 2134 and 2313, `plateTarget` users), `table/src/tuning.ts` if constants live there
- Test: `table/test/furniture-state.test.ts`, `furniture-labels.test.ts`, new `table/test/placard.test.ts`; update `pings.test.ts`, `interaction.test.ts` where they assume the plate center

**Interfaces:**
- Consumes: `SeatLayout.mat`, `SeatLayout.placard`, `PLACARD` (Task 2); `seatColorNumber`, `commanderDamageRows(state, victim, knownOwners)` (Task 1).
- Produces: `scene().placards: { playerId: Id; rect: Rect; life: number; chips: string[] }[]` on the harness scene accessor (`NightScene` in `@night/core`), so e2e specs can read what a placard shows.

**What to build:**
- **Mat outline:** the first shape pushed for each seat is `{ rect: seat.mat, stroke: { width: mine ? 4 : 3, color: seatColorNumber(state, p.id), alpha: mine ? 1 : 0.75 } }`. No fill.
- **Placard:** a dark plate (`BRASS_FILL_LO` face) with a seat-colored stroke (width 2). Left to right from the seam-side edge: the life number (Georgia 30, bold, `BRASS_HI`; `DMG_INK` while incoming unblocked damage > 0), then chips. In a right-hand slot the order mirrors so life is always nearest the table center. The target ring (`HL_TARGET`, width 2.5, or 4 when selected) and the danger stroke replace the seat-colored stroke exactly as they do on the nameplate today; the nameplate keeps showing both too.
- **Placard chips**, in this order: incoming (`⚔ N` in the danger tone), commander damage, poison (`☠ N`, danger tone). A commander-damage chip is filled with `seatColorNumber(state, row.ownerId)` and its text is dark ink (`0x1a1a1a`) on yellow and white, light ink on red and blue; with no `ownerId` it keeps `DMG_FILL` / `DMG_EDGE` / `DMG_INK`. Its label is the amount alone when that owner has one commander in the scene's memo, and `<first 3 letters> <amount>` when it has two.
- **Overflow:** measure as `drawSeatChips` does. If the life number plus chips would pass the placard's inner width, drop chips from the end and add one `+N` note chip counting the dropped ones. A three-digit life total must still fit with at least one chip.
- **Nameplate:** loses the life number (the name column starts where life started), the commander-damage chips, the incoming chip and the poison chip. Other counters (energy, experience…) stay as note chips on its rail side. The turn bead, name, commander line, target ring and danger state stay.
- **Owner memo:** `rememberCommanders` also fills `commanderOwners: Map<Id, Id>` from every player's command zone (card id → that player), reset with the existing game-id check, and passes it to `commanderDamageRows`. It also keeps the count of commanders per owner for the label rule.
- **`seatPoint`** returns the placard's center. Life and damage pips, combat and target arrows aimed at a player, and the ping fallback all follow.
- **Player targeting:** both hit tests accept a point inside the nameplate or inside the placard.

- [ ] **Step 1: Write the failing tests** (`placard.test.ts`, using `scene-harness.ts`):
  - four seats: `scene().placards` has four entries with each player's life; each seat's first furniture shape is a stroke on `seat.mat` in that seat's color.
  - a victim with 7 commander damage from seat 0's commander: one chip, fill `0xe5484d`, label `7`.
  - an owner with two remembered commanders: labels `<3 letters> <n>`.
  - unknown owner: the dark-red fallback.
  - life 140 plus incoming, three commander chips and poison: every shape of that placard lies inside `seat.placard`, and the last chip reads `+N`.
  - a right-hand seat: the life label's anchor is on the seam side.
  - the nameplate no longer has a `:life` label; an energy counter still makes a chip there.
  - a `chooseTargets` prompt with a player candidate: a click inside the placard picks that player, and so does a click inside the nameplate.
  - a `life` event's pip appears at the placard center.
- [ ] **Step 2: Run to see them fail** — `npm test -w table -- placard`.
- [ ] **Step 3: Implement.** If `drawNameplate` grows past what reads well, split a `drawPlacard(seat, state)` method beside it; do not move furniture drawing out of `TableScene` in this task.
- [ ] **Step 4: Run** — `npm test`, then `npm run build -w table` and the `carousel` grep.
- [ ] **Step 5: Screenshots** — `npm run shoot` (see `table/package.json`; the demo keyframe is `table/src/fixtures/keyframe.ts`). Give the fixture some commander damage and poison if it has none. Save `e2e/artifacts/e3b-placards-*.png` for each camera view and the whole table, read them, and report what you see about the red and yellow clashes.
- [ ] **Step 6: Commit** — `table: seat-colored mats, center placards, commander damage by owner`

### Task 4: Hover delay and the details panel

**Files:**
- Modify: `table/src/scene/TableScene.ts` (`handleActorOver`, `verifyHover`, `setAltHeld`, the press and drag entry points), `table/src/tuning.ts` (or the constant block at `TableScene.ts:144`), `table/src/chrome/hover.ts`, `table/src/chrome/HoverPreview.tsx`, `table/src/chrome/TableCanvas.tsx`, `table/src/styles.css`
- Test: `table/test/hover.test.ts`, `hover-lift.test.ts`, new `table/test/hover-dwell.test.ts`, new `table/test/hover-details.test.tsx` (or the existing DOM test pattern in `table/test`)

**Interfaces:**
- Consumes: `cardDetails(state, objectId)` (Task 1).
- Produces: `HOVER_DWELL_MS = 350`; `hoverStore` state gains `objectId?: Id`; `hoverCard(card, anchor, owner, objectId?)`.

**What to build:**
- **Dwell:** the scene keeps `dwellMs` for `pointerOverKey`. `verifyHover(dt)` adds `dt` while the pointer stays inside that actor's bounds, no button is down, no drag is active and the actor is a preview-panel card (face-up, not your own hand, as `handleActorOver` already decides). At `HOVER_DWELL_MS` it calls `showPreview`. The count restarts when `pointerOverKey` changes or clears, on any pointer down, on a wheel event, and when a drag starts.
- **Staying open:** line 2283 (`!this.altHeld` hides) becomes: a preview stays while Alt is held or while it was opened by the dwell and the pointer is on the card or the panel; the existing grace bridges the gap between them. Releasing Alt closes a preview that Alt opened, but not one the dwell already earned.
- **Alt** still opens at once and still owns wheel zoom. The bare wheel still scrolls the hand and carousel.
- **Details:** `HoverPreview` renders a `.hover-details` block beside the image when `objectId` is set and `cardDetails` returns lines. It subscribes to the game store and recomputes from the live state, so it never shows the hover-time snapshot. Counters and status lines are visually distinct from the types line; styling is the builder's call, matching the existing `.hover-oracle` look. The whole preview stays `pointer-events: none`.
- DOM-sourced previews (modal card grids, `CardView`) pass no `objectId` and look as they do today.

- [ ] **Step 1: Write the failing tests**

  `hover-dwell.test.ts` (scene harness, driving `dt` by hand):
  - pointer over a battlefield card, 340 ms of frames: no `onObjectHover`; 20 ms more: called once with that card.
  - pointer moves to another card at 300 ms: the first never opens; the second opens 350 ms after arriving.
  - a pointer down at 300 ms restarts the count; so does a wheel event.
  - during a move drag, crossing a card for 1 s opens nothing.
  - the card leaves the battlefield at 200 ms: nothing opens; an open preview closes.
  - the card slides away from under a still pointer: the count restarts for whatever is now under it.
  - Alt down opens at once with no dwell; Alt up closes it; Alt up after 350 ms on the card leaves it open.
  - your own hand card still lifts in place and opens no panel.
  - a face-down opponent hand card never opens one.

  `hover-details`:
  - a tapped creature with a counter: the panel lists the lines from `cardDetails`.
  - the game store updates the same object to untapped: `Tapped` disappears without a new hover.
  - a DOM-sourced hover with no `objectId` renders no details block.
- [ ] **Step 2: Run to see them fail** — `npm test -w table -- hover`.
- [ ] **Step 3: Implement.** Update the comments at `TableScene.ts:2159-2163` and `:504-509` so they describe the delay instead of the Alt gate.
- [ ] **Step 4: Run** — `npm test`, build, `carousel` grep.
- [ ] **Step 5: Commit** — `table: hover opens the preview after a short rest, with live details`

### Task 5: Hide the stack pile

**Files:**
- Modify: `table/src/layout/screen.ts` (`layoutScreen`, `layoutStack`, `stackGutterWidth` callers), `table/src/scene/TableScene.ts` (`setStackHidden`, the spread check near line 2461, the top-item arrows near 1157), `table/src/scene/Director.ts` (gutter), `table/src/chrome/TableCanvas.tsx`, `table/src/chrome/SettingsPanel.tsx`, `table/src/chrome/GameOverlay.tsx`, `table/src/styles.css`
- Create: `table/src/chrome/StackTab.tsx`
- Test: `table/test/screen.test.ts`, `director.test.ts`, new `table/test/stack-hidden.test.ts`, new `table/test/stack-tab.test.tsx`

**Interfaces:**
- Consumes: `settings.stackHidden`, `appActions.setSetting` (Task 1).
- Produces: `TableScene.setStackHidden(hidden: boolean): void`; `scene().stackShown: boolean` on the harness accessor; DOM `data-table="stack-tab"` with `aria-pressed` and the item count in its text.

**What to build:**
- **Effective state:** `stackShown = !stackHidden || promptWantsStack`, where `promptWantsStack` is true while the pending prompt has at least one candidate that is a stack item (the same test that drives `spreadStack`).
- **Layout when not shown:** every stack actor is laid out at the tab's point just past the right edge (off screen), same scale as the front card, so spells still fly to and from where the pile lives. The camera gutter is 0. The top item's source and target arrows are not drawn. Showing and hiding tween like any other screen-space move.
- **Tab:** `StackTab` renders only while `state.stack.length > 0`. It sits at the right edge, level with the pile's top (clear of the log gutter, using the same right inset the scene gets). Shown: `Stack · N  Hide`. Hidden: `Stack · N  Show`, and it pulses once when N grows. Click toggles `settings.stackHidden`. While the prompt forces the pile open the tab reads `Stack · N` and is disabled.
- **Settings:** one line in `TOGGLES`: `{ key: 'stackHidden', label: 'Hide the Stack' }`.
- `TableCanvas` pushes the setting into the scene on mount and on change, as it does for sound.

- [ ] **Step 1: Write the failing tests**
  - `screen.test.ts`: with `stackShown` false, every stack placement's x is beyond `viewport.w`; with true, today's numbers are unchanged.
  - `director.test.ts`: a non-empty stack with the pile hidden gives gutter 0 and the camera frames as for an empty stack; showing it restores today's gutter.
  - `stack-hidden.test.ts`: hidden plus a `chooseTargets` prompt with a stack candidate makes `scene().stackShown` true and the pile spread; answering it hides the pile again; hidden with no such prompt draws no top-item arrows; the actors still exist in both states; a spell cast while hidden still gets its hand-to-stack flight (its actor ends at the hidden point).
  - `stack-tab.test.tsx`: no tab with an empty stack; the label and `aria-pressed` follow the setting; a click flips the setting; disabled while forced open.
- [ ] **Step 2: Run to see them fail** — `npm test -w table -- stack`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — `npm test`, build, `carousel` grep.
- [ ] **Step 5: Commit** — `table: the stack pile can be hidden`

### Task 6: Live coverage and screenshots

**Files:**
- Create: `scenarios/dressing.yaml`, `e2e/scenarios/dressing.spec.ts`
- Modify: `e2e/driver.ts` (helpers only), existing specs under `e2e/` that read life from a nameplate or aim at a plate center
- Follow the `scenario` skill (`.claude/skills/scenario/SKILL.md`).

**Scenario board:** the viewer on turn 2 with a creature that can attack, a creature carrying +1/+1 counters if the harness can place them (otherwise a card that enters with counters), an instant and a counterspell in hand with mana for both. Opponents are passive, as in the other scenarios.

- [ ] **Step 1: Write `dressing.spec.ts`** (1600×900), each check waiting on a condition, never a sleep:
  - four placards, each showing its player's life (`scene().placards`).
  - attack an opponent with the creature: that placard's life drops by the creature's power after damage.
  - rest the pointer on the countered creature: the preview and a details block appear without Alt, listing its counter; move away: both close. Hold Alt over another card: the preview opens at once.
  - cast the instant: the stack tab appears with `Stack · 1`; click it: `scene().stackShown` is false and the tab reads `Show`; reload: still hidden (the setting persisted).
  - with the pile hidden and a spell on the stack, cast the counterspell: the pile shows itself for the target prompt, the target can be picked, and after the prompt the pile is hidden again.
- [ ] **Step 2: Run** `npm run scenario:up`, `npm run e2e:scenarios` (all specs, not only the new one), then the two-browser `arrangement.spec`, `two-browser` and `social.spec`. Fix specs that broke because life or the player target moved to the placard. A product bug found live is reported, not fixed here, unless it is a one-line slip. Always `npm run scenario:down`.
- [ ] **Step 3: Screenshots** to `e2e/artifacts/`, read each one: `e3b-table.png` (whole table: four outlines and placards), `e3b-placard-damage.png` (a placard after combat), `e3b-hover-details.png`, `e3b-stack-shown.png`, `e3b-stack-hidden.png`. Say plainly whether seat red reads apart from danger red and seat yellow from brass.
- [ ] **Step 4: Run** `npm test` and `cd bridge && mvn test`.
- [ ] **Step 5: Commit** — `e2e: placards, hover details and the stack tab`

**Not coverable by scenario (report, do not assert):** commander damage chips live, since the harness cannot make a card a commander; they are covered by Task 3's unit tests and the Task 3 screenshots.
