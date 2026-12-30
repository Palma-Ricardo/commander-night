# E4d — The Flip to 3D Only Implementation Plan

## As built

All eight tasks are done (2026-12-30). The tasks below are kept as they were planned. What was built differs
in places: the framing was frozen at a fourth size, because 1560×720 does not get the compact layout; the
cards of the hidden fan borrow the row's pictures; and the review shots do not load the page again. The
design doc has the list, the known gaps and what was carried on:
`docs/plans/2026-12-28-expanded-client-design.md` §6.4, "E4d — the flip".

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The 3D table is the only table. The 2D world, the renderer switch, the hand-made 2D projection and the touch and portrait-phone code are deleted, and a table that cannot start says so instead of falling back.

**Architecture:** `World3D` stays behind the `WorldRenderer` interface (kept for test fakes). `camera/camera.ts` stays as the preset framing, but projects through `camera/pose.ts`. Startup always loads the 3D chunks (lazily, starting at app load) and `mount` resolves to a result: ready, or failed with a cause that the React chrome shows as a small panel with a reload button. Tests move onto a real `World3D` before the 2D world is deleted, so no oracle is lost.

**Tech Stack:** TypeScript, PixiJS v8, `@pixi/3d` 0.2.1 (exact pin), React chrome, Vitest, Playwright.

**Spec:** `docs/plans/2026-12-28-expanded-client-design.md` §6 (E4), the E4d paragraphs and both "carried" lists under "E4c as built". Code map with checked line references: `.superpowers/research/e4d-map.md` (gitignored; **read the sections your task names before you start**). Rulings: `.superpowers/research/e4c-e4d-rulings.md`, section E4d. What E4c left: `.superpowers/research/e4c-ledger.md`.

## Global Constraints

**Rulings (binding)**
1. 3D is the only renderer. No `?renderer=`, no `NIGHT_RENDERER`, no `RendererKind`, no `*:3d` npm scripts.
2. When the table cannot start, the page shows a DOM message that names the cause, with a reload button; the React chrome stays mounted and usable. Three causes, one sentence each: `download` ("Couldn't download the 3D table. Reloading usually fixes this."), `unsupported` ("This browser can't draw the table: it needs WebGL 2 or WebGPU."), `start` ("The table couldn't start."). Button label: "Reload". The console gets one warning that starts with `[3d]`.
3. The 3D chunks stay lazy (not in the entry chunk); all of their imports start at app load.
4. Deleted: `World2D`; the hand-made projection (`warp`, `unwarp`, `PERSP_D`, `worldToScreen`, `screenToWorld`, `depthScaleAt`), only after Task 3 has frozen its numbers; `camera3d.ts`; the renderer switch; touch and portrait-phone code, tests, specs and the `touch` entry in `.github/workflows/full.yml`.
5. Kept though they look deletable: `camera/camera.ts` (preset framing), the compact layout (`COMPACT_QUERY`, `isCompactViewport`, the compact constants), `InspectSheet` (right-click), `CardView2D` and both texture caches (screen sprites need the plain one), `FurnitureLabels` (minus its `project`), `WorldRenderer.offersHand`, `sharpening`, `loading`, the `press` record's use by Quick Tap, `index.html`.
6. `pose === undefined` means "the camera is at a preset", not "2D". Every such branch stays (map §2).
7. A pen or finger on a desktop acts as a mouse with no right button. Two pointer guards stay so hover does not stick after one: `TableScene.ts:490` (forget the pointer when a non-mouse lifts) and `:2745–2748` (no hover for non-mouse).
8. The core harness field `renderer: '2d' | '3d'` becomes `table: 'loading' | 'ready' | 'failed'`; live helpers fail at once on `'failed'`.
9. No live spec for the failure message: unit tests by cause, plus a manual check listed in the PR.
10. Left out on purpose: merging `lift` into `height`; pointer ids at a drag's end; `aimCamera` moving off `camera3d`'s `lookAt` unless it falls out trivially when `camera3d.ts` goes; changing texture cache caps; context-loss handling.

**Engine and code**
- Nothing changes in `bridge/` or `docs/protocol/`.
- `@pixi/3d` stays at exactly `0.2.1`; only types are imported from it outside `render/world3d/`. Never guess an API name: check the typings in `node_modules/@pixi/3d`.
- `camera/`, `layout/` and `scene/look.ts` import nothing from Pixi (types included, after Task 7).
- `table/vite.config.ts` keeps `resolve.dedupe`. After a build: `grep -c carousel table/dist/assets/index-*.js` ≥ 1, `World3D` is its own chunk, lazy 3D JavaScript is under 400 KB gzipped.
- Tests are deterministic: explicit `dt`, fake clocks, no GPU, no sleeps, no retries. Nothing asserts on a shuffle or an AI's choice.
- A re-pointed test must assert as much as it did. Never loosen an assertion to make it pass: if the expected value changes, the report says the old value, the new one and why. Exact equality that breaks by rounding becomes `toBeCloseTo` with a tolerance of 1e-6 or tighter.
- A test that compared `World3D` with `World2D` must not end up comparing `World3D` with the function `World3D` itself calls. Compare where a mesh lands through the `View3D` camera with `project(poseOf(preset, viewport), viewport, point)`, or use frozen numbers.
- `npm test` is green after every task. Every task's report gives the counts before and after, and explains each removed test.
- American English. Commits end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

**Pixel guard.** The byte-identical 2D shots end here. Task 2 takes 3D reference shots (`cd table && npm run shoot -- --renderer 3d` at the three usual sizes, plus the parity scenario's shots if the stack is up) into the task workspace; Tasks 5 and 6 compare theirs against them and report any differing pixel with a picture.

## Review Focus

1. **A stale tab after a deploy** asks for a chunk hash that is gone: the user must see the `download` message and Reload, not a blank felt. (Task 4: a rejected import gives `failed: download`.)
2. **A failed start must leave nothing behind**: no canvas in the host, no ticker, no listeners, and a scene destroyed while loading shows no message. (Task 4: teardown tests.)
3. **Quick Tap after touch removal**: a press that began before Q went down is still swallowed, on cards that start no drag too. (Task 1: existing Quick Tap tests stay, one added if none covers a non-draggable card.)
4. **Framing drift** when the projection moves to `pose.ts`: felt corners and center for the table view and four seats at 1920×1080, 1280×720 and one compact size stay within 1e-6. (Task 3 freezes, Task 6 keeps.)
5. **The commander drag**: lifted from the command zone, pinned over the felt, dropped on the stack or back, after `deep` branches collapse. (Task 5: the existing seam tests run on a real `World3D`.)

---

### Task 1: Remove touch and portrait-phone code

Map §5 and the touch rows of §3. Still 2D by default after this task.

**Files:**
- Delete: `table/src/scene/gesture.ts`, `table/test/gesture.test.ts`, `e2e/touch.spec.ts`, `e2e/touch.ts`, `e2e/scenarios/touch-cast.spec.ts`, `scenarios/touch-cast.yaml`
- Modify: `table/src/scene/TableScene.ts` (map §5 table), `table/src/chrome/compact.ts` (`PORTRAIT_PHONE_QUERY`), `table/src/chrome/GameOverlay.tsx` (`RotateHint`), `table/src/styles.css` (portrait inspect sheet, rotate hint; the compact block stays), `table/test/helpers.ts` (`PORTRAIT_PHONES` goes; rename the landscape phone sizes to small-window sizes), touch cases in `hand-drag-scene`, `move-drag-scene`, `world-hand-scene`, `free-camera-scene`, `camera.test.ts` (portrait block), `.github/workflows/full.yml:108` (drop `touch`), comments in `InspectSheet.tsx`, `DistributePanel.tsx`

**Interfaces:**
- Produces: `press` reduced to what Quick Tap and move-drag need (a live-press marker and its key, cleared where it is cleared today); no `press.touch`.

- [ ] **Step 1:** Add (or point to) a test that a press begun before Q is swallowed on a card that starts no drag; run it green on the current code.
- [ ] **Step 2:** Delete the touch paths per map §5: `updatePress`, `scrollRow`, tap-opens-inspect, long press. The three `press?.touch === false` gates become unconditional. Keep the two guards of ruling 7 as `pointerType !== 'mouse'` checks. A bare click on a castable hand card still does nothing.
- [ ] **Step 3:** Delete touch tests, except any that also guards a mouse rule: keep that part with a mouse pointer. The E4c test "a touch or pen wobble on a fan card does not cast" stays, as a pen is still possible on a desktop; if the guard it tests no longer exists because the path it protected is gone, say so and delete both.
- [ ] **Step 4:** Remove the portrait code and CSS, the specs, the scenario and the CI matrix entry.
- [ ] **Step 5:** `npm test`; `cd table && npm run build` and the carousel grep; `npx tsc --noEmit` in `table` and `e2e`. Commit.

### Task 2: The scene harness mounts a real World3D

Map §4 "Scene harness". Tests only; no source change.

**Files:**
- Modify: `table/test/scene-harness.ts` (default world is a `World3D` from one shared recipe, exported as `world3d(width, height)`; `settle` ticks the world too), the seven files that carry their own copy of the recipe (use the shared one), and the 13 files that relied on the 2D default: `placard`, `furniture-state`, `stack-hidden`, `stack-ability`, `pings`, `move-drag-scene`, `hand-drag-scene`, plus the 11 "2D stays as it was" cases listed in the map.

**Interfaces:**
- Produces: `mountScene(options)` whose default is 3D; `world3d(width, height)`; a `FurnitureModel` recorder for tests that read placards and labels (they must not read `World3D` private fields either).
- An explicit `renderer: '2d'` / `World2D` may remain only in files Task 3 owns (`world3d-effects`, `facing`, the oracle tests) and in `world2d.test.ts`, `scene-teardown`, `renderer-switch`.

- [ ] **Step 1:** Take the 3D reference shots (Global Constraints, "Pixel guard") into the task workspace.
- [ ] **Step 2:** Flip the harness default. Expect about 53 failures in 13 files; list them in the report.
- [ ] **Step 3:** Delete or trim the 11 "2D stays as it was" cases (keep the 3D row of mixed tests).
- [ ] **Step 4:** Re-point the 42 per the map's table. `stack-hidden`: read the mirror or the actor's `screen` rect; two cases change meaning in 3D (arrows are drawn, and panels do anchor, while the pile is hidden): rewrite them to assert what 3D does and name both in the report.
- [ ] **Step 5:** `npm test` green. Commit.

### Task 3: Re-point the oracles and freeze the framing

Map §4 "World2D as an oracle" and "Not caught by the flip run".

**Files:**
- Modify: `table/test/world3d-cards.test.ts`, `world3d-surfaces.test.ts`, `world3d-room.test.ts`, `world-pick.test.ts`, `world3d-effects.test.ts` (rewrite over a real `World3D`), `facing.test.ts`, `pose.test.ts`, `director.test.ts`, `placard.test.ts`, `pings.test.ts`, `camera3d.test.ts` (keep axes, eye distance and fovY as frozen numbers; they move to `pose.test.ts`)
- Create: `table/test/framing.test.ts`

**Interfaces:**
- Produces: `framing.test.ts` with frozen screen positions of the four felt corners and the center, for `TABLE_VIEW` and the four seat views, at 1920×1080, 1280×720 and one compact size (60 points per size), generated once from today's `worldToScreen` and written as literals, asserted today through `worldToScreen` with `toBeCloseTo(…, 6)`. Task 6 re-points the assertion to `project(poseOf(...))` without touching the literals.
- After this task no test outside `world2d.test.ts`, `scene-teardown.test.ts` and `renderer-switch.test.ts` imports `World2D` or the six projection functions, except `framing.test.ts` and `camera.test.ts`.

- [ ] **Step 1:** Write `framing.test.ts`; run green.
- [ ] **Step 2:** Cards, surfaces, room: replace the World2D comparison with mesh-through-camera against `project(poseOf(preset, viewport), viewport, corner)`.
- [ ] **Step 3:** `world-pick`: move the World2D pick block onto `World3D`; delete the case that only World2D can have.
- [ ] **Step 4:** Rewrite `world3d-effects` on a real `World3D` (a stack card is in space `'world'` there). Keep every scenario: entry, resolve, commander seam, far seats, corners.
- [ ] **Step 5:** `facing`: keep the 3D half. `npm test` green. Commit.

### Task 4: Startup — always 3D, a failure the user can see, live tooling

Map §1, §6. The live tier works again only at the end of this task, so it is one task.

**Files:**
- Modify: `table/src/render/world3d/load.ts`, `table/src/app.ts`, `table/src/chrome/TableCanvas.tsx`, `table/src/scene/TableScene.ts` (`mount`), `table/src/styles.css`, `packages/core/src/harness.ts`, `table/test/scene-teardown.test.ts`, `table/test/renderer-switch.test.ts` (rename to `table-start.test.ts`), `table/test/scene-harness.ts` (if `mountScene` passed `renderer`), `e2e/target.ts`, `e2e/driver.ts`, `e2e/chrome.ts`, `e2e/scenario.ts`, `e2e/playwright.config.ts`, `e2e/parity/parity-shots.spec.ts` (only what stops compiling), `package.json`, `e2e/package.json`, `table/scripts/shoot.mjs`
- Create: `table/src/chrome/TableFailed.tsx`

**Interfaces:**
- Produces, in `load.ts`:
  - `type StartFailure = 'download' | 'unsupported' | 'start'`
  - `preload3d(): Promise<Modules3d>` — starts all six imports at once; called from `app.ts` at load with a handler attached at once; `startWorld3D` awaits the same promise. `@pixi/3d` still resolves before `Application.init`.
  - `startApp(options): Promise<Application>` with no plain retry; `startWorld3D(...)` returns `World3D | { failed: StartFailure }`.
  - Map of failure points to causes: F1, F2, F5 → `download`; F3, F4 → `unsupported` (decide F2 vs F3 by `canDraw3d`); F6, F7, F8 → `start`.
- `TableScene.mount(parent, resolver): Promise<{ ok: true } | { ok: false; cause: StartFailure }>`. On failure it tears itself down (`destroy()`; the canvas leaves the host) before resolving. A scene whose `gone()` is true resolves without a message. `mount` never rejects.
- `TableFailed({ cause })`: a panel above `.table-screen` and below the toaster, styled from `.fatal-screen`, with the sentence of ruling 2 and a `Reload` button that calls `location.reload()`. The lobby and home behind it stay usable.
- Core harness: `table: 'loading' | 'ready' | 'failed'` replaces `renderer`. `e2e/driver.ts` `waitForBoard` waits for `'ready'` and throws on `'failed'`; `useRenderer` and `RENDERER` go; WebGL 2 launch flags are unconditional. `IMAGE_NOISE` keeps letting `[3d]` lines through.
- `shoot.mjs`: `--renderer` goes, `--pose` stands alone.

- [ ] **Step 1:** Failing unit tests (`table-start.test.ts`, `scene-teardown.test.ts`): each failure point gives its cause; after a failure the host has no canvas and nothing ticks; a scene destroyed while loading reports nothing; a rejected preload before mount is handled (no unhandled rejection); `mount` resolves `{ ok: true }` with a WebGL 2 fake. `scene-teardown`'s `setup` gets the WebGL 2 fake by default.
- [ ] **Step 2:** Implement `load.ts`, `mount`, `app.ts`, `TableCanvas` + `TableFailed`. The `World2D` fallback line goes; `World2D.ts` itself stays for Task 5.
- [ ] **Step 3:** A component test for `TableFailed` per cause (text, button), in the style of the existing chrome tests.
- [ ] **Step 4:** Harness field and e2e helpers; npm scripts (`e2e:scenarios:3d`, `scenarios:3d` go); `shoot.mjs`.
- [ ] **Step 5:** `npm test`; build; carousel grep; confirm in the build output that `World3D` is its own chunk and the entry chunk does not contain `@pixi/3d`. Then the live tier: `npm run scenario:up`, `npm run e2e:scenarios`, `npm run scenario:down`; report counts and time. Check by hand in the dev server that blocking a chunk (for example an import that throws under a temporary local edit, reverted) shows the message at home and in a game; put a screenshot in the workspace. Commit.

### Task 5: Delete World2D and every renderer branch

Map §2, §3.

**Files:**
- Delete: `table/src/render/world/World2D.ts`, `table/test/world2d.test.ts`
- Modify: `table/src/render/world/WorldRenderer.ts` (`deep` goes), `table/src/scene/TableScene.ts` (every row of map §2's table; `renderer` field goes), `table/src/scene/Director.ts` (`placardsSlide`), `table/src/scene/keys.ts` and `table/src/layout/world.ts` (`faced` parameter goes; turned is the only behavior), `table/src/render/Effects.ts` (`faced`), `table/src/render/world/card-order.ts` (`pick`, `feltQuad` if only World2D called them), comments named in map §2, tests that pass `faced`, `deep`, `placardsSlide` or `renderer`.

**Interfaces:**
- Produces: `WorldRenderer` without `deep`; `layoutKeyed`, `layoutWorld` without `faced`; `Director` options without `placardsSlide`; `Effects` without `faced`. No `renderer === '3d'`, `renderer !== '3d'` or `.deep` anywhere under `table/src`.

- [ ] **Step 1:** Collapse the "mechanical" rows. Then the three "care" rows: `mount` (already done in Task 4), `raiseOnFelt` (`:2264–2266`) and `updateDrag`'s commander pin (`:2278–2294`): the commander seam tests from Task 3 must pass unchanged.
- [ ] **Step 2:** Delete `World2D` and its test. `layoutWorld` tests that omitted `faced` now see turned attachments: update expected values and list them in the report.
- [ ] **Step 3:** `grep -rn "World2D\|\.deep\b\|renderer === \|renderer !== \|RendererKind\|placardsSlide" table/src table/test e2e packages` returns nothing (comments included).
- [ ] **Step 4:** `npm test`; build + greps; shots compared with Task 2's references (Pixel guard). Commit.

### Task 6: Cut the hand-made projection

Map §3 "`camera/camera.ts`: verdict", steps 2–5.

**Files:**
- Delete: `table/src/render/world3d/camera3d.ts`, `table/test/camera3d.test.ts` (what Task 3 left)
- Modify: `table/src/camera/camera.ts` (`warpedBounds`, `rectVisible` use `project(poseOf(...))`; `warp`, `unwarp`, `PERSP_D`, `worldToScreen`, `screenToWorld`, `depthScaleAt` go), `table/src/camera/pose.ts` (`tableToWorld3d` moves here; the one eye distance), `table/src/render/world3d/World3D.ts:252–268` (`toScreen`, `scaleAt`, `toWorld` always through a pose; `presetScaleAt` through `poseOf(preset)`, **never** the live pose), `table/src/scene/FurnitureLabels.ts` (`project` and its import), `table/src/scene/interaction.ts` (`screenAnchor`) and `table/test/interaction.test.ts`, `table/test/camera.test.ts`, `table/test/framing.test.ts` (assert through `project(poseOf(...))`; literals untouched)

**Interfaces:**
- Consumes: the frozen literals of Task 3.
- Produces: one projection (`pose.ts`). `warp`'s replacement, from the map: `project(poseOf({ x: 0, y: 0, scale: 1, tilt }, U), U, { x, y: 0, z })` with `U = { w: 1, h: 1 }`.

- [ ] **Step 1:** Add a test that `presetScaleAt` returns the preset's value while a free pose is live (it caps text resolution); green today.
- [ ] **Step 2:** Swap `warpedBounds` and `rectVisible`; `npm test` (all green expected).
- [ ] **Step 3:** Swap `World3D`'s four functions; exact-equality tests that break by rounding get `toBeCloseTo` at 1e-6 or tighter, each listed in the report.
- [ ] **Step 4:** Delete the six functions, `camera3d.ts`, `screenAnchor`, `FurnitureLabels.project`. `aimCamera` keeps working (move the few lines it needs; do not redesign it).
- [ ] **Step 5:** `npm test`; build + greps; shots compared with Task 2's references; live `e2e:scenarios` once. Commit.

### Task 7: Carried minors

Map §8.

**Files:**
- Modify: `table/src/scene/TableScene.ts` (`placeInFan` and its callers), `table/src/layout/types.ts`, `table/src/render/card-pose.ts`, `table/src/camera/stance.ts`, `table/src/scene/Director.ts:371` (`keepVisible` uses the same inset as `:249–250`), tests beside each

**Interfaces:**
- Produces: hand mirrors exist and ask for their (mipmapped) texture only while `fanFade > 0 || fanFadeTarget() === 1`; `CardLayer` declared in `layout/types.ts` and re-exported from `card-pose.ts`; no type import from `render/` or `pixi.js` in `layout/` or `camera/`.

- [ ] **Step 1:** Failing test: with the camera at a preset for a whole game step, no hand card asks the world cache for a portrait and `texturesInUse` holds none for the fan; freeing the camera asks for them, and a fan card whose picture is not ready borrows the row's (the lending from E4c), never a text frame.
- [ ] **Step 2:** Implement; the fade, pick and `world` rect behavior of the fan is unchanged (existing `world-hand-scene` tests pass as they are).
- [ ] **Step 3:** `CardLayer` move; `keepVisible` inset with a test at the layout E4c's ledger names (own seat, log open, stack occupied, mirror hidden).
- [ ] **Step 4:** `npm test`; build. Commit.

### Task 8: Review shots, CI, the full live run, docs

Map §6, §7.

**Files:**
- Modify: `e2e/parity/parity-shots.spec.ts` (one renderer: `shootPair` → one shot; artifacts `e4-review-*` for the former `e4a-parity-*`, `e4b-*` and `e4c-*` names kept), `scenarios/parity.yaml` (comments), `e2e/scenarios/free-camera.spec.ts` and `hand-stack.spec.ts` (comments; `frame`/`dragTo` use a helper exported from `driver.ts`, which `dragActor` also uses), `.github/workflows/full.yml` (`scenarios` timeout 30 → 60; `e2e` timeout 90 → 150), `CLAUDE.md`, `docs/plans/2026-12-28-expanded-client-design.md` (E4d as built; dated notes where it describes the switch, the 2D world or the fallback; do not rewrite history), `docs/plans/2026-07-21-table-client-design.md` (one pointer line), `docs/plans/2026-11-14-mobile.md` (superseded note), this plan ("As built" at the top)

- [ ] **Step 1:** Parity spec to single-renderer review shots; run `npm run e2e:parity` on the scenario stack.
- [ ] **Step 2:** Full run on the final code, nothing skipped, no retries: `npm test`; build + greps + chunk and size check (report gzipped sizes of the entry chunk and the lazy 3D chunks); on the scenario stack `e2e:scenarios` and `e2e:parity`; on the plain stack (`npm run stack:start`) `two-browser`, `social`, `arrangement`, and `autoplayer` and `resilience` if they finish within 60 minutes each (report their times; they have never run in 3D). Stop the stacks; ports 17171, 5273, 8787, 8484 free.
- [ ] **Step 3:** CI timeouts, set from the measured times with the map's ratio; say in the report that no CI job has drawn 3D before.
- [ ] **Step 4:** Docs. `CLAUDE.md`: commands without the 3D variants and `?renderer=3d`; the free camera and stack lines stay, without "3D only". Design doc "E4d as built": what was deleted, what was kept and why, the failure message, known gaps (context loss, late WebGPU shader errors, first-frame check covers only felt and room, double portrait memory and what Task 7 saved), and the list for Ricardo: Firefox (canvas-built textures swap red and blue there), integrated graphics at 60 fps, a blocked chunk showing the message, a pen or touch screen on a desktop.
- [ ] **Step 5:** Commit. Report to `task-8-report.md`.
