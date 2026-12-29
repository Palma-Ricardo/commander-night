# Expanded Client E4a — The Seam and the 3D World Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Split the table scene into its logic and a narrow world-drawing interface, keep today's 2D drawing as the first implementation, and add a second one on `@pixi/3d` that draws the same table at parity behind `?renderer=3d`.

**Architecture:** `TableScene` keeps presses, drags, hover, prompts, the stack rules and the director sink, and talks to a `WorldRenderer`. `World2D` is today's drawing moved behind it; `World3D` is a `View3D` at the bottom of the same Pixi stage. Everything in screen space (hand row, stack pile, carousel, drag line) stays 2D Pixi in both modes. In E4a the 3D camera is a pinhole camera that reproduces `camera.ts` exactly, so projection, picking and card quads are shared Pixi-free math used by both worlds, and effects stay a 2D overlay projected through that math.

**Tech Stack:** TypeScript, PixiJS 8.24, `@pixi/3d` 0.2.1 (exact pin), React chrome, vitest (node, stand-in renderer), Playwright (scenario harness).

**Spec:** `docs/plans/2026-12-28-expanded-client-design.md` §6.4 "E4 — 3D" (stage E4a) and §8.1. Branch `expanded-e4a-3d-world`, cut from `stack-ability-targeting`.

## Global Constraints

- No bridge, protocol or `docs/protocol/v1.md` change. If a task seems to need one, stop and report.
- **2D is the default and must not change.** Without `?renderer=3d` the table looks and behaves exactly as before this plan: same pixels for the same state, same tests, same live specs. `@pixi/3d` is loaded with a dynamic `import()` only when the switch is set, and that import finishes before `app.init()`.
- The switch is read once at load: `?renderer=3d` in the URL. No setting, no storage.
- `@pixi/3d` is pinned exactly (`"@pixi/3d": "0.2.1"`, no caret). Before using an API, check it against the package's typings in `node_modules/@pixi/3d` and the `pixijs-3d` reference skill; the API differs from three.js and from the older `pixi3d` package.
- Tasks 2–5 are pure refactors: no assertion in an existing test changes. A test may be re-pointed at a moved private handle (mechanical, in its own commit, named in the report). `scene.actors`, `actor.view` for screen-space cards, `bounds()` and `hitBounds()` keep working.
- Projection, picking and card quads live in Pixi-free modules that node tests cover. Nothing a test needs may require a GPU.
- In 3D, cards face their controller: a seat whose quadrant is on the far side is turned 180° (`facing = π`); near seats are `0`. Use the permanent's `controllerId`, never `placement.ownerId`. The 2D world ignores `facing`.
- Card materials in 3D are unlit (`FlatMaterial`, tone mapping `'none'`). No lights or shadows in E4a.
- Any new canvas-built texture uses `CPU_CANVAS` (`table/src/render/canvas2d.ts`). Mipmaps and anisotropy are turned on for card textures only in 3D mode.
- Tests are deterministic: injected clocks or the scene's `dt`, no sleeps, no `Math.random`, nothing that depends on AI play or shuffle order.
- E1–E3 behavior must not regress in either mode: card dragging and shared spots, Tidy, hand reorder, pings, Quick Tap, placards above the cards, mat outlines, the hover rest, the hideable stack, combat lanes and arrows, targeting a player or an ability on the stack.
- Desktop only. American English. Comments wrapped at the file's width.
- `table/vite.config` keeps `resolve.dedupe`. After a build, `grep -c carousel table/dist/assets/index-*.js` ≥ 1.

## Review Focus

1. **Overlapping cards under the pointer in 3D** (a pile of tokens after Tidy, an aura on its host, a lifted dragged card over another). Expected: the click, hover and drop go to the card drawn on top, the same card 2D would pick. Tests in Tasks 5 and 6.
2. **A far seat's turned card that is tapped, has counters, or carries an attachment.** Expected: the tap still reads as a quarter turn, power/toughness and counters read upright from the viewer's seat, and the attachment's name bar stays visible. Tests in Task 8.
3. **The window is resized or the camera moves between presets mid-drag.** Expected: the dragged card stays under the pointer and drops where 2D would drop it; DOM panels anchored to cards follow. Test in Task 6 (camera equality at every preset and viewport) and Task 9.
4. **A card crosses between screen space and the world** (cast from hand, drawn from the deck, a spell resolving to the battlefield, a commander dragged out). Expected: no jump, flash or frame with the card missing or doubled. Covered in Task 9, in a browser.
5. **The 3D package fails to load or `View3D` cannot start** (blocked request, no WebGL2). Expected: the table falls back to 2D with one console warning, never a blank canvas. Test in Task 1.

---

### Task 1: Risk checks — the switch, the lazy import, a probe table

Settles what the spike left untested, on the real `table/` package, before the refactor is spent.

**Files:**
- Modify: `table/package.json` (+ root lockfile), `table/src/app.ts`, `table/src/chrome/TableCanvas.tsx`
- Create: `table/src/render/world3d/load.ts`, `table/src/render/world3d/probe.ts`, `table/scripts/probe-shoot.mjs`
- Test: new `table/test/renderer-switch.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // render/world3d/load.ts
  export type RendererKind = '2d' | '3d';
  export function rendererFromUrl(search: string): RendererKind;        // '3d' only for renderer=3d
  export async function loadPixi3d(): Promise<typeof import('@pixi/3d') | undefined>;  // undefined + one console.warn on failure
  ```
  `app.ts` awaits `loadPixi3d()` before `app.init()` when the kind is `'3d'`, and falls back to `'2d'` when it returns `undefined`.

- [ ] **Step 1:** Tests: `rendererFromUrl('?renderer=3d') === '3d'`; `''`, `'?renderer=2d'`, `'?renderer=3D '` and `'?scenario=x'` give `'2d'`; `'?scenario=x&renderer=3d'` gives `'3d'`. With the import stubbed to reject, `loadPixi3d()` resolves `undefined` and warns once.
- [ ] **Step 2:** Add the dependency (exact pin) and implement `load.ts`; wire `app.ts`.
- [ ] **Step 3:** `probe.ts`, shown only for `?renderer=3d&probe=1`: a `View3D` under the normal chrome with the baked felt, 100 face-up cards from fixtures in four quadrants (far seats turned 180°), 30 fully overlapping tokens in one spot, and a 60-card deck; unlit materials, mipmaps and anisotropy on; clicking a card outlines the one picked and prints its key in a corner label, next to a frame-time readout (average and worst of the last 120 frames).
- [ ] **Step 4:** `probe-shoot.mjs` (Playwright, headless Chromium): screenshots at 1600×900 to `e2e/artifacts/e4a-probe-*.png`; clicks the token pile and three overlapping cards and asserts the picked key is the topmost.
- [ ] **Step 5:** Build twice (dependency present, switch off; then the 3D chunk) and record gzipped sizes: the main bundle must not grow by more than 5 KB, and the lazy 3D chunk must be under 400 KB gzipped. Note whether `new View3D()` can be constructed in node under `table/test/scene-harness.ts`'s stand-in (report only).
- [ ] **Step 6:** Report: sizes, Chromium frame times, pick results, the node finding, and the exact URL for the Firefox check. **Ricardo opens that URL in Firefox on his machine** and reports colors (red/blue swap), frame time and picking; the controller collects that. Tasks 2–5 do not wait for it; Task 7 does.
- [ ] **Step 7:** Commit `table: renderer switch and a 3D probe table`.

### Task 2: Split `CardActor` into motion and a 2D view

**Files:**
- Modify: `table/src/render/CardActor.ts`, `table/src/scene/TableScene.ts` (construction sites only)
- Create: `table/src/render/CardView2D.ts`, `table/src/render/card-pose.ts`
- Test: new `table/test/card-pose.test.ts`; existing `actor-rest`, `hover-lift`, `texture-cleanup` pass unchanged

**Interfaces:**
- Produces:
  ```ts
  // render/card-pose.ts — Pixi-free except for the Texture type
  export interface CardChrome { pt?: string; damaged?: boolean; counters: readonly string[]; tapped: boolean; faceDown: boolean }
  export interface HighlightSpec { color: number; width: number; pulse: number }
  export interface CardPose {
    x: number; y: number;                 // table coordinates, juice folded in
    rotation: number;                     // tap and drag tilt, radians
    facing: number;                       // 0 or Math.PI; filled by the scene, ignored in 2D
    scale: number; lift: number;
    stretch: { x: number; y: number };
    texture: Texture; tint: number; alpha: number;
    glow?: { color: number; amount: number }; flash: number;
    highlight?: HighlightSpec; chrome: CardChrome;
  }
  // CardActor keeps its tweens, rest state, placement and public surface, and gains:
  pose(): CardPose;
  // CardView2D owns the PerspectiveMesh, halo and badges:
  export class CardView2D { readonly view: Container; apply(pose: CardPose, project: Projector): void; destroy(): void }
  ```
  `actor.view` still returns the 2D view's container.

- [ ] **Step 1:** Tests for `pose()`: a resting card, a tapped card, a card mid-arc (lift > 0), a dimmed seat (alpha), a highlighted target, each asserting the fields above against the values `render` uses today.
- [ ] **Step 2:** Move the drawing half of `CardActor.render` into `CardView2D.apply`; `render` becomes `view.apply(this.pose(), project)`.
- [ ] **Step 3:** `npm test -w table` passes with no assertion changed. Commit `table: card actors emit a pose; drawing moves to CardView2D`.

### Task 3: Extract the furniture model

**Files:**
- Modify: `table/src/scene/TableScene.ts`, `table/src/scene/FurnitureLabels.ts`
- Create: `table/src/scene/furniture.ts`
- Test: new `table/test/furniture-model.test.ts`; `furniture-state`, `furniture-labels`, `placard` pass unchanged (handles may be re-pointed)

**Interfaces:**
- Produces:
  ```ts
  // scene/furniture.ts
  export interface FurnitureModel {
    shapes: FurnitureShape[]; labels: LabelSpec[];
    placardShapes: FurnitureShape[]; placardLabels: LabelSpec[];
  }
  export type MeasureText = (text: string, style: LabelStyle) => number;
  export function buildFurniture(input: FurnitureInput, measure: MeasureText): FurnitureModel;
  ```
  `FurnitureInput` carries what today's `shapeSpecs`/`placardSpecs`/label builders read from the scene (state, seat layouts, prompt targets, incoming damage, the commander-owner memo). Chip fitting takes `measure` instead of reading a live Pixi `Text`; `FurnitureLabels` supplies the real one.

- [ ] **Step 1:** Tests: one seat's placard at 40 life with no chips; the overflow order (names shed, then smallest commander amounts into `+N`, poison and incoming last) with a fixed 8 px-per-glyph `measure`; mat outline width and alpha for own and other seats; the incoming chip absent at `COMBAT_DAMAGE`.
- [ ] **Step 2:** Move the builders; `TableScene` calls `buildFurniture` once per change as it calls the specs today.
- [ ] **Step 3:** Suite passes. Commit `table: furniture is a model built apart from its drawing`.

### Task 4: `WorldRenderer` and `World2D`

**Files:**
- Modify: `table/src/scene/TableScene.ts`, `table/src/render/Effects.ts`, `table/test/scene-harness.ts`, tests that hold moved private handles (`placard`, `hand-drag-scene`, `pings`, `stack-hidden`, `stack-ability`, `scene-teardown`)
- Create: `table/src/render/world/WorldRenderer.ts`, `table/src/render/world/World2D.ts`, `table/src/render/ScreenEffects.ts`
- Test: existing suite; new `table/test/world2d.test.ts`

**Interfaces:**
- Consumes: `CardPose`, `CardView2D` (Task 2), `FurnitureModel` (Task 3).
- Produces:
  ```ts
  // render/world/WorldRenderer.ts
  export interface WorldRenderer extends Projector {        // toScreen, scaleAt
    readonly view: Container;                               // bottom of the stage
    readonly effects: WorldEffects;                         // today's world-space spawns
    putCard(key: string, pose: CardPose): void;             // create or update
    removeCard(key: string): void;
    setCardOrder(keys: readonly string[]): void;            // bottom to top
    setFurniture(model: FurnitureModel): void;
    setCamera(preset: CameraPreset, viewport: Size): void;
    toWorld(screen: Point): Point | undefined;
    texturesInUse(): Iterable<TextureSource>;
    frame(dtMs: number): void;
    destroy(): void;
  }
  export interface WorldEffects {   // one method per world spawn Effects has today, same arguments
    dustRing; pingRipple; manaPip; damageNumber; pip; impactFlash; attackArrow; ghost; flyIn; shatter; implosion;
  }
  ```
  The ribbon, vignette and screen shake move to `ScreenEffects`, owned by `TableScene` in both modes. `World2D` owns the felt mesh, furniture shapes and labels, world card views, the placard layer and the world effects layer, in today's z-order.

- [ ] **Step 1:** `world2d.test.ts`: `putCard` twice with the same key keeps one child; `setCardOrder` reorders children; `removeCard` destroys the view and drops its texture from `texturesInUse()`; `setCamera` then `toWorld(toScreen(p))` returns `p` within 1e-6 for five points at every preset.
- [ ] **Step 2:** Move the world drawing out of `TableScene` behind the interface; world cards are drawn by the renderer from `actor.pose()`, screen cards keep their own `CardView2D`. A card that changes space hands its view over exactly where `layerFor().addChild` does today.
- [ ] **Step 3:** One commit that only re-points test handles (`feltMesh`, `feltTex`, `stackWorldLayer`, `worldLayer`, `placardLayer`, `effects.worldFx`, …) at the renderer; no assertion text changes. List each re-pointed handle in the report.
- [ ] **Step 4:** `npm test` passes; `npm run scenario:up`, all of `npm run e2e:scenarios`, `scenario:down`. Commits `table: the world is drawn through WorldRenderer` and `test: scene handles follow the world renderer`.

### Task 5: Picking through shared geometry

**Files:**
- Modify: `table/src/scene/TableScene.ts`, `table/src/render/world/World2D.ts`, `packages/core/src/harness.ts` (type only), `table/src/app.ts`, `e2e/driver.ts`
- Create: `table/src/render/world/geometry.ts`
- Test: new `table/test/world-pick.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // render/world/geometry.ts — no Pixi imports
  export type Quad = readonly [Point, Point, Point, Point];
  export function cardQuad(pose: CardPose, size: Size, project: Projector): Quad;   // screen corners
  export function pointInQuad(p: Point, q: Quad): boolean;
  export function pickCard(p: Point, order: readonly string[], quads: ReadonlyMap<string, Quad>): string | undefined; // topmost first
  // WorldRenderer gains:
  cardQuad(key: string): Quad | undefined;
  pick(screen: Point): { kind: 'card'; key: string } | { kind: 'felt'; at: Point } | undefined;
  // harness (window.__night): scene().pickAt(point) → card key | undefined
  ```
  World cards stop being Pixi event targets; one listener on the world view calls `pick` and drives the scene's existing `down / tap / over / out / rightClick` handlers and the cursor. `cardAt`, `verifyHover` and `pingTargetAtPointer` use `pick`. `dropTargetAt` keeps today's result exactly (first hit in `actors` map order); a test pins it and a comment says it is not draw order.

- [ ] **Step 1:** Tests: two overlapping cards pick the later one in order; a tapped card is picked inside its rotated rect and missed in the corner its upright rect would cover; 30 stacked tokens pick the last; a point on the felt gives `felt` with the right table point; a point off the table gives `undefined`; the `dropTargetAt` pin.
- [ ] **Step 2:** Implement; re-point `cardUnder` in `e2e/driver.ts` at `scene().pickAt`. The scene's `screen` rects in `scene()` come from `cardQuad`.
- [ ] **Step 3:** `npm test`; all of `e2e:scenarios`; the two-browser `arrangement.spec`. Commit `table: picking goes through the world renderer`.

### Task 6: 3D camera math

**Files:**
- Create: `table/src/render/world3d/camera3d.ts`
- Test: new `table/test/camera3d.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Camera3DParams {
    position: { x: number; y: number; z: number };  // table center + 1500·(0, cos tilt, sin tilt), in 3D axes
    target: { x: number; y: number; z: number };    // table center
    fovY: number;                                   // 2·atan(H / (2·1500·scale))
    viewOffset: { x: number; y: number };           // ((cx·scale + x)/W − ½, (cy·scale + y)/H − ½)
  }
  export function camera3d(preset: CameraPreset, viewport: Size): Camera3DParams;
  export function tableToWorld3d(p: Point, height?: number): { x: number; y: number; z: number };
  export function project3d(params: Camera3DParams, viewport: Size, p: { x: number; y: number; z: number }): Point;
  ```
  `project3d` is a plain pinhole projection written here (no `@pixi/3d` import), so the equality below is testable in node. Confirm the 1500 and the formulas against `warp()` in `camera/camera.ts` before relying on them; if they differ, the code is right and this plan is wrong.

- [ ] **Step 1:** Test: for every preset (whole table and four seats) at 1920×1080, 1600×900 and 1280×720, and for 25 table points including the four corners, `project3d(camera3d(preset, vp), vp, tableToWorld3d(p))` equals `worldToScreen(preset, p)` within 0.5 px.
- [ ] **Step 2:** Test: a point lifted 90 units lands where today's `lift` puts it within 1 px at the whole-table preset, or the test documents the difference and `CardPose.lift` is mapped to match 2D (parity wins over physical height in E4a).
- [ ] **Step 3:** Implement. Commit `table: a pinhole camera that matches the 2D projection`.

### Task 7: `World3D` — felt, mats, plates, placards, labels

Starts only after Ricardo's Firefox result from Task 1 is in. If it failed with no workaround, stop and report.

**Files:**
- Create: `table/src/render/world3d/World3D.ts`, `table/src/render/world3d/surfaces.ts`
- Modify: `table/src/scene/TableScene.ts` (choose the renderer), `table/scripts/shoot.mjs` (a `--renderer` flag)
- Test: new `table/test/world3d-surfaces.test.ts` (pure parts); browser screenshots

**Interfaces:**
- Consumes: `WorldRenderer`, `camera3d`, `FurnitureModel`, `loadPixi3d`.
- Produces: `class World3D implements WorldRenderer`; `toScreen`, `toWorld`, `scaleAt`, `cardQuad` and `pick` delegate to the shared math, never to `view.raycast`. Pure helpers in `surfaces.ts`:
  ```ts
  export function shapeTransform(shape: FurnitureShape): { x: number; z: number; w: number; d: number; renderOrder: number };
  export const ORDER = { felt: 0, furniture: 100, cards: 1000, placards: 100000 } as const;
  ```

- [ ] **Step 1:** Tests for `shapeTransform` and that `ORDER.placards` exceeds any card order for 500 cards.
- [ ] **Step 2:** `View3D({ autoResize: true, toneMapping: 'none' })` first on the stage; felt as one plane with the baked felt texture; furniture shapes as flat planes; labels as textured quads lying on the table. Blend alpha mode with `renderOrder` as the painter's order; placards drawn after cards with depth test off.
- [ ] **Step 3:** `npm run shoot -- --renderer 3d` and `--renderer 2d` for the same fixture; read both images; report differences in position (must match within 2 px), color and text sharpness.
- [ ] **Step 4:** Commit `table: the 3D world draws felt, mats, plates and placards`.

### Task 8: `World3D` — cards, facing, chrome

**Files:**
- Modify: `table/src/render/world3d/World3D.ts`, `table/src/render/textures.ts`, `table/src/scene/TableScene.ts` (fills `pose.facing`), `table/src/layout/world.ts` (attachment offset)
- Create: `table/src/render/world3d/cards.ts`, `table/src/layout/facing.ts`
- Test: new `table/test/facing.test.ts`, `table/test/world3d-cards.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // layout/facing.ts
  export function seatFacing(seat: SeatLayout): number;                       // corner.bottom ? 0 : Math.PI
  export function cardFacing(state: GameState, layouts: readonly SeatLayout[], objectId: Id): number;
  // an attachment takes its host's facing
  // render/world3d/cards.ts
  export function cardTransform3d(pose: CardPose): { x: number; y: number; z: number; yaw: number; sx: number; sz: number };
  export function chromeAnchor(pose: CardPose, size: Size): Point;            // viewer's bottom-right of the footprint, any facing
  ```
  One `Mesh3D` per card on a shared `PlaneGeometry`, one `FlatMaterial` each (`baseColor` tint, `alpha`, face texture). Power/toughness, counters and the tap glyph are separate upright quads at `chromeAnchor`, so they read from the viewer's seat on a turned card. `placeAttachments` offsets an attachment toward its host's top edge as seen in the host's facing, when facing is applied (3D only); 2D results are unchanged.

- [ ] **Step 1:** Tests: `seatFacing` for the four corners; a permanent controlled by a far seat faces `π` even inside a near seat's quadrant, and `placement.ownerId` is not consulted; an aura on a turned host takes the host's facing and its offset flips; `chromeAnchor` is the same screen-side corner for facing `0` and `π`; `cardTransform3d` yaw is `rotation + facing`; with facing off, `placeAttachments` output equals today's (snapshot of an existing fixture).
- [ ] **Step 2:** Implement cards: order through `renderOrder`, tint, seat dim, glow and highlight ring, face-down, flash. Turn on `autoGenerateMipmaps`, linear mip filtering and anisotropy for card texture sources in 3D mode only; check baked text frames (render textures) mip correctly, and call `updateMipmaps()` if they do not.
- [ ] **Step 3:** Screenshots of a scenario board with tapped, countered, attached and highlighted cards in both renderers; read them; report what differs besides the far seats' half turn.
- [ ] **Step 4:** Commit `table: the 3D world draws cards facing their controller`.

### Task 9: Effects, seam flights and drags in 3D

**Files:**
- Modify: `table/src/render/world3d/World3D.ts`, `table/src/render/Effects.ts`, `table/src/scene/TableScene.ts`
- Test: `table/test/world3d-effects.test.ts` (pure parts); browser

**Interfaces:**
- Consumes: everything above. `World3D.effects` is the existing world effects class running as a 2D layer above the `View3D`, projected through the renderer's `toScreen` / `scaleAt`. Screen shake moves the stage; the shared math must not apply it twice.

- [ ] **Step 1:** Wire the overlay. Arcs and rising numbers keep today's in-plane offsets so they look as they do in 2D.
- [ ] **Step 2:** A card changing space (cast from hand, draw, resolve to battlefield, commander drag, return to hand) hands over between its screen `CardView2D` and the 3D mesh in one frame at a matched pose: no frame with neither or both. Test with a fake renderer that records `putCard` / `removeCard` and view attach per frame.
- [ ] **Step 3:** Drive in a browser with `?renderer=3d&scenario=<name>` for `turn-two-combat`, `arrangement`, `dressing`: cast, attack, move a card, Tidy, ping, hover, hide the stack. Screenshot each; report anything that differs from 2D.
- [ ] **Step 4:** Commit `table: effects and seam flights in the 3D world`.

### Task 10: Parity gate

**Files:**
- Modify: `e2e/driver.ts`, `e2e/scenario.ts`, `e2e/playwright.config.ts`, `e2e/package.json`, root `package.json`
- Create: `e2e/scripts/parity-shots.mjs` (or a spec), `docs/plans/` nothing
- Test: the live suites

**Interfaces:**
- Produces: `NIGHT_RENDERER=3d` makes every page the e2e helpers open carry `renderer=3d` (appended in one place, surviving the specs' `history.replaceState` reloads); `npm run e2e:scenarios:3d` at the root.

- [ ] **Step 1:** Add the env switch and the script. A spec asserts the page really is in 3D mode (`window.__night.renderer === '3d'`), so a silent fallback to 2D cannot pass the gate.
- [ ] **Step 2:** `npm run scenario:up`; `npm run e2e:scenarios` (2D, 22 specs) and `npm run e2e:scenarios:3d`; the two-browser `arrangement.spec`, `two-browser` and `social.spec` in both modes; `scenario:down`. A spec that fails only in 3D is a product bug: report it with evidence and fix it if it is in this plan's code.
- [ ] **Step 3:** `parity-shots`: the same five scenario boards in both renderers at 1600×900 into `e2e/artifacts/e4a-parity-<board>-<2d|3d>.png`; read every pair and describe the differences plainly (expected: far seats' cards turned; text sharpness).
- [ ] **Step 4:** `npm test`, `cd bridge && mvn test`, the table build, the carousel grep, gzipped sizes of the main bundle and the 3D chunk against Task 1's numbers.
- [ ] **Step 5:** Commit `e2e: the scenario suites run against the 3D world`.
