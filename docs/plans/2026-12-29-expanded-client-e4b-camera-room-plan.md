# E4b — Free Camera and the Room Implementation Plan

## As built

All eight tasks are done (2026-12-30). The tasks below are kept as they were planned. What was built
differs in places, by Ricardo's decisions during the work and by measurement: there are no plate groups
or upright labels, no spot light, `setLampOn` or shadow quad, far seats are viewed from their own side,
and badges sit at the viewer's corner of a card. The design doc has the list, the known gaps and what was
carried on: `docs/plans/2026-12-28-expanded-client-design.md` §6.4, "E4b — free camera and the room".

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In the 3D table (`?renderer=3d`), holding the right mouse button flies the camera around a dim den that surrounds the table; presets, follow and Esc keep working as today, and the default 2D table does not change.

**Architecture:** A Pixi-free camera pose (`eye`, `yaw`, `pitch`, `fovY`, `viewOffset`) with one `project` / `unproject` pair replaces `camera3d.ts`. The director hands the renderer a `CameraShot { preset, pose? }`; `World2D` reads only the preset, and `World3D` uses the pose when one is set and today's preset math otherwise, so preset views stay bit-identical. A Pixi-free `LookGesture` turns right-button input into poses that the director holds as an override. The room is opaque lit geometry (our own table body, floor, walls, ceiling, plus a few kit models) drawn under the existing blended, unlit felt, cards and labels.

**Tech Stack:** TypeScript, PixiJS v8, `@pixi/3d` 0.2.1 (exact pin), Vitest, Playwright.

**Spec:** `docs/plans/2026-12-28-expanded-client-design.md` §6.4, "E4b — free camera and the room" and "Carried into E4b from E4a's review". Code map with file:line references: `.superpowers/research/e4b-map.md` (gitignored; read it before any task).

## Global Constraints

- The default (2D) table does not change: the three `?demo` screenshots from `cd table && npm run shoot` are byte-identical before and after every task (`cmp`).
- With `?renderer=3d` and no free camera active, preset views are unchanged: every existing unit assertion keeps its meaning and value (`toEqual` / `toBe` against 2D stay exact), and `npm run e2e:scenarios:3d` passes with no assertion changed.
- `@pixi/3d` stays pinned at exactly `0.2.1`. Only types may be imported from it outside the lazy boundary in `table/src/render/world3d/load.ts`. Never guess an API name: check `node_modules/@pixi/3d` typings.
- `table/src/camera/pose.ts` and `table/src/scene/look.ts` import nothing from Pixi.
- Cards, felt, labels and badges stay `FlatMaterial` (unlit), blended, ordered by `renderOrder`; `toneMapping: 'none'` stays; no fog.
- Free camera input is mouse only and 3D only. No pointer lock. W, A, S, D are read by physical key (`KeyW` …) and only while the right button is held; Q and E are not used.
- Units: table units (1 unit ≈ 0.75 mm); `x` = table x, `y` = height above the felt, `z` = table y. Kit models scale by 2800.
- Kit models: only the files used are committed, under `table/public/models/`, with the kit's `License.txt` beside them. The archive is never committed. Models are loaded with `Assets.load('/models/<name>.glb')`, never `?url` imports.
- Tests are deterministic: fake clocks, no timing guesses, no retries; a chance-dependent check is reported, never asserted.
- No wire-protocol change; nothing under `bridge/` changes. `table/vite.config.ts` keeps `resolve.dedupe: ['react', 'react-dom']`. After any build: `grep -c carousel table/dist/assets/index-*.js` ≥ 1.
- American English. Commits end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.
- Lazy 3D JavaScript stays under 400 KB gzipped (183.0 KB before this plan).

## Review Focus

1. **A right-click that does not move still inspects; one that moves never does.** Right-press, travel past the slop and back onto the same card, release: no inspect, no tap, no hover change. Right-hold plus a key or wheel with a still mouse: no inspect. (Task 4)
2. **A key meant for the camera never answers a prompt.** `A` is the all-attack shortcut; while the right button is held it moves the camera and reaches no prompt, and when the button is released mid-press nothing fires. (Task 4)
3. **The game moves on while you look around.** A turn change, combat, or a pull-back while the free camera is on leaves the pose alone; Esc glides to the preset of the seat that is active *now*, not the one that was active when you took over. (Task 4)
4. **What you click is what is drawn, at any pose.** At a yawed and pitched pose, with a card partly behind the eye or off screen, `pick` returns the card whose drawn center is under the pointer; tethers and DOM anchors of a card that is not visible are skipped, not drawn at (0, 0). (Task 3)
5. **A model that fails to load, or a shader that fails to compile, never costs the table.** A missing `.glb` gives one `[3d]` warning and a table without that piece; a failed first render falls back to 2D. Leaving a game and joining another does not reuse freed model data. (Tasks 7, 8)

---

### Task 1: Camera pose math

**Files:**
- Create: `table/src/camera/pose.ts`, `table/test/pose.test.ts`
- Modify: `table/src/render/world3d/camera3d.ts` (becomes a thin re-export or is deleted, its callers re-pointed), `table/test/camera3d.test.ts` (re-pointed; assertions kept)

**Interfaces — Produces:**

```ts
export interface Vec3 { x: number; y: number; z: number }
export interface CameraPose {
  eye: Vec3;
  yaw: number;        // rad; 0 looks toward -z (the far side), positive turns left
  pitch: number;      // rad; -π/2 straight down, 0 level
  fovY: number;       // rad
  viewOffset: Point;  // fractions of the viewport, +x right, +y down
}
export interface Projected extends Point { depth: number; scale: number }   // scale = focal / depth
export const NEAR = 20;
export const FAR = 15000;
export function poseOf(preset: CameraPreset, viewport: Size): CameraPose;
export function basis(pose: CameraPose): { right: Vec3; up: Vec3; forward: Vec3 };
export function project(pose: CameraPose, viewport: Size, p: Vec3): Projected | undefined;   // undefined when depth < NEAR
export function unproject(pose: CameraPose, viewport: Size, screen: Point, height?: number): Point | undefined; // table point at y = height (default 0); undefined at or above the horizon
export function blendPose(a: CameraPose, b: CameraPose, t: number): CameraPose;   // yaw by the short way
export function sameCamera(a: CameraPose, b: CameraPose): boolean;
```

Math: `forward = (-sin ψ·cos θ, sin θ, -cos ψ·cos θ)`, `right = (cos ψ, 0, -sin ψ)`, `up = (sin ψ·sin θ, cos θ, cos ψ·sin θ)`, `focal = (h/2) / tan(fovY/2)`. `poseOf`: `eye = (cx, 1500·cos tilt, cy + 1500·sin tilt)` with `(cx, cy)` the table center, `yaw 0`, `pitch = tilt − π/2`, `fovY` and `viewOffset` exactly as `camera3d()` computes them today.

- [ ] **Step 1: Write the failing tests** in `pose.test.ts`:
  - `poseOf` + `project` equals `worldToScreen` from `camera.ts` for all 5 views × 2 viewports × a 5×5 grid of table points, within `1e-9` px, and `project(...).scale` equals `preset.scale · depthScaleAt(...)` within `1e-12`.
  - `unproject(project(p))` returns `p` within `1e-9` at yaw 0 and at `yaw 0.6, pitch −0.5` with a non-zero `viewOffset`.
  - `project` returns `undefined` for a point behind the eye; `unproject` returns `undefined` for a screen point above the horizon.
  - `unproject(..., height)` returns the point on the plane `y = height`.
  - `blendPose` goes the short way round (`yaw 3.0 → −3.0` at `t = 0.5` is `±π`, not 0) and returns `a` at 0, `b` at 1.
  - `basis` is orthonormal at three poses.
- [ ] **Step 2: Run** `cd table && npx vitest run test/pose.test.ts` — FAIL (module missing).
- [ ] **Step 3: Implement `pose.ts`.** Fold `camera3d.ts` into it; keep `tableToWorld3d` exported from wherever its callers import it.
- [ ] **Step 4: Re-point `camera3d.test.ts`** at `poseOf` / `project`; every assertion keeps its value.
- [ ] **Step 5: Run** `npm test` (core 557, table 785 + new) — PASS. `?demo` shots byte-identical.
- [ ] **Step 6: Commit** `table: a camera pose with one project/unproject pair`.

### Task 2: `CameraShot` through the seam (no behavior change)

**Files:**
- Modify: `table/src/render/world/WorldRenderer.ts`, `World2D.ts`, `table/src/render/world3d/World3D.ts`, `table/src/scene/Director.ts`, `table/src/scene/TableScene.ts`, `packages/core/src/harness.ts`, `e2e/driver.ts`, `table/test/scene-harness.ts` and the tests that call `setCamera` or implement `DirectorSink`

**Interfaces — Produces:**

```ts
// table/src/camera/pose.ts
export interface CameraShot { preset: CameraPreset; pose?: CameraPose }   // pose only while the free camera or its release glide is on
// WorldRenderer
setCamera(shot: CameraShot, viewport: Size): void;
// DirectorSink
frame(dtMs: number, shot: CameraShot): void;
// Director
cameraShot(): CameraShot;        // { preset: this.cameraPreset() } in this task
// harness scene().camera gains optional fields
pose?: { eye: Vec3; yaw: number; pitch: number; fovY: number }; free?: boolean;
```

`World2D` reads `shot.preset` and ignores `pose`. `World3D` stores the shot and, with no pose, behaves exactly as today (same 2D math, same values). `needsPaint` compares `samePreset` and, when either side has a pose, `sameCamera`. `e2e/driver.ts` `placardPoint` stops importing projection math and asks the live scene (`scene().world`-level `toScreen` through the harness) so it works at any pose and in both renderers.

- [ ] **Step 1: Write the failing test** in `table/test/world2d.test.ts`: `setCamera({ preset }, viewport)` gives the same `toScreen` as before, and a shot with a `pose` gives the same result as one without. In `director.test.ts`: the sink receives `{ preset }` with no `pose` on every tick.
- [ ] **Step 2: Run** — FAIL (signature).
- [ ] **Step 3: Change the signatures and call sites** (`TableScene.ts` near lines 543, 653–691, 2047, 2646; see the map §1.1). Widen `scene-harness.ts`'s `world` type from `World2D` to `WorldRenderer`.
- [ ] **Step 4: Run** `npm test` — PASS with every existing assertion unchanged. `?demo` shots byte-identical. `npm run scenario:up`, then `npm run e2e:scenarios` and `npm run e2e:scenarios:3d` — 24/24 each; `npm run scenario:down`.
- [ ] **Step 5: Commit** `table: the camera crosses the seam as a shot`.

### Task 3: `World3D` at any pose

**Files:**
- Modify: `table/src/render/world3d/World3D.ts`, `surfaces.ts`, `cards.ts`, `table/src/render/world/card-order.ts`, `table/src/render/Effects.ts`, `table/src/scene/furniture.ts`, `table/src/scene/TableScene.ts` (bounds callers only)
- Test: `table/test/world3d-pose.test.ts` (new), `world3d-surfaces.test.ts`, `world3d-cards.test.ts`

**Interfaces — Consumes:** Task 1's pose math, Task 2's `CameraShot`.
**Produces:**
- `World3D` with a pose set: `toScreen` / `toWorld` / `scaleAt` from `project` / `unproject`; the camera aimed by quaternion `qY(yaw)·qX(pitch)` (Euler XYZ cannot express yaw then pitch), near/far from `NEAR` / `FAR`, overscan as `fov' = 2·atan(tan(fovY/2)·(h+2·O)/h)` and `viewOffset' = viewOffset·(w/(w+2·O), h/(h+2·O))`.
- `WorldRenderer.cardQuad(key): Quad | undefined` — `undefined` when the card is wholly behind the near plane; `TableScene.screenBounds` callers (tethers, DOM anchors, drag line) skip an undefined quad instead of using a 0×0 box at the origin.
- Picking in table space in `World3D`: `at = toWorld(screen)`; topmost card whose table-space footprint contains `at`; felt test = `at` inside `WORLD`. `World2D` unchanged.
- `scaleAt` returns 0 behind the eye; every divide by it is guarded (`TableScene.reproject`), and `Effects` skips points that do not project.
- Upright tiles (labels, badges) orient by the camera quaternion times their roll, and **slide along the eye ray** until their lowest edge clears the table: `t = (eye.y − ε) / (eye.y + halfH·up.y + halfW·|right.y|)`, `pos = eye + t·(P − eye)`, `size *= t`. Same pixels, correct occlusion.
- Badge screen turn is `rotation + facing + yaw`; the tilt "lean" blend toward the 2D place applies only when no pose is set.
- **Plate groups** (controller call, to be judged by eye in Task 8): a plate's shapes and labels turn as one upright group about the plate's center while a pose is set, so text never runs off its plate at a large yaw. `FurnitureShape` and `LabelSpec` gain `group?: { key: string; pivot: Point }`; screen position = `toScreen(pivot) + (anchor − pivot)·scaleAt(pivot)`. With no pose, today's path is used unchanged. Single labels (pile and hand counts) center on their anchor.

- [ ] **Step 1: Write the failing tests** in `world3d-pose.test.ts` (node, `new World3D(fakeTextures, () => new View3D({width, height}))` as the existing world3d tests do):
  - at `yaw 0.6, pitch −0.5`, `world.toScreen(p)` equals `view3d.worldToScreen(tableToWorld3d(p))` within 0.01 px for a grid of points;
  - for each of six cards (one tapped, one turned far-seat card, one attachment), `pick(view3d.worldToScreen(center))` returns that card's key;
  - with the eye moved so one card is behind it, `cardQuad` of that card is `undefined`, `pick` at any point never returns it, and `scaleAt` of its center is 0;
  - a label tile's lowest corner has `y ≥ ε` at three poses, and its projected center and pixel size equal the unslid ones within 0.01 px;
  - a badge on a tapped far card at `yaw π/2` sits at the card's own corner in screen space (computed from `project`);
  - a nameplate's name label at `yaw π` stays inside the plate's projected quad.
  - Existing preset assertions in `world3d-surfaces.test.ts` and `world3d-cards.test.ts` still pass untouched.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** Keep the no-pose path byte-for-byte as it is.
- [ ] **Step 4: Verify by eye.** Add a `--pose x,y,z,yaw,pitch` flag to `table/scripts/shoot.mjs` (3D only; sets the pose through a harness hook). Take `e2e/artifacts/e4b-pose-<name>-3d.png` at yaw 0 / 45° / 90° / 180° and at pitch −20°; read each; nothing is cut by the table plane, text is on its plate, badges are on their cards.
- [ ] **Step 5: Run** `npm test`, build + carousel grep, `?demo` shots byte-identical, `npm run e2e:scenarios:3d` 24/24.
- [ ] **Step 6: Commit** `table: the 3D world draws and picks at any camera pose`.

### Task 4: The look gesture, the director's free pose, and the clamp

**Files:**
- Create: `table/src/scene/look.ts`, `table/src/render/world3d/room-bounds.ts` (numbers only, no Pixi), `table/test/look.test.ts`, `table/test/free-camera-scene.test.ts`
- Modify: `table/src/scene/Director.ts`, `TableScene.ts`, `table/src/chrome/shortcuts.ts`, `table/src/chrome/camera-store.ts`, `table/src/chrome/GameOverlay.tsx` (the camera badge), `table/test/director.test.ts`, `shortcuts.test.ts`

**Interfaces — Produces:**

```ts
// room-bounds.ts
export interface RoomBounds { minX: number; maxX: number; minY: number; maxY: number; minZ: number; maxZ: number }
export const ROOM = { floorY: -1000, ceilingY: 2612, minX: -2942, maxX: 5458, minZ: -3382, maxZ: 5018 } as const;
export const EYE_BOUNDS: RoomBounds = { minX: -2742, maxX: 5258, minY: 80, maxY: 1850, minZ: -3182, maxZ: 4818 };
export function clampEye(eye: Vec3, bounds: RoomBounds): Vec3;

// look.ts
export const LOOK_SLOP_PX = DRAG_SLOP_PX;      // 6
export const LOOK_RAD_PER_PX = 0.004;
export const LOOK_PAN_PER_S = 1200;
export const LOOK_WHEEL_STEP = 120;            // dolly along forward; fov unchanged
export const LOOK_PITCH_MIN = -89 * Math.PI / 180;
export const LOOK_PITCH_MAX = 45 * Math.PI / 180;
export class LookGesture {
  press(p: Point): void;                        // right button went down on the canvas
  move(p: Point, buttons: number): void;        // ends itself when (buttons & 2) === 0
  key(code: string, down: boolean): boolean;    // KeyW / KeyA / KeyS / KeyD; true = swallowed
  wheel(deltaY: number): boolean;               // true = swallowed
  end(): void;
  readonly held: boolean;
  readonly moved: boolean;                      // past the slop, or any swallowed key or wheel
  step(dtMs: number, pose: CameraPose, bounds: RoomBounds): CameraPose | undefined;   // undefined: nothing changed
}

// Director
lookFrom(): CameraPose;                 // the pose on screen now (preset or free), so a take-over never jumps
setFreePose(pose: CameraPose): void;
isFree(): boolean;
cameraShot(): CameraShot;               // now carries pose while free or gliding back
```

Rules:
- Presets keep being retargeted underneath (follow, combat, pull-back, gutters) without showing. `keepVisible` pull-back does not override a free pose.
- `releaseCamera` / `focusSeat` / `showTable` end the free pose with a glide of `CAMERA_MANUAL_MS` (260): `blendPose(from, poseOf(cameraPreset()), ease(t))`, blending toward the *live* preset each frame. Reduced motion: cut.
- While free: `isFollowing()` is false (the Esc badge shows), `cameraView()` is the table (nobody is dimmed), and the camera store carries `free: true`; the badge reads "Free camera" with the existing "Follow · Esc" affordance.
- Esc needs no new rule: camera release is already last in `shortcuts.ts`.
- Scene glue, as private methods the listeners call (so tests can call them without `mount`), all behind the 3D world: right press starts the gesture (mouse only); `step` runs each frame before the director ticks and feeds `setFreePose`; both `rightclick` handlers return early when `look.moved` (Pixi fires `rightclick` before the scene's own pointerup, so "moved" is recorded during the move); the gesture is cleared on pointerup, cancel and blur; `handleWheel` asks `look.wheel` first; `createKeyHandlers().keydown` asks the active scene's `lookKey` after the text-input check and before any shortcut; no hover raise or preview while `moved`; cursor `grabbing`; `contextmenu` is prevented on `window` (capture) while held and for the release; the canvas takes pointer capture once moved; a focused chat input is blurred when a look starts.

**Seat views from the seat's side (Ricardo, 2026-12-29).** In the 3D world, a view of a far seat — the follow camera on a far player's turn, or a manual seat focus — is taken from that seat's side of the table, so their cards and plates read upright. The whole-table view and near seats keep today's presets.

```ts
// table/src/camera/pose.ts
export function seatPose(preset: CameraPreset, viewport: Size, facing: number): CameraPose;
// facing 0 → poseOf(preset, viewport). facing π → the same shot turned half a turn about the vertical
// axis through the table center: eye mirrored through the center in x and z, yaw + π, same pitch, fovY,
// and viewOffset (so the seat's mat lands where a near seat's does, with the hand row and HUD gutters
// on the same sides of the screen).
export const CAMERA_SWING_MS = 700;   // a glide whose yaw changes by more than π/2; other glides keep their timings
```

- The director shows `seatPose(preset, viewport, seatFacing(seat))` as the shot's `pose` whenever the viewed seat is a far seat (3D only; `World2D` never sees it, and with a near seat or the table the shot has no pose, as today). Glides between a pose-less shot and a turned one, in either direction, blend poses (`blendPose`, yaw the short way) over `CAMERA_SWING_MS`; reduced motion cuts. Preset-to-preset glides on the near side are untouched.
- The free camera takes over from whatever is shown (`lookFrom()`), and Esc glides back to the live view, turned or not.
- Dimming, the camera badge and `cameraView()` are unchanged: a turned seat view is still "viewing that seat".
- The screen-space hand row, stack pile and DOM chrome do not turn.
- Tests (`director.test.ts`, `pose.test.ts`): `seatPose(p, vp, π)` projects the far seat's mat center to the screen point where `poseOf` of the mirrored near seat's preset projects that near seat's mat center (within 0.5 px); a turn passing from a near to a far seat ends, after `CAMERA_SWING_MS` of ticks, exactly on `seatPose(...)` with yaw π, passing through yaw π/2 at the midpoint of the ease; far → far across the table's long axis does not swing (yaw stays π); far → whole table swings back and ends with no `pose`; in a 2D scene no shot ever carries a pose.
- Live (Step 4): follow an opponent's turn on a far seat and say what the swing looks and feels like.

- [ ] **Step 1: Write the failing tests.**
  - `look.test.ts`: 5 px of travel → `moved` false and `step` returns `undefined`; 7 px → `moved` true; a horizontal move of `n` px changes yaw by `−n·0.004`; pitch clamps at both ends; `KeyD` held for `k` steps of 16 ms moves the eye by `1200·k·0.016` along `right` on the ground plane; `KeyW` moves along the yaw's forward flattened to the ground plane; a wheel notch dollies 120 along `forward`; `move(p, 0)` ends the gesture; `key` returns false when not held; pushing into each wall, the floor and the ceiling ends exactly on `EYE_BOUNDS`.
  - `director.test.ts`: the first `lookFrom()` equals `poseOf(preset)`; `setFreePose` makes `cameraShot().pose` that pose and `isFollowing()` false; a turn change and `keepVisible` while free leave the pose unchanged; `releaseCamera()` then 260 ms of ticks ends on `poseOf` of the preset for the seat active *after* a turn change made mid-glide, with no `pose` on the shot afterward; reduced motion cuts.
  - `free-camera-scene.test.ts` (3D scene in node): right press + 5 px + release on a card inspects once; 7 px away and back onto the same card → no inspect, no tap, no hover change, pose changed; right-hold + `KeyW` with a still mouse → no inspect on release; wheel while held does not scroll the hand; blur ends the look; in a 2D scene none of this starts.
  - `shortcuts.test.ts`: with a look held, `keydown KeyA` does not reach `answerPrompt` and is `preventDefault`ed; without one, it answers as today.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Drive it in a browser** (`npm run scenario:up`, `?scenario=parity&renderer=3d`): look around, pan into every wall, zoom to the felt, release with Esc during an opponent's turn, right-click a card without moving, release the button over the log panel and outside the window (no context menu). Say what you saw. `npm run scenario:down`.
- [ ] **Step 5: Run** `npm test`, build + carousel grep, `?demo` shots byte-identical, `npm run e2e:scenarios` and `:3d` 24/24.
- [ ] **Step 6: Commit** `table: hold the right button to fly the 3D camera`.

### Task 5: Raster budget for labels and badges

**Files:**
- Modify: `table/src/render/world3d/World3D.ts`, `surfaces.ts`, `cards.ts`
- Test: `table/test/world3d-raster.test.ts` (new); `world3d-cards.test.ts` (the one-still-frame rule stays pinned for presets)

**Interfaces — Produces:** `SETTLE_MS = 120`, `RASTER_BUDGET_MS = 3`, `RASTER_MAX_RATIO = 4` (image px per text px), and a clock `now: () => number` injected through the world's texture/raster dependencies so tests count items, not time.

Rules: with a pose set, "settled" means still for `SETTLE_MS` **and** the look is not held; then labels and badges are re-rastered from a queue, largest on screen first, until `RASTER_BUDGET_MS` is spent each frame (at least one item per frame); any camera move clears the queue. An item is skipped when its resolution is within 5% of the current raster, or it is off screen or behind the eye. Sharpness is tracked per label and per badge. With no pose (presets), today's rule — everything in the first still frame — is unchanged.

- [ ] **Step 1: Write the failing tests:** with a fake clock where each raster "takes" 2 ms, a settled free pose with 10 stale labels rasters 2 per frame for 5 frames; a move on frame 2 clears the queue and nothing rasters until 120 ms of stillness; nothing rasters while the look is held; an off-screen label is never rastered; a label whose size changed by 3% is not re-rastered; a close-up never asks for more than 4 image px per text px; with no pose, all 10 raster in one frame (existing behavior).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Measure once, report, add nothing permanent:** main-thread ms per frame at rest, during a held look, and on settle, on the `parity` board at 1600×900.
- [ ] **Step 5: Run** `npm test`, `?demo` shots byte-identical, `npm run e2e:scenarios:3d` 24/24.
- [ ] **Step 6: Commit** `table: 3D text sharpens within a per-frame budget`.

### Task 6: The room's own geometry and light

**Files:**
- Create: `table/src/render/world3d/room.ts`, `table/test/world3d-room.test.ts`
- Modify: `table/src/render/world3d/World3D.ts`, `surfaces.ts` (placard depth test), `table/src/render/world3d/load.ts` if the room needs a start hook

**Interfaces — Consumes:** `ROOM` from `room-bounds.ts`.
**Produces:**

```ts
export class Room {
  constructor(deps: RoomDeps);         // deps: the 3D root to add to, material/mesh factories (fakeable in node)
  readonly root: Container3D;
  setLampOn(on: boolean): void;        // not used yet; keeps the light in one place
  destroy(): void;                     // frees every mesh, material and texture the room made
}
```

**Before building, two experiments, reported in the task report** (throwaway code): (a) frame cost of a full screen of lit `Material3D` under one `SpotLight`, in Chromium and under the software renderer the 3D e2e run uses — run one 3D scenario spec before and after; (b) whether light is smooth at this scale (spot intensity ≈ `π·d²` ≈ 2.8e7 at `d` = 2968, `range` ≈ 7000). If lit materials are too slow or banded: fall back to `FlatMaterial` with baked light (a radial gradient texture on floor and walls) and say so; that fallback satisfies this task.

What is drawn:
- **Table body**: wood, opaque, depth write on, top face at `y = −2`, footprint `WORLD` (2516 × 1636) plus the rim, 60 thick. Legs come in Task 7 with the kit's table, or four boxes if it does not fit.
- **Floor**: one plane at `y = −1000` over the room's footprint, with a baked wooden-boards texture made the way `bakeFelt` makes the felt (any canvas through `CPU_CANVAS`).
- **Walls and ceiling**: dark planes at the `ROOM` bounds and `y = 2612`, colors close to the canvas background `0x060907` so the room's arrival is not a flash.
- **Light**: one warm `SpotLight` over the table center just below `y = 1968`, pointing down (`coneAngle` ≈ 75, `penumbra` 1), plus a dim hemisphere `environment` (intensity ≈ 0.15). No real-time shadows; a baked soft dark quad on the floor under the table (`y = floorY + 2`, blended).
- Felt, cards, labels and badges stay unlit and unchanged. Placards turn depth test **on** (they would otherwise show through chair backs); `renderOrder` still keeps them over cards.
- Effects, tethers and the drag line stay a 2D overlay above everything.

- [ ] **Step 1: Write the failing tests** (fake factories): the room adds a table body whose top is at −2, a floor at −1000, four walls and a ceiling at the `ROOM` bounds, one spot light and no other light; every room material is opaque; `destroy()` frees each mesh, material and texture exactly once and leaves card textures alone; placard meshes have depth test on; with the room present, preset `toScreen` / `cardQuad` values are unchanged.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Run the two experiments; implement.**
- [ ] **Step 4: Verify by eye.** `shoot.mjs --renderer 3d` at the whole-table preset and at four `--pose` views (each wall, low across the table, from above); read each. The felt and cards are the brightest things; no z-fighting at the rim (zoom in at a low pitch); no label or badge is cut. Save as `e2e/artifacts/e4b-room-<view>.png`.
- [ ] **Step 5: Run** `npm test`, build + carousel grep, lazy 3D size, `?demo` shots byte-identical, `npm run e2e:scenarios:3d` 24/24 (and its duration against before).
- [ ] **Step 6: Commit** `table: a dim room around the 3D table`.

### Task 7: Kit models

**Files:**
- Create: `table/public/models/` (`chair.glb`, `lampSquareCeiling.glb`, `rugRectangle.glb`, `bookcaseClosedWide.glb`, `books.glb`, `table.glb` if used, `License.txt`, `README.md` naming the source as `table/public/sounds/` does), `table/test/world3d-models.test.ts`
- Modify: `table/src/render/world3d/room.ts`, `.gitignore` if needed so the archive can never be added

**Interfaces — Produces:** `Room.ready: Promise<void>` that resolves when models are in (or have failed), independent of the table's start.

Rules:
- The archive is at `/home/ricardop/Projects/commander-night/table/public/assets/kenney_furniture-kit.zip` (the owner's file, outside this worktree, not committed). Extract only the files above (`Models/GLTF format/<name>.glb`, `License.txt`) into `table/public/models/`.
- Every kit model declares `KHR_materials_unlit`, which the loader turns into unlit materials that ignore the lamp. Assign our own `Material3D` per material label (`wood`, `metal`, `lamp`, `carpet`, …) through `Model3D`'s `materials` option, in den colors; the lamp shade is emissive. If Task 6 fell back to baked light, use flat den colors instead.
- Kit models are y-up with the origin at a corner; scale 2800.
- Placement: four chairs, centers `x = 629` and `1887`; near side `z = 1896` turned π, far side `z = −260` turned 0 (the kit chair's back is at −z). Every seat gets a chair, occupied or not. Lamp at the table center hanging from the ceiling (`y` 1968…2612). Rug centered under the table. One or two bookcases with books against the far wall. Table legs: the kit `table` stretched to our footprint with its top under ours, if it looks right; otherwise four boxes — say which.
- Loading: `Assets.load('/models/<name>.glb')` from `room.ts` only, so nothing is fetched in 2D. A model that fails to load logs one `[3d]` warning naming it and is skipped; the table plays without it. If the scene was destroyed while loading, nothing is added.
- Disposal: `destroy()` destroys the models and our materials, then `Assets.unload` each URL, so leaving a game and joining another starts clean.

- [ ] **Step 1: Write the failing tests** (fake loader): four chairs at the positions and turns above; a rejected load gives one warning and the other models still arrive; a scene destroyed mid-load adds nothing; `destroy()` unloads every URL it loaded; no model keeps an unlit material.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Extract the models; implement.**
- [ ] **Step 4: Verify by eye and by hand.** Screenshots as in Task 6 plus one from each seat's chair height. In the dev page: leave a game and join another (mount, destroy, mount) with the console open — no errors, the room is there both times. Block one `.glb` in the browser's network tools: one warning, table fine.
- [ ] **Step 5: Run** `npm test`, build + carousel grep, `git status` shows no archive, size of `table/public/models/` (about 60 KB), `?demo` shots byte-identical, `npm run e2e:scenarios:3d` 24/24.
- [ ] **Step 6: Commit** `table: chairs, lamp, rug and shelves from Kenney's Furniture Kit (CC0)`.

### Task 8: First-render guard, live checks, docs

**Files:**
- Modify: `table/src/render/world3d/load.ts` (or wherever `startWorld3D` lives), `e2e/parity/parity-shots.spec.ts`, `e2e/scenarios/` (one new spec), `CLAUDE.md`, `docs/plans/2026-12-28-expanded-client-design.md`
- Test: `table/test/scene-teardown.test.ts` (fallback tests live here)

- [ ] **Step 1: First-render guard.** Failing test first: a 3D world whose first render throws makes the scene fall back to 2D with one `[3d]` warning, and `window.__night.renderer` reports `'2d'`. Implement by doing one guarded render inside `startWorld3D`'s try.
- [ ] **Step 2: A deterministic live spec** `e2e/scenarios/free-camera.spec.ts` on the `parity` board, 3D only (skipped by project configuration in the 2D run, not by `test.skip` inside the spec): hold the right button and move 200 px → `scene().camera.free` is true and `pose.yaw` changed by `−200·0.004` within `1e-6`; a card's center, projected through the live scene, is still picked (`scene().pickAt`); press Escape → after the glide `free` is false and the camera equals the followed preset; a right-click without movement on a card opens the inspect sheet.
- [ ] **Step 3: Parity shots.** The room now shows in the 3D half of every pair — state it in the spec's header comment. Add two free-pose 3D shots (`e4b-free-<view>.png`).
- [ ] **Step 4: Run everything.** `npm test`; build + carousel grep; up-front and lazy 3D gzipped sizes; `?demo` shots byte-identical; `npm run scenario:up`; `npm run e2e:scenarios` (2D) and `npm run e2e:scenarios:3d` in full; touch and two-browser specs in both renderers; `npm run e2e:parity`; `npm run scenario:down`; ports free. Report counts and durations.
- [ ] **Step 5: Docs.** `CLAUDE.md`: nothing new to run, but note the free camera under the 3D switch if a command changed. Design doc §6.4: mark E4b as built with what differs from the text (plate groups under yaw; `A` swallowed while looking; wheel is a dolly; pull-back does not override the free camera; baked floor shadow, no real-time shadows; table legs as built), strike the carried items this plan closed, and move any it did not close to E4c or E4d.
- [ ] **Step 6: Commit** `table: 3D falls back to 2D when its first frame fails`, `e2e: the free camera on a live board`, `docs: E4b as built`.

**Human checkpoint after Task 8 (Ricardo, his machine, Chromium and Firefox):** the look and feel of the camera (speed, pitch limits, zoom), the room's darkness, text plates at 90° and 180°, upright labels at a shallow pitch, and frame rate while flying.
