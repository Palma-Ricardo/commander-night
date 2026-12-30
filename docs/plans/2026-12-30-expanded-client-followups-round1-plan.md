# Expanded client follow-ups, Round 1: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to
> implement this plan task by task.

**Goal:** The tweaks and bugs Ricardo found in the browser check, on the table as it is today.

**Architecture:** Client changes in `table/` and one in `packages/core`; one bridge change that
answers an XMage ask without showing a prompt. No protocol change.

**Tech stack:** TypeScript, PixiJS 8.24 + `@pixi/3d`, vitest, Playwright; Java 25 bridge.

**Spec:** `docs/plans/2026-12-30-expanded-client-followups.md` (Round 1). Code map with file and
line references: `.superpowers/research/followups-map.md` (read the section for your task).

## Global constraints

- American English. Comments say what the code does and why, in the style of the file.
- Tests are deterministic: fake clocks, no real timers, no chance. A chance-dependent check is a
  reported coverage goal, never an assertion.
- Every behavior change starts with a failing test.
- No protocol change: nothing under `docs/protocol/`. No bridge change except Task 2.
- Bridge: exactly one positional answer per XMage ask, sent through `XmageAnswers`; never raw
  `session.sendPlayer*`. One owning executor per piece of mutable state.
- `table/vite.config.ts` keeps `resolve.dedupe: ['react', 'react-dom']`. After a build,
  `grep -c carousel table/dist/assets/index-*.js` is at least 1.
- Only types may be imported from `@pixi/3d` in the main bundle; the library stays in its chunk.
- Tuning numbers live in `table/src/tuning.ts` or next to their neighbors, named, with the value
  in one place. Tests import the constant unless the value itself is the requirement.
- Scope: what the task says. No refactors beyond what the change needs. Dead code the change
  leaves behind is deleted in the same task.
- Per task: `npm test` passes (core and table); Task 2 also `cd bridge && mvn test`.
- Do not push. Do not start or stop the local stack unless the task says to; if you start it, stop
  it (`npm run stack:stop` / `scenario:down`) and say so.

## Review focus

1. A far player's turn with combat and targeted spells: the camera must not turn at all between
   the turn's start and end (Task 4), while still showing what the pull-back was for.
2. Orbit with a free pose taken from a preset (non-zero `viewOffset`) and with the view ray above
   the horizon: no jump on the first mouse move, no NaN (Task 3).
3. An auto-answer after a skip: neither new auto-answerer may answer an ask that was skipped or
   answer one ask twice (Tasks 1, 2).
4. The counters pip on a tapped card, a far seat's card and an attachment: the click lands on the
   pip where it is drawn, and never answers a prompt or taps for mana (Task 6).
5. A model that fails to load: the room and the own-geometry table still draw (Task 7).

---

### Task 1: The client orders triggers itself (B4)

**Files:** create `packages/core/src/state/autotrigger.ts`, `packages/core/test/autotrigger.test.ts`;
modify `packages/core/src/index.ts` (export), `table/src/app.ts` (wire next to
`wireAutoReplacement`).

**Produces:** `wireAutoTriggerOrder(deps)` with the same dependency shape and guards as
`wireAutoReplacement` in `autoreplace.ts`.

- Answers a prompt with `kind === 'chooseTargets'` whose `message` starts with
  `'Pick triggered ability'`, with `{ type: 'object', objectId: candidates[0] }`.
- Only when the setting `autoOrderTriggers` is on, Full Control is off, `syncMode === 'live'`,
  nothing is in flight, the ask was not skipped (`isSkippedAsk`), and that prompt id has not been
  answered by it before. No candidates: leaves it.
- Tests (model: `autoreplace.test.ts`): answers the first candidate; answers a second, new prompt
  again; leaves it with the setting off, under Full Control, when skipped, when not live, when in
  flight; answers one prompt id once; ignores a `chooseTargets` with another message.
- Commit: `core: order triggered abilities for a seat that asked for it`.

### Task 2: The bridge casts when "cast" is the only choice (B6)

**Files:** modify `bridge/src/main/java/night/bridge/game/SeatPump.java` (near :768); test in the
existing SeatPump test class (find the one that covers ability pickers).

- When an ability picker has exactly one choice, its message starts with
  `Choose spell or ability to play`, and the choice's text (after XMage's `1. ` prefix) starts with
  `Cast `, the bridge answers with that choice's id through `XmageAnswers` and shows no prompt.
- Any other picker is shown as today: one non-cast choice (a sacrifice ability's only
  confirmation), two or more choices.
- The answer counts as the one answer for that ask: nothing else may answer it (check how a
  prompt's answer is recorded and do the same bookkeeping, so the FSM does not wait on a prompt
  the client never saw).
- Tests: one cast choice is answered and no prompt goes out; one non-cast choice is shown; two
  choices are shown.
- Also add a scenario board `scenarios/stonecoil.yaml` (Stonecoil Serpent in hand, enough lands)
  and a spec in `e2e/scenarios/` that casts it and asserts no `chooseAbility` prompt appears
  before the X prompt. Run it (`npm run scenario:up`, the one spec, `npm run scenario:down`).
- Commit: `bridge: cast at once when casting is the picker's only choice`.

### Task 3: Free camera: orbit, faster, settling (A1, A2, B1)

**Files:** `table/src/scene/look.ts`, `table/src/camera/pose.ts` (a pivot helper if needed),
`table/src/scene/TableScene.ts` (glue only), `table/src/tuning.ts`; tests `table/test/look.test.ts`,
`free-camera-scene.test.ts`, `world-pick.test.ts` or the free-camera scene test for B1;
`e2e/scenarios/free-camera.spec.ts`.

- **Orbit.** Mouse movement rotates the eye about a pivot, keeping the eye's distance to it.
  The pivot is where the ray through the view's center (honor `viewOffset`) meets the table's
  top plane (y = 0), pulled in to the table rectangle grown by `ORBIT_MARGIN = 150` on each side.
  If the ray does not meet the plane ahead of the eye (at or above the horizon), use the point on
  the plane straight ahead at the eye's ground distance of `ORBIT_FALLBACK = 1500`, pulled in the
  same way. The pivot is fixed when the look starts moving and kept until the button is released.
- Signs stay: moving the mouse left turns the view the same way it does today, and so for up and
  down. Pitch limits stay (`LOOK_PITCH_MIN/MAX`); at a limit the eye stops moving in that axis.
  The eye stays inside `EYE_BOUNDS`: when the clamp would move it, the eye slides along the bounds
  and still looks at the pivot.
- The first mouse move does not jump the view: yaw and pitch start from the current pose.
- **Speed.** `LOOK_PAN_PER_S` 1200 → 2000.
- **Settling.** WASD drives a velocity: it reaches full speed in `PAN_RISE_MS = 90`, and after
  the keys are released it comes to rest with one small overshoot: a damped spring toward the
  stop point, overshoot at most 4% of the speed-distance (`PAN_OVERSHOOT = 0.04`), settled within
  `PAN_SETTLE_MS = 260`. Reduced motion: no ease, no overshoot. Movement while the look is not
  held stops at once as today, except that the settle finishes.
- **B1.** Add a scene test: with the camera free, a left click on bare felt in a present seat's
  quarter pins that seat and ends the free camera; also call `look.spend()` on that path so a
  held right button does not retake it. No behavior beyond that.
- Update the pinned tests and the e2e spec; add an e2e check that a look keeps the pivot's screen
  position within 2 px.
- Commit(s): `table: the free camera orbits what it looks at`, `table: faster movement that
  settles`.

### Task 4: Follow camera: clockwise, and no turning within a turn (A3, A4)

**Files:** `table/src/camera/pose.ts` (`turnBetween`, `blendPose`), `table/src/scene/Director.ts`,
`table/src/camera/controller.ts`; tests `director.test.ts`, `pose.test.ts`,
`free-camera-scene.test.ts`, `held-card-scene.test.ts`; e2e `hand-stack.spec.ts`,
`free-camera.spec.ts`.

- **Clockwise.** A swing between sides (a turn of more than π/2) always goes clockwise as seen
  from above: the sense of today's far-to-near swing. Near to far no longer goes back the way it
  came. Smaller turns keep the short way. A glide from a free pose that turns more than π/2 also
  goes clockwise. Poses at rest keep yaw normalized so tests can compare (`≈ π` either sign).
- **Hold the side.** While the camera follows a far seat's turn, every automatic view is drawn
  from that seat's side: the whole-table view used for combat, for my declaration ask and for the
  pull-back keeps facing π instead of returning to facing 0. So within one far player's turn the
  camera re-frames but never swings. It swings when the turn passes to a seat on the other side,
  and for manual views (keys 1–4, backtick/0, Esc, compass, felt click), which mean what they
  say: backtick is the table from my side.
- An exception that stays: my own combat declaration (I am asked to block) needs my own cards
  readable. *Call: it holds the side too; blockers are chosen from the far side's view of the
  whole table. Report this in the task report so Ricardo can overturn it.*
- Tests: a far turn with combat starting and ending, a stack target outside the frame, and a
  payment prompt: yaw stays at the far facing throughout, the framing changes; turn passes to a
  near seat: one clockwise swing; near to far: clockwise; manual backtick during a far turn:
  swings to my side.
- Commit: `table: the camera turns clockwise, and once per turn`.

### Task 5: The hand: fan always out, row stays, quick hover, cast glow (A6, A7, A8, B2)

**Files:** `table/src/scene/TableScene.ts`, `table/src/tuning.ts`, `table/src/scene/interaction.ts`;
tests `world-hand-scene.test.ts`, `free-camera-scene.test.ts`, `texture-cleanup.test.ts`,
`hover-dwell.test.ts`, `held-card-scene.test.ts`/`hand-drag-scene.test.ts`; e2e
`hand-stack.spec.ts`, `dressing.spec.ts`, `e2e/parity/parity-shots.spec.ts`; `CLAUDE.md` (the two
comment lines about the hand).

- **Fan.** The world fan shows at every view, preset or free (`fanFadeTarget` is 1 whenever I have
  a seat and a hand). It still fades in on the first showing. Its textures are dressed whenever
  it is shown. Where the row and the fan overlap on screen, the row takes the press (already the
  rule; keep the test).
- **Row.** The row no longer fades or stops taking presses while looking: remove `rowFade` and
  what depended on it (`raiseAfterLook`'s wait becomes immediate).
- **Hover.** `HOVER_DWELL_MS` 350 → 60. Tests that subtract 10 keep working; check
  `dressing.spec.ts` still sees no preview right after a card arrives or is pressed.
- **Glow.** While a hand card is dragged in cast mode and letting go would cast it
  (`meansCast && canCast`), its highlight is `HL_CAST = 0xffd166`; otherwise its usual highlight.
  It follows the pointer across the line both ways, on the sprite, the held 3D card and the fan
  mirror, and returns to the usual highlight when the drag ends. Test at the line in both
  directions.
- Commit(s): one per bullet group.

### Task 6: Overlays lie on the card; counters are a pip (A5, A5b)

**Files:** `table/src/render/card-chrome.ts`, `table/src/render/world3d/cards.ts`,
`table/src/render/world3d/surfaces.ts`, `table/src/render/CardView2D.ts`,
`table/src/render/world/WorldRenderer.ts`, `table/src/render/world3d/World3D.ts`,
`table/src/scene/TableScene.ts`, `table/src/chrome/InspectSheet.tsx`,
`packages/core/src/state/card-details.ts` (or a new `counter-notes.ts` beside it); tests
`world3d-cards.test.ts`, `world3d-pose.test.ts`, `world3d-room.test.ts`, `world3d-raster.test.ts`,
`card-pose.test.ts`, `world-pick.test.ts`, a new inspect test; e2e `dressing.spec.ts`.

- **Flat.** P/T and the tap glyph are quads in the card's own plane for every card (the
  `layBadge` path), turning with the card's rotation and facing. P/T at the card's own
  bottom-right corner, the tap glyph centered. Delete the upright path and what only it used.
  Raster flat badges at the fine step labels use, shared by `rasterStep`.
- **Pip.** A card with any counters (count > 0) shows one blue pip (`PIP_BLUE = 0x4aa3ff`,
  diameter 22 texture px, white 2 px ring) centered on its right border, inside the card's
  rectangle so the whole pip is pickable, lying on the card. No text. The counters text plate is
  removed from the table (2D and 3D).
- **Click.** `WorldHit` for a card gains `part?: 'counters'`; `pick` sets it when the point is in
  the pip's rectangle of the topmost card there, computed from the card's pose (rotation +
  facing), for lying and floating cards. A press and release on the same pip opens the inspect
  sheet for that card and does nothing else: no prompt answer, no tap for mana, no drag. The
  cursor is a pointer over a pip. Quick Tap (Q held) and a drag that swallowed the tap win as
  they do for a card tap.
- **Sheet.** The inspect sheet lists the card's counters under the name: one line per kind,
  `N × name`, with a short note for the kinds in a small table (`+1/+1`, `-1/-1`, loyalty,
  defense, charge, shield, stun, finality, and the keyword counters such as flying, trample,
  lifelink, hexproof, indestructible) and no note for others. The table is a pure function
  `counterNote(name): string | undefined` in core, with tests.
- Tests: a tapped card, a far seat's card and a floating card each put P/T in the card's plane
  at the card's own corner; the pip's hit for a near card, a far card (mirrored side) and a
  tapped card; a pip tap during a target prompt for that card opens the sheet and sends nothing;
  the sheet's lines.
- e2e: on the Clockwork Beetle board, click the pip, the sheet shows its counters.
- Commit(s): `table: P/T and the tap mark lie on the card`, `table: one pip for counters, and the
  sheet explains them`.

### Task 7: The room: brighter, a cloth table, a door, lamps, a window (A9–A13)

**Files:** `table/src/render/world3d/room.ts`, `room-models.ts`, `table/public/models/` (+ its
`README.md`); tests `world3d-room.test.ts`, `world3d-models.test.ts`.

- Take `tableCloth.glb`, `doorway.glb`, `lampWall.glb`, `wallWindow.glb` from
  `/home/ricardop/Projects/commander-night/table/public/assets/kenney_furniture-kit.zip`
  (`Models/GLTF format/`): extract the archive into a new empty directory under
  `.superpowers/` and copy the four files, unchanged, to `table/public/models/`. Add them to the
  README's table.
- **Model path.** Placements take a scale per axis (normals corrected) and an origin rule per
  model; `partsOf` applies node transforms; `COLORS` gains `metalDark`, `woodDark`,
  `_defaultMat`, and `glass` (drawn as a lit pane, see window).
- **Table (A13).** `tableCloth.glb` scaled per axis so its top fits the table's body (felt
  rectangle plus rim) and its top surface sits at the body's top, replaces the body and legs once
  it has loaded. Until then, and if it fails, the own-geometry table shows. The felt is unchanged.
  Cloth color: a dark neutral that does not fight the seat colors (`CLOTH = 0x2b2622`); its wood
  as `LEG_WOOD`.
- **Brighter (A9).** `FILL.strength` 0.3 → 0.38 and plaster, wainscot and floor base colors up
  by about 12%. Update the test's cap to the new value.
- **West wall (A10).** A doorway centered on the wall, standing on the floor, with a `lampWall`
  on each side at 1.5 door-widths from the center, at 0.72 of the door's height. Each wall lamp
  glows and adds a small local light to `lightAt` (strength 0.25 of the ceiling lamp, radius
  900), so the wall around the door is lit.
- **East wall (A11).** `wallWindow` centered on the wall at eye height, its glass a lit pane
  (`PANE = 0xbfd4ff`, unlit, as the lamp parts are), with horizontal slat lines baked over it as
  blinds (own geometry: 9 thin boxes across the opening in the frame's wood). The pane adds a
  cool local light to `lightAt` like a wall lamp.
- **South wall (A12).** One `bookcaseClosedWide` with books, centered on the south wall, as the
  north ones are built.
- Tests: each new piece inside the room and against its wall, nothing but the table model inside
  the table's footprint, the eye bounds unchanged, the own table present before the model
  arrives and after a failed load, absent after a successful one.
- Take review shots with `table/scripts/shoot.mjs --pose` toward each wall and of the table from
  a seat, save them under `.superpowers/sdd/<plan>/shots-t7/`, and look at them.
- Commit(s): `table: models with their own scale and transforms`, `table: a cloth table`,
  `table: a brighter room with a door, wall lamps, a window and a third bookcase`.

### Task 8: Docs and the whole-branch checks

- `docs/plans/2026-12-28-expanded-client-design.md`: a short "Follow-ups, Round 1 as built"
  section: what changed against E4b–E4d decisions (upright overlays, fan only when free, row
  fade, shortest-arc swing, table view from my side), the calls made, what is left for
  Ricardo's eye. Tick Round 1's boxes in the follow-ups doc. Fix `CLAUDE.md`'s command comments.
- Run and report: `npm test`; `cd bridge && mvn test`; table build + bundle grep;
  `npm run e2e:scenarios`; `npm run e2e:parity`; `two-browser`, `social`, `arrangement.spec`.
  Stop the stack after.
- Commit: `docs: follow-ups Round 1 as built`.
