# Expanded client follow-ups, Round 2: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to
> implement this plan task by task.

**Goal:** The larger table: mats of 16 × 8 cards on a snapping grid, a center gap that holds the
life placards, combat and the stack, and a card that rises when it is moved.

**Architecture:** Most of the work is the table client's layout (`table/src/layout`), scene and
3D room. The bridge owns positions, so the grid is a protocol change (text first) with the same
arithmetic on both sides. Nothing changes in how XMage is asked or answered.

**Tech stack:** TypeScript, PixiJS 8.24 + `@pixi/3d`, vitest, Playwright; Java 25 bridge.

**Spec:** `docs/plans/2026-12-30-expanded-client-followups.md` ("Round 2: the larger table" and
"Decided for Round 2"). Code map with file and line references:
`.superpowers/research/round2-map.md` (read the section for your task; line numbers are as of
commit 004821c).

## Global constraints

- American English. Comments say what the code does and why, in the style of the file.
- Tests are deterministic: fake clocks, no real timers, no chance. A chance-dependent check is a
  reported coverage goal, never an assertion.
- Every behavior change starts with a failing test.
- Protocol changes are made in `docs/protocol/v1.md` first (Task 3 only), with the samples under
  `docs/protocol/samples/` kept true; `ProtocolSamplesTest` and the client's codec tests pass.
- Bridge: exactly one positional answer per XMage ask, sent through `XmageAnswers`; never raw
  `session.sendPlayer*`. `TableSpots` keeps its one private lock; no new shared state.
- `table/vite.config.ts` keeps `resolve.dedupe: ['react', 'react-dom']`. After a build,
  `grep -c carousel table/dist/assets/index-*.js` is at least 1.
- Only types may be imported from `@pixi/3d` in the main bundle; the library stays in its chunk.
- Sizes derive from named constants: nothing new may hard-code a number that follows from the
  table's size, the cell or the gap. Tests import the constant unless the value itself is the
  requirement.
- Desktop only; no phone layout. Pen and touch are neither tested nor supported.
- Scope: what the task says. Dead code the change leaves behind is deleted in the same task.
- Per task: `npm test` passes (core and table); tasks that touch `bridge/` also
  `cd bridge && mvn test`.
- Do not push. Start the local stack only where the task says (`npm run scenario:up`), stop it
  when done (`npm run scenario:down`) and say so. If its ports (17171, 8484, 5273) are taken when
  you begin, stop nothing: report it.

## The numbers

These are decided; every task uses them by name.

| Name | Value | Meaning |
|---|---|---|
| `CARD_W` × `CARD_H` | 124 × 114.08 (unchanged) | every permanent, lands included |
| `CELL_W` × `CELL_H` | 140 × 128 | a card's cell: the card plus its gap |
| `TILE_W` × `TILE_H` | 28 × 32 | a grid step: 1/5 × 1/4 of a cell |
| `BOARD_COLS` × `BOARD_ROWS` | 16 × 8 | cells on a mat's board: 6 rows of permanents toward the gap, 2 rows of lands toward the rail |
| board | 2240 × 1024 | 80 × 32 tiles |
| `CENTER_GAP` | 512 | 4 cells between the near boards and the far boards |

A spot is the card's center. On the wire it stays `u`, `v` in [0, 1] over the board, as today.
The grid: `u = (2·i + 5) / 160` for `i` in 0…75, `v = (j + 2) / 32` for `j` in 0…28. Both sides
compute a spot from the integers `i`, `j` with exactly these expressions, so an echo equals what
was sent bit for bit.

## Review focus

1. A mat with far more than 96 permanents or 32 lands (a token swarm): every card has a spot on
   the grid inside the board, and Tidy still shows each one (Task 3).
2. A drag that ends without a release the mover's client sees (disconnect, tab closed): other
   players' floating card comes down by itself (Task 4).
3. Attackers from two or three seats is not possible, but one seat attacking all three opponents
   and a planeswalker at once is: no attacker or blocker lies under a placard or the stack, and
   none crosses the center (Task 5).
4. A stack item with no controller id, and an ability whose source has left the battlefield: the
   item still has a facing, and the hover shows no arrow instead of a wrong one (Task 6).
5. A low-end GPU's texture limit: the felt's bake never asks for a texture wider than 4096
   (Task 1).

---

### Task 1: The larger table and its room (T1, T2)

**Files:** `table/src/layout/world.ts`, `board-rect.ts`, `world-hand.ts`, `seat-point.ts`;
`table/src/camera/{pose,camera}.ts`; `table/src/render/world/felt.ts`;
`table/src/render/world3d/{room,room-bounds,room-models}.ts`; `table/src/tuning.ts`,
`table/src/scene/look.ts`; tests beside them; `table/test/frozen-view.ts`,
`table/test/framing.test.ts`; `e2e/parity/parity-shots.spec.ts`, `e2e/scenarios/*.spec.ts` where
they hold table coordinates.

**Produces** (in `table/src/layout/world.ts` unless said): `CELL_W`, `CELL_H`, `TILE_W`,
`TILE_H`, `BOARD_COLS`, `BOARD_ROWS`, `CENTER_GAP`; `gapRect(): Rect` (the strip between the near
and far boards, the table's full width); `MIDDLE` stays the table's center. `boardRect(seat)` is
exactly the 2240 × 1024 board.

- [ ] The world. `FELT` grows so each quadrant holds, from the gap outward: half the gap, the
  board, then the rail band (nameplate, chips, opponent's hand) as deep as today; and across:
  the pile column as today, the board, `SIDE_MARGIN` as today. `WORLD` follows. A quadrant is
  still half the felt, so a point in the gap belongs to a seat (pings work there).
- [ ] Lands draw at `BOARD_SCALE`. `LAND_SCALE`, `LAND_HALF`, `LAND_GAP` and the land-only paths
  go.
- [ ] `spotToWorld` / `worldToSpot` are linear over the board; the `clampToQuadrant` step that
  made a drawn card differ from its spot goes. The client's default grid for cards without a spot
  (`board-rect.ts`) becomes 16 columns: permanents row by row from the gap, lands from the rail.
  It is replaced by the shared arithmetic in Task 3; until then spots from the bridge still use
  its 7- and 9-column grids and are simply spread wider.
- [ ] Placards and combat lanes stay as they are, at the table's center; Tasks 2 and 5 move them.
- [ ] `WORLD_HAND.z` derives from `WORLD.h`.
- [ ] The felt bakes at `min(1, 4096 / WORLD.w)` resolution. Test: the requested texture is never
  wider than 4096.
- [ ] The room: `ROOM` and `EYE_BOUNDS` are written as the table plus margins and keep today's
  margins to the walls, so they move with the center and grow with the table. Furniture keeps its
  size; chairs stand at the middle of the near and far edges of each mat pair; bookcases, door,
  lamps and window keep their place on their walls; the rug covers the table's footprint with
  today's margin. The hanging lamp stays over the center, raised if the larger table needs it to
  light the far mats.
- [ ] The camera: `EYE_DISTANCE`, `FAR`, `ORBIT_REACH`, `LOOK_PAN_PER_S` and `LOOK_WHEEL_STEP`
  scale by `WORLD.w / 2516` from today's values (named factor `TABLE_GROWTH`), so the whole-table
  view frames the table as before and the free camera crosses it in the same time.
  `seatCorner` in `camera.ts` uses `CORNER_BY_DISPLAY` instead of its own copy.
- [ ] Frozen numbers. `frozen-view.ts` and the literals in `framing.test.ts`, `pose.test.ts`,
  `world-pick.test.ts` and the other tests listed in the map were an independent check taken from
  the old 2D renderer; that check cannot survive a new table. Regenerate them from the current
  camera with a small script kept at `table/test/regen-frozen.ts` (run by hand, not by the
  suite), and say in each file's header where the numbers come from. Tests that asserted a
  relation (a point is on screen, a rect clears another) keep asserting it with new inputs.
- [ ] Tests first for: 16 cells fit a board row with `CELL_W - CARD_W` between neighbors; 8 rows;
  the gap between the near and far boards is `CENTER_GAP`; the innermost columns of a left and a
  right mat are as far apart as today (180); piles, nameplate and hand lie outside the board;
  a far seat mirrors a near one; every seat view and the whole-table view show their whole mat
  or table at 1600 × 900 and 1920 × 1080; `EYE_BOUNDS` contains every preset eye.
- [ ] Run: `npm test`; build + carousel grep; `npm run scenario:up`, `npm run e2e:scenarios`,
  `npm run e2e:parity`, `npm run scenario:down`. Fix specs that held old coordinates. Save the
  parity shots' paths in the report for the owner's eye.
- [ ] Commits: `table: a table of 16 by 8 cards a mat, with a gap at the center`,
  `table: the room and the camera fit the larger table`.

### Task 2: The placards fill the center (T3, T4, T5)

**Files:** `table/src/layout/world.ts` (placard rects), `table/src/scene/furniture.ts`
(`addPlacard`, `placardChips`, `addNameplate`, `addSeatChips`), `table/src/render/world3d/`
`surfaces.ts` if a new shape is needed, `table/src/scene/Director.ts` (`PLACARD_ROOM`),
`TableScene.ts` hit-testing; tests `placard.test.ts`, `furniture-model.test.ts`, `world.test.ts`.

**Consumes:** `gapRect()`, `CENTER_GAP`, `MIDDLE` (Task 1).
**Produces:** `PLACARD` = 400 × 236; the four placards form a 2 × 2 grid about `MIDDLE` with
`PLACARD_GAP` 8 between them, each in its own seat's quadrant. `placardParts(seat): { life: Rect;
commander: Rect[]; counters: Rect }` in `furniture.ts` for the scene and tests.

- [ ] Layout inside a placard, read from the seat it belongs to: the life total large at the end
  nearest the table's center; a column of three commander-damage chips at the outer end (the side
  away from the vertical center line), one per opponent in turn order, each in that opponent's
  seat color, always drawn, showing 0 dimmed; poison, energy, rad, experience and any other
  player counter as chips in the area between, wrapping to a second row before anything is
  dropped into `+N`. The incoming-damage chip stays.
- [ ] The nameplate keeps the turn bead, the name and the commander's name; its counter chips go.
- [ ] Far seats' placards read from the far side, as today.
- [ ] A placard is still a drop and click target for its player, over its whole rect; the arrow
  and life-number anchor (`seatPoint`) is its center.
- [ ] `PLACARD_ROOM` and the camera inset it feeds are re-derived or removed if the placards no
  longer need room made for them at any preset view.
- [ ] Tests first for: the four rects tile the grid and each lies in its seat's quadrant and
  inside `gapRect()`; three commander chips in opponents' colors at the outer end for each seat,
  mirrored for right seats; 21 commander damage and 10 poison keep their alert strokes; six
  different counters fit without `+N`; a far placard's text is turned.
- [ ] Commit: `table: the life placards fill the center of the table`.

### Task 3: Positions follow a grid (T13)

**Files:** `docs/protocol/v1.md` §10.2 and `docs/protocol/samples/table.*.json` first;
`bridge/src/main/java/night/bridge/game/{Placement,TableSpots,SeatPump}.java` and their tests
(`PlacementTest`, `TableSpotsTest`, `SeatPumpSpotsTest`, `ProtocolSamplesTest`);
`packages/core/src/state/grid.ts` (new) + test; `table/src/layout/board-rect.ts`,
`table/src/scene/TableScene.ts` (`spotAt`), `move-drag.ts`; `e2e/scenarios/arrangement.spec.ts`,
`e2e/arrangement.spec.ts`; `docs/plans/2026-12-28-expanded-client-design.md` §6.3.

**Produces:**
- Core, `grid.ts`: `GRID = { cols: 80, rows: 32, cellCols: 5, cellRows: 4 }`;
  `spotOf(i: number, j: number): { u: number; v: number }`;
  `snap(u: number, v: number): { u: number; v: number }` (nearest grid point, clamped to
  `i` 0…75, `j` 0…28); `defaultCell(index: number, lands: boolean): { i: number; j: number }`.
- Bridge, `Placement`: the same three as static methods, same expressions.

- [ ] Protocol text: a spot lies on the grid above; `table.move` with `u`, `v` off the grid is
  not an error, the bridge moves it to the nearest grid point, and `table.placed` carries the
  snapped spot; default spots and Tidy are described by rows (permanents from the gap, row by
  row, 16 a row, 6 rows; lands from the rail, 2 rows). Message shapes do not change. Samples use
  grid values.
- [ ] Bridge: `move` snaps live and final moves. Overlap is allowed. `defaultSpot` takes the
  first cell of the card's rows whose 5 × 4 tiles no other card of that seat's cell overlaps;
  when all are taken, it reuses cell `n % capacity` shifted one tile right and down per lap,
  clamped to the board. `tidy` lays each family out row-major; past capacity it lowers the
  column step (in whole tiles, at least 1) so every card of the family fits its rows.
- [ ] Client: `board-rect.ts` uses core's `defaultCell`/`spotOf` (its own copy of the grid goes);
  `spotAt` snaps before sending, so a dropped card settles on the echo at once.
- [ ] Tests first for: `spotOf` and `snap` agree between core and the bridge on a shared table of
  values checked in as `docs/protocol/samples/grid.json` (asserted from both sides); the first 96
  permanents and 32 lands get distinct cells in the documented order; card 97 and 300 are on the
  grid and inside the board; a returning card keeps its spot when free; Tidy of 40 lands and of
  200 permanents keeps every card on the grid inside its rows; a move to (0.4, 0.6) is echoed
  snapped; out-of-range and NaN are still `BAD_MESSAGE`.
- [ ] e2e: a drag lands on the grid point nearest the pointer (replace the 4 px free-placement
  check); the two-browser spec drags far enough to cross tiles.
- [ ] Run `cd bridge && mvn test`, `npm test`, then the scenario specs and
  `npx playwright test -c e2e/playwright.config.ts arrangement` on the test-mode stack.
- [ ] Commits: `docs: positions on the table follow a grid (protocol 10.2)`,
  `bridge: spots snap to the grid; 16 by 8 default cells`, `table: cards snap to the grid`.

### Task 4: A moved card rises (T12, T14)

**Files:** `table/src/scene/TableScene.ts` (move branch of `updateDrag`, `putDown`, `letGo`,
`setSpots`, `relayBoard`), `table/src/scene/move-drag.ts`, `table/src/chrome/table-feed.ts`,
`table/src/render/world3d/surfaces.ts` + `scene/furniture.ts` (the ghost), `table/src/tuning.ts`;
tests `move-drag-scene.test.ts`, `held-card-scene.test.ts`, `spots-scene.test.ts`,
`table-feed.test.ts`.

**Consumes:** `snap` (Task 3).
**Produces:** `MOVE_LIFT = 60` (table units above the felt), `MOVE_FALL_MS = 140`,
`FLOAT_LINGER_MS = 1500` in `tuning.ts`.

- [ ] While I drag a permanent it lies flat `MOVE_LIFT` above the felt, under the pointer (the
  grab point is kept on the lifted plane, so it does not slip by perspective), moving smoothly.
  Its attachments rise with it. It does not take on the held hand card's behaviors (no hole in
  the hand row, not turned to the camera).
- [ ] The ghost: a flat outline of the card on the felt at the snapped spot, drawn under cards,
  visible only to the mover. It moves in tile steps as the pointer does.
- [ ] Release: the card falls to the ghost in `MOVE_FALL_MS` (at once under reduced motion), with
  the existing landing squash; the ghost goes when it lands. Esc and the other cancels drop it
  back at its old spot the same way.
- [ ] Other players: a `table.placed` with `live` raises that card to `MOVE_LIFT` and slides it
  to the spot; the final placement lets it fall. `table-feed.ts` passes `live` through for other
  players' moves. A floating card with no further message for `FLOAT_LINGER_MS`, or a
  `table.layout`, comes down where it is.
- [ ] A fall where only the height changes animates (today `relayBoard` skips a card whose x, y
  did not change).
- [ ] Tests first for: height and flatness while dragging (replacing the assertion that a moved
  card stays at height 0); the grab point under the pointer at the whole-table and a seat view;
  ghost at the snapped spot and absent for another player's drag; fall on release, cancel and
  Esc; another player's live move floats, their final drops it; the linger and the keyframe
  bring it down; attachments follow; reduced motion.
- [ ] Commit: `table: a moved card rises and falls onto its ghost`.

### Task 5: Combat in the gap (T7, T8)

**Files:** `table/src/layout/world.ts` (`layoutCombat` and its constants),
`table/src/render/Effects.ts` + `TableScene.ts` (arrows), `table/src/fixtures/juice-demo.ts`;
tests `world.test.ts` (lanes), `placard.test.ts`, `stack-pile.test.ts`, effect tests;
`e2e/scenarios/arrangement.spec.ts` (attacker travel), a new step in
`e2e/scenarios/turn-two-combat.spec.ts`.

**Consumes:** `gapRect()`, `CELL_W`, `CELL_H`, the placard rects (Task 2).
**Produces:** `combatStrip(seat): Rect` — the seat's half of the gap (near or far), from the
placard grid's outer edge to the outer end of its board.

- [ ] An attacker stands in its controller's strip, upright as its controller sees it, in a row
  one cell apart starting at the end nearest the center, in combat-group order; past the strip's
  width the step closes up. It never leaves its strip, whatever it attacks. An attacker in the
  same quadrant as what it attacks (its own controller's planeswalker cannot be attacked, so
  this is only a stale id) stays at its spot, as today.
- [ ] A blocker stands in its own controller's strip: for an attacker straight across, at the
  attacker's x; otherwise at the attacker's x mirrored about the table's vertical center line.
  Several blockers of one attacker fan sideways as today (`BLOCK_FAN`).
- [ ] Arrows that stay: from each attacker to what it attacks — the defending player's placard,
  or the planeswalker or battle card — for as long as it is in `state.combat`, drawn from state
  each paint (so after a reload, a snap and under reduced motion too). The existing one-shot
  arrow becomes this arrow's grow-in. A line of the same kind, in the block color, joins each
  blocker to its attacker. Arrows stop short of a placard as the lunge does.
- [ ] `ATTACK_ADVANCE`, `ATTACK_NUDGE_BACK`, `BLOCK_ACROSS`, the corner constants and the lane
  kinds go, with their tests.
- [ ] Drop targets keep their order (candidate card, placard, nameplate, any card, quadrant).
- [ ] Tests first for: each of the four seats attacking each opponent — every attacker inside its
  own strip, none overlapping a placard or the stack's row (Task 6's span, by its constant);
  20 attackers stay inside the strip; a blocker inside its own strip, on its own side of both
  center lines; arrows present from state with no `attack` event and gone when combat empties;
  an attacker's stored spot unchanged and restored after combat.
- [ ] Commit: `table: attackers and blockers meet across the center gap`.

### Task 6: The stack lies in a row and faces its players (T6, T9, T10, T11)

**Files:** `table/src/layout/stack-pile.ts`, `table/src/scene/TableScene.ts` (`pileYaw`,
`turnPile`, `homeOf`, `refoldTurn`, `facingOf`, `drawStackTethers`, `slideTarget`),
`table/src/scene/mirrors.ts`, `table/src/layout/facing.ts`; tests `stack-pile.test.ts`,
`stack-pile-scene.test.ts`, `stack-ability.test.ts`.

**Produces:** `pilePlace(n: number, i: number): Placement` (no yaw); `stackSpan(n: number):
number` (the row's width); `STACK_STEP = 44`, `STACK_SPAN_MAX = 4 * CARD_W`.

- [ ] The table pile is a row along the gap, centered on `MIDDLE`: the oldest item on the left,
  each newer one `STACK_STEP` to the right and on top; once the row would be wider than
  `STACK_SPAN_MAX` the step closes up so it is exactly that wide. No depth cap on places.
- [ ] Its orientation is fixed on the table: nothing turns with the camera. Each item faces its
  controller's seat (`seatFacing`); with no `controllerId`, the seat of its source card's
  controller; with neither, the near side. `pileYaw`, `turnPile`, `refoldTurn` and
  `PLACARD_SLIDE_FREE` go.
- [ ] The placards slide sideways by half of `stackSpan(n)` plus today's margin, left placards
  left and right ones right, and return when the stack empties.
- [ ] Hovering a stack item that is an ability (on the table or its mirror on the screen) draws
  the source tether from the item to its source permanent, found by `item.card.id`, for any item
  and without waiting for a `stackLink` event. The top item's tethers stay as they are. No arrow
  when the source is not on the table.
- [ ] The screen pile and its spread row are unchanged.
- [ ] Tests first for: positions of 1, 3, 9 and 30 items (row centered, span capped, order); a
  far player's item turned half a turn and a near player's not, at every preset and at a free
  pose; an item without a controller; placard slide for 1 and 9 items and back; hover on the
  second of two identical abilities points at its own source; hover with the source gone.
- [ ] Commit: `table: the stack is a row at the center and each item faces its player`.

### Task 7: Docs and the whole-branch checks

**Files:** `docs/plans/2026-12-30-expanded-client-followups.md` (tick T1–T14, an "As built" list
for Round 2 with every call made), `docs/plans/2026-12-28-expanded-client-design.md` (§6.3 and
wherever it describes lanes, placards, the pile turning to the viewer, table size),
`docs/plans/2026-07-21-table-client-design.md` only where it states the table's dimensions,
`CLAUDE.md` (the comment block under the commands that describes the stack pile and hand),
`.claude/skills/scenario/SKILL.md` if it names coordinates or capacities.

- [ ] Update the docs above to what was built.
- [ ] A scenario board for the owner's eye: `scenarios/big-board.yaml` with 20 permanents and 12
  lands on each of two mats and an attack across, plus a spec that opens it and asserts every
  permanent is on screen at the whole-table view.
- [ ] Run and report exact counts: `npm test`; `cd bridge && mvn test`; build + carousel grep;
  `npm run scenario:up`; `npm run e2e:scenarios`; `npm run e2e:parity`;
  `npx playwright test -c e2e/playwright.config.ts two-browser social arrangement`;
  `npm run scenario:down`; ports free.
- [ ] List what no test or run covered.
- [ ] Commit: `docs: the larger table as built`.
