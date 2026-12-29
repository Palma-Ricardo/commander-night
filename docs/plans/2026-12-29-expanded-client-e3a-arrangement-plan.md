# Expanded Client E3a — Arrangement Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Battlefield cards stay where a player puts them: drag to move, Tidy to re-lay out, same table for every seat and after a reconnect; plus local hand reorder.

**Architecture:** The bridge owns one position table per game, outside the game state, on its own relay channel (the E2 ping relay is the model). It assigns a default spot when a permanent first appears under a controller, applies moves and Tidy, tells every seat, and sends the whole table after each keyframe. The client's board layout becomes "read the position", with today's attachment tucking and combat lanes kept on top. Piles are removed.

**Tech Stack:** Java 25 bridge (records, Jackson), `@night/core` (zustand vanilla stores, vitest), `table/` (PixiJS 8.24, React chrome), Playwright.

**Spec:** `docs/plans/2026-12-28-expanded-client-design.md` §6.3 (first block and "Hand reorder"), §7. Branch `expanded-e3a-arrangement`, cut from `expanded-e2-social`. E3's remaining items (seat-colored placemats, commander damage colors, life placards, hover details, stack hide) are E3b, a separate plan.

## Global Constraints

- Wire-protocol changes land in `docs/protocol/v1.md` first, then code. Additive only.
- Positions never reach XMage. No `session.sendPlayer*`, nothing through `XmageAnswers`.
- One owning executor per piece of mutable state: a seat's client is told about positions only on that seat's `SeatPump` executor. The shared position table is the one cross-pump structure; it is guarded by its own lock and never calls out while holding it.
- A seat's client never receives a `game.state` or `game.patch` showing a battlefield permanent before it has been told that permanent's position.
- Tests are deterministic: injected clocks, no sleeps, no `Math.random`.
- Prompts always win: a drag moves a card only when the player has no prompt, or a plain priority prompt with an empty stack. Drag-to-cast, drag combat and drag-to-target must not regress.
- Only a card's controller moves it. Attached cards are not movable; they follow their host.
- Desktop only. American English.
- `table/vite.config` keeps `resolve.dedupe`. After a build, `grep -c carousel table/dist/assets/index-*.js` ≥ 1.
- Commit trailer: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Never push.

## Decisions this plan makes

1. **Every card is separate** (Ricardo, 2026-12-29). Basics and tokens no longer fold into piles; count badges, `stackKey`/`groupCells` and the Quick Tap "spread" go away.
2. **Positions ride their own messages, not `game.state`.** Each seat has its own state stream and they see a permanent at different moments; a shared table plus relay avoids reworking state sync.
3. **A position is `{seat, u, v}` over the seat's board rectangle** (the usable battlefield area inside its quadrant, excluding the nameplate and zone furniture). `u` runs 0→1 along the rows in the order today's columns fill; `v` runs 0 at the seam side (spell rows) to 1 at the rail side (land rows). It is the card's center.
4. **Default spots and Tidy are a slot grid** (values in Task 2). Past the grid's capacity a default spot cascades over the grid; Tidy squeezes the columns so every card fits, overlapping if it must.
5. **A card that leaves the battlefield and comes back under the same controller reuses its old spot.** The bridge does not forget positions during a game.
6. **Live drags are relayed** (client sends at most one non-final move per 50 ms; bridge bucket burst 20, refill one per 40 ms, excess non-final moves acked and dropped). A final move is always applied.
7. **A prompt arriving mid-drag cancels the drag**; the card returns to its stored spot.
8. **Hand order is local**, lasts for the game, new cards join at the right end.

## Review Focus

1. Reload or reconnect mid-game: every card is where it was, for the reloaded seat and the others.
2. Control change: the card gets a default spot on the new controller's mat; its attachments come with it.
3. A prompt appears while dragging: the drag ends, nothing is sent as final, no stuck card.
4. Thirty tokens: no error, defaults cascade inside the mat, Tidy fits them inside the mat.
5. An attacker steps forward and returns to its manual spot, not a grid slot.

---

### Task 1: Protocol and bridge wire types

**Files:**
- Modify: `docs/protocol/v1.md` (new §10.2 "Table relay: positions"; §14 idempotency exception for `table.move`; §15 note), `docs/plans/2026-12-28-expanded-client-design.md` (§6.3: piles removed per decision 1, own channel per decision 2, E3a/E3b split; §7 wire names)
- Create: `bridge/src/main/java/night/bridge/proto/TableMove.java`, `TableTidy.java`, `TableLayoutMsg.java`, `TablePlaced.java`, `CardSpot.java`
- Modify: `proto/ClientMsg.java`, `ServerMsg.java`, `Msg.java`, `net/WsEndpoint.java` (placeholder cases only)
- Create: `docs/protocol/samples/table.move.json`, `table.tidy.json`, `table.layout.json`, `table.placed.json`
- Test: `bridge/src/test/java/night/bridge/net/ProtocolSamplesTest.java`, `CodecTest.java`

**Interfaces:**
- Produces (wire, normative):
  ```ts
  type CardSpot = { card: Id; seat: Id; u: number; v: number };              // u,v in [0,1]
  { t:'table.move';   id: string; gameId: Id; card: Id; u: number; v: number; final: boolean }  // client → server
  { t:'table.tidy';   id: string; gameId: Id }                                // client → server
  { t:'table.layout'; gameId: Id; spots: CardSpot[] }                         // server → one seat: the whole table, replaces what the client holds
  { t:'table.placed'; gameId: Id; spots: CardSpot[]; by?: Id; live?: boolean } // server → seat: these cards are now here
  ```
  `by` is the moving player (absent for bridge-assigned default spots); `live: true` marks a non-final drag update.
- Produces (Java): records `TableMove(String id, String gameId, String card, double u, double v, boolean final_)` (wire name `final`), `TableTidy(String id, String gameId)`, `TableLayoutMsg(String gameId, List<CardSpot> spots)`, `TablePlaced(String gameId, List<CardSpot> spots, String by, Boolean live)` (null `by`/`live` omitted), `CardSpot(String card, String seat, double u, double v)`.

- [ ] **Step 1:** Write §10.2: the shapes; the board rectangle and axes (decision 3); default spots assigned by the bridge; `table.layout` follows every keyframe; a seat is told a permanent's spot before any state showing it; `BAD_MESSAGE` for `u`/`v` outside `[0,1]` (NaN included), a card the sender does not control, or an attached card; non-final moves may be dropped (decision 6) and `table.move` is outside §14 idempotency; `table.tidy` affects only the sender's cards. Update the design doc.
- [ ] **Step 2:** Samples and failing tests: each client sample decodes to its record with exact values; `assertProduces` for the two server samples, including that `by` and `live` are omitted when null. Run `cd bridge && mvn test -Dtest=ProtocolSamplesTest,CodecTest`; expect compile failure.
- [ ] **Step 3:** Add records, register names, add placeholder `WsEndpoint` cases replying `BAD_MESSAGE "not supported yet"`.
- [ ] **Step 4:** Run; expect PASS.
- [ ] **Step 5:** Commit `protocol: table.move, table.tidy, table.layout, table.placed`.

### Task 2: Bridge placement rule (pure)

**Files:**
- Create: `bridge/src/main/java/night/bridge/game/Placement.java`
- Test: `bridge/src/test/java/night/bridge/game/PlacementTest.java`

**Interfaces:**
- Produces:
  - `enum Row { SPELLS, LANDS }`; `record Spot(double u, double v)`.
  - `static Spot Placement.slot(Row row, int index)` — the grid. SPELLS: 7 columns, 3 rows, `u = (c + 0.5) / 7`, `v = 0.12 + 0.24 * r`. LANDS: 9 columns, 2 rows, `u = (c + 0.5) / 9`, `v = 0.90 - 0.19 * r`. `index = r * cols + c`.
  - `static Spot Placement.defaultSpot(Row row, Collection<Spot> occupied)` — the lowest-index slot with no occupied spot within `0.05` in `u` and `0.08` in `v`; if every slot is taken, slot `n % capacity` shifted by `(0.02, 0.02) * (1 + n / capacity)` and clamped to `[0,1]`, where `n` = `occupied.size()`.
  - `static List<Spot> Placement.tidy(Row row, int count)` — `count` spots in index order; while `count` exceeds capacity, columns per row become `ceil(count / rows)` with `u = (c + 0.5) / columns`.
  - `static Row Placement.rowOf(Collection<String> types)` — `LANDS` when it has `LAND` and not `CREATURE`, else `SPELLS`.

- [ ] **Step 1:** Failing tests: `slot` values for index 0, 6, 7 (SPELLS) and 0, 9 (LANDS); `defaultSpot` on an empty mat is slot 0, skips an occupied slot, ignores a card sitting between slots only if outside the tolerance; with 21 spell spots taken the 22nd is slot 0 shifted by `(0.02, 0.02)`; 200 spots stay inside `[0,1]`; `tidy(SPELLS, 30)` returns 30 distinct spots in `[0,1]` with 10 per row; `tidy(LANDS, 5)` equals the first 5 slots; `rowOf` for land, creature land, artifact.
- [ ] **Step 2:** Run `cd bridge && mvn test -Dtest=PlacementTest`; expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run; expect PASS.
- [ ] **Step 5:** Commit `bridge: placement rule for default spots and Tidy`.

### Task 3: Bridge position table and relay

**Files:**
- Create: `bridge/src/main/java/night/bridge/game/TableSpots.java`
- Modify: `game/GameCoordinator.java`, `game/SeatPump.java` (`updateState`, resume/keyframe path, new `move`/`tidy`), `net/WsEndpoint.java`
- Test: `bridge/src/test/java/night/bridge/game/TableSpotsTest.java`, `golden/SeatPumpSpotsTest.java` (model: `SeatPumpPingTest`), `net/WsEndpointTest.java`

**Interfaces:**
- Consumes: Task 1 records, Task 2 `Placement`; `GameCoordinator.seats()`, `SeatPump.deliver`, `PingLimiter` (reuse the class with burst 20, refill 40 ms).
- Produces:
  - `final class TableSpots` (one per `GameCoordinator`, internally locked):
    - `List<CardSpot> ensure(String seat, List<Perm> battlefield)` where `record Perm(String id, Collection<String> types, boolean attached)` — for each unattached permanent with no entry, or an entry for another seat, assigns `Placement.defaultSpot` against the spots of the other ids in `battlefield`; returns the newly assigned spots (empty if none).
    - `Optional<CardSpot> move(String seat, String card, double u, double v)` — sets it; empty if the card has no entry for that seat.
    - `List<CardSpot> tidy(String seat, List<Perm> battlefield)` — reassigns every unattached permanent via `Placement.tidy`, per row, in `battlefield` order.
    - `List<CardSpot> snapshot()`.
  - `SeatPump`: before sending any state, for each player in the translated state call `ensure`, broadcast newly assigned spots as `table.placed` to the other seats, and send this seat every spot of a permanent in the state that it has not yet been told (a per-pump `told` map of card → spot; `deliver` of a `table.placed` updates it and skips spots already told). After a keyframe, send `table.layout` with `snapshot()` and reset `told` to it.
  - `SeatPump.move(TableMove, reply)` and `SeatPump.tidy(TableTidy, reply)` — validate against this pump's last state (sender controls the card, card unattached), apply, broadcast `table.placed` with `by` and `live = !final`.

- [ ] **Step 1:** `TableSpotsTest`: first `ensure` assigns slots in order; a second `ensure` with the same list returns empty; a card appearing under another seat is reassigned on that seat; an attached permanent gets no spot; `move` changes the snapshot; `move` by a seat that does not hold the card is empty; `tidy` after scattered moves returns the grid; a card dropped from the list and re-added keeps its spot; two threads calling `ensure` for the same new card yield exactly one assignment (use a latch, not sleeps).
- [ ] **Step 2:** `SeatPumpSpotsTest` with two pumps and recording sinks: a state with a new permanent makes both sinks receive its `table.placed`, and on the seeing seat it precedes the state; a seat whose state arrives later does not get a duplicate `table.placed`; a resume sends `game.state` then `table.layout`; `move` by the controller reaches both sinks with `by`; a non-final move over the limit is acked and not relayed while a final one is; `move` of an opponent's card, of an attached card, and with `u = NaN` reply `BAD_MESSAGE`; `tidy` relays the sender's cards only; nothing is sent upstream to XMage.
- [ ] **Step 3:** Run; expect FAIL. Implement; replace Task 1's placeholders. `table.move` skips `IdemCache`; `table.tidy` uses it.
- [ ] **Step 4:** `cd bridge && mvn test`; expect all pass.
- [ ] **Step 5:** Commit `bridge: per-game position table with default spots, moves and Tidy`.

### Task 4: Core — types, spots store, actions

**Files:**
- Modify: `packages/core/src/protocol/protocol.ts`, `commands.ts`, `codec.ts`, `net/route.ts`, `net/actions.ts` (`resetGameStores`), `stores/index.ts`, `harness.ts` (expose `spots()` on `window.__night`)
- Create: `packages/core/src/stores/spots.ts`
- Test: `packages/core/test/corpus.test.ts`, `route.test.ts`, `actions.test.ts`

**Interfaces:**
- Produces:
  - Types `CardSpot`, `TableMove`, `TableTidy`, `TableLayoutMsg`, `TablePlaced` matching Task 1.
  - `SpotsState { spots: Record<Id, { seat: Id; u: number; v: number }>; lastPlaced?: { n: number; cards: Id[]; by?: Id; live: boolean } }`; `createSpotsStore()`. `table.layout` replaces `spots`; `table.placed` merges and sets `lastPlaced` with an increasing `n`. Both ignore another game's id.
  - `actions.moveCard(card: Id, u: number, v: number, final: boolean): Promise<void>`; `actions.tidy(): Promise<void>`. Neither writes the store; the echo does.

- [ ] **Step 1:** Failing tests: corpus covers the four samples and the new count; `table.layout` replaces; `table.placed` merges and bumps `n`; another game's id is ignored; reset clears; the two actions send the right frames.
- [ ] **Step 2:** `npm test -w @night/core`; expect FAIL. Implement. Run; expect PASS; `npm test -w table` still passes.
- [ ] **Step 3:** Commit `core: card spots store and move/tidy actions`.

### Task 5: Table — the board is laid out from spots; piles removed

**Files:**
- Modify: `table/src/layout/world.ts` (`layoutWorld`, `layoutBoard`, remove `stackKey`/`groupCells`/spread), `table/src/layout/types.ts`, `table/src/scene/TableScene.ts` (remove `updateBoardSpread` and its Quick Tap hook, count badges), `table/src/scene/keys.ts`, `table/src/chrome/TableCanvas.tsx`
- Create: `table/src/layout/board-rect.ts`
- Test: `table/test/world.test.ts`, `table/test/board-rect.test.ts`, others that assert piles or spread

**Interfaces:**
- Consumes: Task 4 spots store; `seatLayouts`, `placeAttachments`, `layoutCombat` in `world.ts`.
- Produces:
  - `boardRect(seat: SeatLayout): Rect`; `spotToWorld(seats: SeatLayout[], spot: {seat, u, v}): Point | undefined`; `worldToSpot(seats, seat: Id, world: Point): { u: number; v: number }` (clamped to `[0,1]`).
  - `layoutWorld(state: GameState, spots: Record<Id, {seat, u, v}>): PlacedActor[]` — an unattached permanent with a spot sits at `spotToWorld`; one without (fixtures, demo, tests) falls back to a local grid slot computed with the same numbers as `Placement.slot`; attachments tuck under their host as today; combat lanes still take attackers and blockers. One actor per permanent, no `count`.
  - `TableCanvas` repaints when the spots store changes; a spots-only change animates the affected actors over `SPOT_MOVE_MS = 120` (in `tuning.ts`) instead of snapping.

- [ ] **Step 1:** Failing tests: `spotToWorld(worldToSpot(p))` round-trips inside the board rect for all four seats; the same spot resolved for two viewers lands inside that seat's board rect at the same offset from its seam corner; `boardRect` excludes the nameplate rect; five Forests yield five actors at five positions; a permanent with a spot is placed there and stays there when another permanent is removed; a permanent without a spot gets the fallback slot; an aura on a moved host is tucked relative to the host's new position; an attacker is in its combat lane and, in the next state without combat, back at its spot.
- [ ] **Step 2:** `npm test -w table`; expect FAIL. Implement; delete pile and spread code and rewrite the tests that pinned them (list each in the report).
- [ ] **Step 3:** Render a board with the headless harness (`npm run shoot`, see `table/package.json`) using bridge-style default spots for 7 spells and 9 lands; look at it. If the grid does not sit where today's rows do, adjust `boardRect` first, and only if that cannot fix it adjust the constants in `Placement.java` (and its tests) to match; report any change.
- [ ] **Step 4:** Run; expect PASS. Build and `carousel` grep.
- [ ] **Step 5:** Commit `table: battlefield laid out from card spots; piles removed`.

### Task 6: Table — drag to move, Tidy

**Files:**
- Modify: `table/src/scene/TableScene.ts` (`maybeBeginDrag`, `updateDrag`, `endDrag`, `cancelDrag`; `drag.mode` gains `'move'`), `table/src/tuning.ts`, a chrome file for the Tidy control (builder's choice, next to the Table menu), `table/src/chrome/SettingsPanel.tsx` only if a keybind list entry is warranted
- Create: `table/src/scene/move-drag.ts`
- Test: `table/test/move-drag.test.ts`, scene-harness tests

**Interfaces:**
- Consumes: `isPlainPriority` (`@night/core`), `state.stack`, `worldToSpot`, `actions.moveCard`, `actions.tidy`.
- Produces:
  - `canMoveCards(prompt: PromptStoreState, state: GameState): boolean` — no pending prompt, or plain priority with `state.stack.length === 0`.
  - `isMovable(state, me: Id, cardId: Id): boolean` — on my battlefield, `attachedTo` unset.
  - `createMoveThrottle(send: (u, v) => void, now: () => number, minGapMs = 50): { update(u, v): void }` — forwards at most one per gap, always the latest.
  - A `'move'` drag: starts only when `canMoveCards && isMovable`, not in Quick Tap selection, not in flight; the card follows the pointer, clamped to my board rect; non-final moves go through the throttle; release sends `final: true`; a prompt change that makes `canMoveCards` false cancels it and the card returns to its stored spot. A press that never passes `DRAG_SLOP_PX` keeps today's click meaning.
  - Tidy control `data-table="tidy"`, enabled when `canMoveCards`, calls `actions.tidy()`.

- [ ] **Step 1:** Failing tests: `canMoveCards` truth table (no prompt; plain priority with empty and non-empty stack; combat priority; `chooseTargets`; `payMana`); `isMovable` for own, opponent's, attached; the throttle forwards the first update, drops those inside 50 ms and forwards the latest after it; in the scene harness, a drag on an own permanent at plain priority sends moves ending in one final at the clamped spot, a drag on an opponent's permanent sends nothing, a drag during `chooseTargets` still points (no move sent), a click without drag still sends today's click, and a prompt arriving mid-drag sends no final.
- [ ] **Step 2:** `npm test -w table`; expect FAIL. Implement. Run; expect PASS. Build and grep.
- [ ] **Step 3:** Commit `table: drag to move a card; Tidy`.

### Task 7: Table — hand reorder

**Files:**
- Create: `packages/core/src/state/hand-order.ts`, `packages/core/src/stores/hand-order.ts`
- Modify: `packages/core/src/net/actions.ts` (`resetGameStores`), `stores/index.ts`, `table/src/layout/screen.ts` (`layoutHand`), `table/src/scene/TableScene.ts` (hand drag)
- Test: `packages/core/test/hand-order.test.ts`, `table/test/screen.test.ts`, scene-harness test

**Interfaces:**
- Produces:
  - `orderHand<T extends { id: Id }>(hand: T[], order: Id[]): T[]` — cards named in `order` first, in that order, skipping ids no longer in hand; the rest after them in `hand` order.
  - `moveInOrder(current: Id[], card: Id, toIndex: number): Id[]`.
  - Store `{ order: Id[] }`, reset per game. `layoutHand` lays out `orderHand(state.me.hand, order)`.
  - Any hand card can be dragged sideways; released below `CAST_THRESHOLD` at another card's slot, it takes that index. Released above the threshold, a castable card still casts.

- [ ] **Step 1:** Failing tests: `orderHand` with an empty order is the hand; a drawn card lands at the right end; a card that left the hand is skipped; `moveInOrder` to the first, last and same index; a harness drag of a non-castable card two slots left reorders and sends nothing to the bridge; a castable card dragged above the threshold still casts.
- [ ] **Step 2:** Run both workspaces; expect FAIL. Implement. Run; expect PASS. Build and grep.
- [ ] **Step 3:** Commit `table: drag to reorder your hand`.

### Task 8: Live coverage, screenshots

**Files:**
- Create: `e2e/scenarios/arrangement.spec.ts`, `scenarios/arrangement.yaml`, `e2e/arrangement.spec.ts` (two browsers)
- Modify: `.github/workflows/full.yml` (list the new two-browser spec), `e2e/driver.ts` (a `dragActor` helper)

- [ ] **Step 1:** Scenario spec (hero with 3 Forests, 2 Grizzly Bears, an Aura on a Bear; opponents passive):
  - Five separate land and creature actors, no count badge.
  - Drag a Bear to a new point at plain priority; its `window.__night.spots()` entry changes and the actor rests there; the Aura's actor moved with it.
  - Reload the page; after the board is back, every spot equals its value before the reload.
  - Click Tidy; the spots return to grid slots.
  - Cast a spell that asks for a target; while the target prompt is open, a drag on a Bear sends no `table.move` (count frames through the harness).
  - Attack with a Bear that was moved; after combat its actor is back at its spot.
- [ ] **Step 2:** Two-browser spec (setup as `e2e/social.spec.ts`): once seat A has a permanent, A drags it; seat B's `spots()` entry for that card equals A's; B cannot move A's card (no change after a drag attempt). Header comment about stranded games as in `social.spec.ts`.
- [ ] **Step 3:** Bring the stack up, run both new specs, then `npm run e2e:scenarios`, `two-browser`, `social.spec`, `resilience`; expect all pass. Stop what you started.
- [ ] **Step 4:** Screenshots to `e2e/artifacts/` at 1600x900 named `e3a-*`: default spots with 7+ permanents, a hand-arranged board, mid-drag, after Tidy, a 30-token board before and after Tidy (a scenario with a token maker, or the demo fixture if no card does it cheaply).
- [ ] **Step 5:** `npm test`, `cd bridge && mvn test`; expect PASS.
- [ ] **Step 6:** Commit `e2e: card arrangement, reload and two-seat agreement`.

## Not covered by any automated test

- How dragging feels (throttle, the 120 ms tween on other seats).
- Whether the default grid reads well on a crowded real board.
