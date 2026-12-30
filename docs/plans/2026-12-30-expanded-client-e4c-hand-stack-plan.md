# E4c — World-Space Hand and Physical Stack Implementation Plan

## As built

All nine tasks are done (2026-12-30). The tasks below are kept as they were planned. What was built differs
in places: the hand in the world shows only with the free camera, a drop on a pile card that the ask does not
name goes to the player beneath, the camera leaves more room for the slid placard while the log is open, and a
mask keeps a held card in front of the row. The design doc has the list, the known gaps and what was carried
on: `docs/plans/2026-12-28-expanded-client-design.md` §6.4, "E4c — world-space hand and physical stack".

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** On the 3D table (`?renderer=3d`), the stack is a pile of cards at the table center and your hand also floats below your placemat; the screen pile and the screen row mirror them, and a hand card dragged off the row becomes the 3D card without a jump. The default 2D table does not change.

**Architecture:** A card pose gains real height, yaw, pitch and a drawing layer, which `World3D` draws and picks. `TableScene` keeps one primary actor per object in `actors`; second drawings live in two more maps under the same key. On the stack the pile card is the primary and the screen pile the mirror; in the hand the row sprite is the primary and the world fan the mirror, until a dragged card crosses the swap line. Pixi-free modules hold all placement math, so it is tested as numbers.

**Tech Stack:** TypeScript, PixiJS v8, `@pixi/3d` 0.2.1 (exact pin), Vitest, Playwright.

**Spec:** `docs/plans/2026-12-28-expanded-client-design.md` §6.4, "E4c — world-space hand and physical stack" and both "Carried into E4c" lists. Code map with line references: `.superpowers/research/e4c-e4d-map.md`; rulings: `.superpowers/research/e4c-e4d-rulings.md` (both gitignored; read them before any task).

## Global Constraints

**The table that must not change**
- 2D is untouched: the three `?demo` screenshots from `cd table && npm run shoot` are byte-identical before and after every task (`cmp`). Existing assertions keep their values, in 2D and 3D, except where a task names one.
- New behavior asks the world, not the renderer: `WorldRenderer.deep` (`World2D` false, `World3D` true). No new `renderer === '3d'`. The "3d" seam tests that run over a `World2D` stand-in therefore stay valid unchanged; new tests mount a real `World3D` (recipe: `world3d()` / `fly()` in `free-camera-scene.test.ts`).
- Nothing changes in `bridge/` or `docs/protocol/`.

**Rulings (binding)**
1. The world hand is fixed at your own table edge, near z 1700, as a fan. Its tilt follows the camera's pitch within limits. Own seat only.
2. The screen row fades while the free camera is held (right button down and moved) and returns on release. Otherwise it is always shown.
3. From a far seat's side the world hand stays put and shows card backs.
4. The world hand gives hover preview and drag-to-cast; order, scroll and sort follow the row.
5. Two lines: the swap line at the hand band's top, with hysteresis; the cast line (`CAST_THRESHOLD`) is unchanged.
6. A dragged hand card is square to the camera at the matched pose; the landing tween lays it down.
7. The pile lies flat at the table center and its yaw follows the camera's.
8. Pile cards are about 124 wide, and the placard block slides apart by that while the stack is not empty, so no life total is covered.
9. The visible part of every pile card is clickable; the screen mirror still spreads for prompts.
10. A few units of height per item, no edges.
11. The camera keeps the stack gutter only while the mirror is shown (already so).
12. A resolving permanent lands on its controller's seat, from data we have.
13. `stackHidden` hides only the mirror; its default is unchanged.
- In the pile, the placard-first click and drop rules invert: the pile lies above the placards.

**Engine and code**
- `@pixi/3d` stays at exactly `0.2.1`; only types are imported from it outside `render/world3d/`. Never guess an API name: check the typings in `node_modules/@pixi/3d`.
- Cards stay `FlatMaterial`, `alphaMode: 'blend'`, ordered by `renderOrder`. `'mask'` and opaque meshes ignore `renderOrder`: use neither for a card or its back. `toneMapping: 'none'` stays. Effects stay a 2D overlay.
- A tile is turned by its quaternion or by its Euler angles, never both. After Task 1 every card tile uses the quaternion.
- `samePose` compares fields by `===`. New pose fields are scalars or shared references; a nested object would need its own comparison.
- `CardActor.bounds()` throws for a world actor: ask `screenBounds`.
- `handBandHeight` and `stackFrontHeight` are restated in `.stack-tab` (styles.css). This plan changes neither.
- `camera/`, `layout/` and `scene/look.ts` import nothing from Pixi. Canvas textures go through `CPU_CANVAS`. `table/vite.config.ts` keeps `resolve.dedupe`.
- Units: table units; world `x` = table x, `y` = height, `z` = table y.
- Tests are deterministic: explicit `dt`, fake clocks, no GPU, no sleeps, no retries. Nothing asserts on a shuffle or an AI's choice; a chance-dependent check is a coverage goal.
- Input never waits on an animation. Anything new that moves counts in `scene().animating`, and anything new that `paint` reads counts in `needsPaint`.
- Lazy 3D JavaScript stays under 400 KB gzipped. After a build: `grep -c carousel table/dist/assets/index-*.js` ≥ 1.
- American English. Commits end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

**What the harness reports in 3D** (`SceneActor`, still one per object)

| Card | `x`, `y` | `screen` | `world` (new, optional) |
|---|---|---|---|
| on the stack | table units | the mirror's rect, also while it is parked past the right edge | the pile card's projected rect |
| in my hand | screen px, as today | the row sprite's rect, as today | the world fan card's projected rect; absent while it has none |
| held above the swap line | table units | its projected rect | absent |
| anything else, and all of 2D | as today | as today | absent |

`pickAt` returns the object's one key, whichever drawing is there.

## Review Focus

1. **A release between the swap line and the cast line is not a cast.** The card is already 3D there. It goes home as the 2D sprite, no answer is sent, and a changed slot is still a reorder. (Task 5)
2. **The game moves on while a card is held.** A transition mid-drag neither sends the held card back to 2D nor leaves a second one; if the card leaves the hand, the drag ends and the card flies from where it was held. (Task 5)
3. **A spell is targeted through the pile, over a placard, with the mirror hidden or sliding back.** The press answers with that spell, once, and never with the player whose placard is near. (Task 4)
4. **The camera swings to a far seat during a drag.** The card stays square and under the pointer on every frame of the 700 ms, and the pile turns without a jump. (Tasks 3, 5)
5. **A hand of 15 and a pile of 9.** Cards scrolled out of the row are not drawn or clickable in the world fan either; every pile card down to the cap has a clickable strip, and no life total is covered. (Tasks 3, 4, 6)

---

### Task 1: Height, orientation and layers in the pose (no behavior change)

**Files:**
- Modify: `table/src/render/card-pose.ts`, `table/src/render/CardActor.ts` (defaults only), `table/src/render/world/geometry.ts`, `table/src/render/world/card-order.ts`, `table/src/render/world/WorldRenderer.ts`, `table/src/render/world/World2D.ts`, `table/src/render/world3d/World3D.ts`, `cards.ts`, `surfaces.ts`
- Create: `table/src/camera/stance.ts`, `table/test/stance.test.ts`
- Test: `table/test/world3d-cards.test.ts`, `table/test/world-pick.test.ts`

**Interfaces — Produces:**

```ts
// camera/stance.ts (Pixi-free)
export interface Stance { height: number; yaw: number; pitch: number }   // pitch −π/2 lies flat, 0 stands
export const LYING: Stance;                                              // { height: 0, yaw: 0, pitch: -Math.PI / 2 }
/** Table-space center, turn and full size of a standing card. */
export interface Placed extends Stance { x: number; y: number; rotation: number; w: number; h: number }
export function corners(card: Placed): [Vec3, Vec3, Vec3, Vec3];         // TL, TR, BR, BL as the card is read
/** Where a ray meets the card, and from which side. */
export function hitCard(card: Placed, eye: Vec3, ray: Vec3): { front: boolean } | undefined;
// CardPose gains
height: number; yaw: number; pitch: number;
layer: CardLayer;              // 0 table, 1 pile, 2 hand, 3 held
back?: Texture;                // drawn on the reverse; absent: nothing is seen from behind
// WorldRenderer gains
readonly deep: boolean;
```

Card axes are the camera's: with `basis({ yaw, pitch })`, a card with a camera's yaw and pitch is square to it. A corner `(a, b)`, b down, is `center + right·a' − up·b'`, `(a', b')` being `(a, b)` turned by `rotation + facing`. The tile's quaternion is `qY(yaw)·qX(pitch)·qZ(−(rotation + facing))`, today's Euler angles at `LYING`.

Decisions:
- `lift` stays the slide it is (its tests pin it) and its comment says so; `height` is the real one. E4d can merge them.
- `ORDER` gains bands above the placards (100000), which are read by `layer`: pile 200000, hand 300000, held 400000. The stride and index within a band stay.
- A card is *floating* when its layer is not 0. `pick` and `cardsAt` try floating cards first, highest layer then highest index, by `hitCard`; then today's table-space pick. A hand card seen from behind is not hit (its back offers nothing).
- `World3D.cardQuad` of a floating card projects `corners`, cut at `NEAR` as today.
- Glow, halo, flash and badges of a floating card lie in its own plane; `standTile` is for cards on the table. The back is one more blended tile, turned by π, made when first needed.
- Carried item: `cardQuad` in `geometry.ts` turns by `rotation + facing`, so a card easing its half turn is picked where it is drawn. In 2D `facing` is ignored by the drawing, so `World2D` passes 0.

- [ ] **Step 1: Write the failing tests.**
  - `stance.test.ts`: `corners` of `{ x: 1258, y: 818, w: 124, h: 173.6, rotation: 0, ...LYING }` is (1196, 0, 731.2), (1320, 0, 731.2), (1320, 0, 904.8), (1196, 0, 904.8) within 1e-9. With `yaw: π` the first corner is (1320, 0, 904.8). With `pitch: −15°, height: 75` the top edge is at `75 + 86.8·cos 15° = 158.84`. `hitCard` hits at the center and just inside each corner, misses just outside, says `front: false` from behind, and is undefined for a card behind the eye.
  - `world3d-cards.test.ts`: for `LYING` the face tile's world matrix equals the old Euler one within 1e-12 at rotations 0, 0.1, π/2 and facings 0, π; a standing card's tile corners equal `corners` within 1e-6; render order in the four layers at index 0 is 1000, 200000, 300000, 400000 plus the face's place; a `back` adds a tile seen only from behind; `putCard` with a changed `height` alone redraws, and with an equal pose does not.
  - `world-pick.test.ts`: a floating card wins over the lying card beneath it on screen; of two floating ones the later wins; from behind, a layer-2 card gives what is behind it; a 200×100 card at `facing: π/2` is picked at (0, 80) from its center and not at (80, 0).
- [ ] **Step 2: Run** `cd table && npx vitest run test/stance.test.ts test/world3d-cards.test.ts test/world-pick.test.ts` — FAIL.
- [ ] **Step 3: Implement.** `CardActor.pose()` fills the defaults (0, 0, −π/2, layer 0).
- [ ] **Step 4: Run** `npm test`; `?demo` shots byte-identical; `node scripts/shoot.mjs --renderer 3d` before and after compare equal by eye.
- [ ] **Step 5: Commit** `table: a card on the 3D table can stand and float`.

### Task 2: An actor that stands, and follows a moving target

**Files:**
- Modify: `table/src/layout/types.ts`, `table/src/render/CardActor.ts`
- Test: `table/test/card-pose.test.ts`, `table/test/actor-rest.test.ts`

**Interfaces — Consumes:** `Stance`, `LYING`, `CardLayer`. **Produces:**

```ts
// ActorPlacement gains
stance?: Stance;        // absent: LYING
layer?: CardLayer;      // absent: 0
// CardActor gains
readonly stanceNow: Stance;
back: Texture | undefined;
seedCurrent(t: Transform, facing?: number, stance?: Stance): void;   // stance absent: kept as it is
follow(p: ActorPlacement): void;
wear(from: CardActor): void;
```

Decisions:
- The stance tweens with the transform, field by field: height and pitch linearly in eased time, yaw by `turnBetween`. No slerp.
- `follow` moves where the actor is going without restarting the clock: at rest it is there at once; mid-tween it still arrives on time. The pile's yaw and the hand's tilt use it on every frame the camera moves. A `follow` to an equal placement raises nothing, so a still table is not repainted.
- `wear` copies the face, identity (`card`, `objectId`), highlight, clickable, glow and stack effect of the primary to its mirror, so affordances and juice are worked out once.
- The layer changes at the start of a tween, so a card arriving on the pile is above the placards from its first frame.

- [ ] **Step 1: Write the failing tests.** From `LYING` to `{ height: 75, yaw: 0, pitch: −75° }` over 200 ms: the pose starts, ends and is monotonic between; yaw 3.0 → −3.0 passes ±π, not 0; a `follow` on every frame of a 200 ms tween, its target moving 2 units each time, arrives at the last target at 200 ms, and no frame moves it more than the plain tween's step plus 2; `follow` at rest lands at once; an equal `follow` leaves `needsRender` false; `wear` makes the two poses equal in texture, highlight, glow and chrome.
- [ ] **Step 2: Run** the two files — FAIL.
- [ ] **Step 3: Implement.** `snapTo` snaps the stance, and `needsRender` accounts for it.
- [ ] **Step 4: Run** `npm test`; `?demo` shots byte-identical.
- [ ] **Step 5: Commit** `table: an actor can stand, and follow a target that moves`.

### Task 3: The pile at the table center, mirrored on the screen

**Files:**
- Create: `table/src/layout/stack-pile.ts`, `table/src/scene/mirrors.ts`, `table/test/stack-pile.test.ts`, `table/test/stack-pile-scene.test.ts`
- Modify: `table/src/scene/TableScene.ts`, `packages/core/src/harness.ts`, and the bare-felt helpers in `e2e/social.spec.ts` and `e2e/scenarios/dressing.spec.ts`, which must avoid `world` rects as well as `screen`

**Interfaces — Consumes:** Tasks 1, 2. **Produces:**

```ts
// layout/stack-pile.ts (Pixi-free)
export const STACK_CARD_SCALE = 0.62;    // the battlefield's scale: 124 × 173.6
export const STACK_PEEK = 12;            // of each buried card, table units: about its name line
export const STACK_ITEM_HEIGHT = 3;      // ruling 10
export const STACK_PILE_DEPTH = 7;       // deeper items share the last place, as STACK_DEPTH_CAP does on the screen
/** Item `i` of `n`, 0 at the bottom, for a camera turned by `yaw`. */
export function pilePlace(n: number, i: number, yaw: number): Transform & { stance: Stance };
// scene/mirrors.ts
/** The screen layout with the stack moved onto the table; its screen places go to the mirrors. */
export function splitStack(placed: Map<string, PlacedActor>, yaw: number):
  { primary: Map<string, PlacedActor>; mirrors: Map<string, PlacedActor> };
// SceneActor gains
world?: { left: number; top: number; width: number; height: number };
```

With `d = min(n − 1 − i, 7)`: `x = 1258`, `y = 818 − 12·d·cos yaw`, `height = 3·(min(n, 8) − 1 − d)`, `yaw` the camera's, flat, layer 1. The peek runs along the table's own y, so at a side-on camera it shrinks to nothing instead of reaching over a placard.

Decisions:
- `TableScene.stackMirrors: Map<string, CardActor>`, screen-space, filled only when `world.deep`, laid out by today's `layoutKeyed` output unchanged (gutter, spread, hidden). A new mirror slides in from the parked place past the right edge; one whose card has left goes at once, as the pile card is what flies. A resize or a relay moves mirrors, not primaries.
- Pointer events on a mirror act on the primary. `cardAt` maps a mirror to it; `isOn` is true over either drawing; a preview is anchored to the drawing under the pointer, else to the primary.
- `facingOf` is 0 for the stack. Before each paint the pile cards `follow` `pilePlace` at the drawn camera's yaw, also during a swing, so the pile turns with the picture.
- Tethers, `anchorFor` and `targetAnchor` use the mirror while it is shown, as today, and the pile card while it is hidden: arrows are now drawn, and a prompt anchored, then too. Trigger ghosts and ribbons (`playJuice`) always fly to the pile, (1258, 818). A ping on a spell ripples on the pile.
- `syncCameraFocus` skips stack cards. The table center must not widen a followed view.
- A cast from the hand crosses screen → world as `reproject` does today; Task 5 makes that seamless.

- [ ] **Step 1: Write the failing tests.**
  - `stack-pile.test.ts`: `n = 3`, yaw 0: y 794, 806, 818 at heights 0, 3, 6. `n = 9`: items 0 and 1 are both at y 734, height 0; item 8 at y 818, height 21. At yaw π, `n = 3`: y 842, 830, 818. At π/2 every y is 818 within 1e-9. The far edge at the cap is `734 − 86.8 = 647.2`, short of the vertical attack lane, which ends at 638.
  - `stack-pile-scene.test.ts` (real `World3D`, viewport 1600×900, whole table, stack hidden so there is no gutter): a one-card pile's `world` rect is left 773.8, top 277.1, right 826.2, bottom 347.0 within 0.1. Shown, the camera shifts for the gutter (272.1 px) and the rect is left 637.7, right 690.2. One `SceneActor` per object; `screen` equals the 2D layout's rect; hidden, `screen.left ≥ 1600` and `world` is unchanged. A pile of 9: at yaw 0, `pickAt` finds items 1…8 each at a point of its own. During a 700 ms swing to a far seat, stepped by 16 ms, the pile's yaw equals the shot's on every frame. A spell resolving to a far seat's battlefield ends there lying, facing π, layer 0, with its mirror gone on the first frame. An ability with a stack effect shows the panel in both drawings. The followed camera view is the same with and without a spell on the stack.
- [ ] **Step 2: Run** both — FAIL.
- [ ] **Step 3: Implement.** Walk every loop over `this.actors` and every `space === 'screen'` check, and decide each for a stack primary that is now on the table (`texturesInUse`, `refreshAllTextures`, `destroy`, `redim`, `needsPaint`, `dropStackHover`, `relayScreen`, `restackScreen`).
- [ ] **Step 4: Verify by eye:** the demo table with `--renderer 3d` at the whole table, your seat and a far seat, plus one `--pose` from the side. The pile reads as a stack, is upright to the viewer, and its cards do not flicker against each other.
- [ ] **Step 5: Run** `npm test`; `?demo` shots byte-identical; `npm run scenario:up`, `npm run e2e:scenarios:3d` with no assertion changed, `npm run scenario:down`.
- [ ] **Step 6: Commit** `table: the stack is a pile at the center of the 3D table`.

### Task 4: Placards make room, and the pile is clicked first

**Files:**
- Modify: `table/src/layout/stack-pile.ts`, `table/src/scene/TableScene.ts`
- Test: `table/test/stack-pile.test.ts`, `table/test/stack-pile-scene.test.ts`, `table/test/placard.test.ts` (new cases; the old ones stay)

**Interfaces — Produces:**

```ts
export const PLACARD_SLIDE = 62;         // each side: half a pile card, so the 4-unit gap stays
export const PLACARD_SLIDE_FREE = 103;   // each side at a free pose: a turned card reaches 106.6 from the center
export const PLACARD_SLIDE_MS = 240;
/** The seats with their placards moved `by` units away from the center line. */
export function slideSeats(seats: readonly SeatLayout[], by: number): SeatLayout[];
```

Decisions:
- The target is 0 with an empty stack, 62 with a stack, 103 with a stack while `director.isFree()`. It is eased over `PLACARD_SLIDE_MS` (0 with reduced motion) and counts in `scene().animating`. Only when `world.deep`.
- One private accessor in the scene returns `slideSeats(seatLayouts(state), now)`. The furniture, `seatPoint`, `placardTargetAt` and the harness's `placards` all read it, so what is drawn, clicked, hit by juice and reported is one rectangle. Other uses of `seatLayouts` stay.
- Clicks and drops: a card of the stack wins over a placard, in `handleActorTap` and in `dropTargetAt` (where the `space === 'screen'` exception becomes "off the table, or on the stack"). Everything else keeps the placard first.
- Accepted, to be repeated in the report: during the 700 ms swing between the sides of the table the slide stays at 62, so a turning pile brushes the placards' inner ends. A diagonal attack lane lies under the pile, as it lies under the placards today.
- Combat lane, computed: a seam lane's last card ends at x 1000 with six attackers and 1071 with seven. A slid placard starts at 1020 (979 at a free pose). So seven attackers in one lane pass under a placard while the stack is occupied; at a free pose, six do. The placard stays on top and readable.

- [ ] **Step 1: Write the failing tests.**
  - Placard x ranges are 1082–1254 and 1262–1434 at 0; 1020–1192 and 1324–1496 at 62, clear of the pile's 1196–1320; 979–1151 and 1365–1537 at 103.
  - For yaws 0…180° in 1° steps, the pile's reach from x 1258 within the placards' rows (y 776–860) is at most 106.7, so never past the free slide's inner edge at 107. With a pile of 9 it is the same.
  - Scene: the first spell slides them, resolving the last one closes them, each done after 240 ms and not before, with `animating` true meanwhile. The label raster count does not grow during the slide. A click at the middle of a slid placard picks that player; a click at its old inner end, (1240, 797), with a pile there picks the spell.
  - Targeting: a `chooseTargets` naming both a stack item and a player. A press on the pile card answers with the item once, with the mirror shown, on the first frame after it was hidden, and by a point drag released over the pile. Buried item 1 of 3 is picked by its strip.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** If moving a label rasters it again, move the tile and keep its image.
- [ ] **Step 4: Verify by eye:** all four life totals next to a pile of 1 and of 9, from the whole table, your seat, a far seat, and a free pose at yaw 55°.
- [ ] **Step 5: Run** `npm test`; `?demo` shots; `npm run e2e:scenarios:3d`.
- [ ] **Step 6: Commit** `table: the placards make room for the stack`.

### Task 5: The swap line and the held card

**Files:**
- Modify: `table/src/camera/stance.ts`, `table/src/tuning.ts`, `table/src/layout/screen.ts`, `table/src/scene/TableScene.ts`
- Create: `table/test/held-card-scene.test.ts`
- Test: `table/test/stance.test.ts`, `table/test/screen.test.ts`

**Interfaces — Consumes:** Tasks 1–3. **Produces:**

```ts
// camera/stance.ts
export const HELD_DEPTH = 400;     // from the eye; less than any preset's height, so no felt is in the way
export const HELD_CLEAR = 20;      // the lowest corner stays this far above the felt
/** The table-space card that looks exactly like a sprite of `size` texture px at `at`. */
export function matchedPose(camera: CameraPose, viewport: Size, at: Transform, size: Size): Transform & { stance: Stance };
/** The inverse: a card's place, turn and scale as a sprite. Undefined behind the eye. */
export function spriteOf(camera: CameraPose, viewport: Size, card: Transform & { stance: Stance }): Transform | undefined;
// tuning.ts
export const SWAP_HYSTERESIS_PX = 12;
// layout/screen.ts
export function overSwapLine(y: number, viewport: Size, was: boolean): boolean;
```

Matched pose, with `ray = rayThrough(at)` (one unit deep): `d = min(400, (eye.y − 20) / −ray_k.y)` over the four corner rays that point down; center `eye + d·ray`; scale `at.scale · d / focalOf`; stance the camera's yaw and pitch; rotation `at.rotation`. The corner rays make the clearance exact, as the card's size also grows with `d`. The caller folds `facing` into `rotation`. `spriteOf` turns by `rotation + camera.yaw − card.yaw`; for a lying card, whose picture is not a rectangle, that is the closest upright sprite.

Swap line: `y = viewport.h − handBandHeight` (702 at 900). Into 3D above 690, back to 2D below 714. The cast line stays at 603.

Decisions:
- Any drag of a hand card, cast or sort, crosses; above the line the primary is in world space, layer 3. A commander lifted from the command zone is held the same way at the screen size it has when lifted, above and below the line. Moving battlefield cards stay lying, since their preview is what the other seats see.
- `updateDrag` takes the frame's shot, so the held card is worked out from the camera about to be drawn.
- Release: if the card is held in 3D, it first becomes the sprite through `spriteOf`, then goes home as today. A cast's next transition crosses back through `matchedPose` from wherever the sprite is. One rule, no waiting state.
- `reproject` uses `matchedPose` and `spriteOf` when `world.deep`, for every card that crosses. That also corrects the turn of a card crossing while a far seat is viewed.
- A transition mid-drag: while the card is still in the hand (or command zone), the scene keeps the held card's space and does not reproject it. If it has gone elsewhere, the drag ends with no answer and no trip home, and the card tweens from the held pose.
- `isHandCard` becomes "my hand card, in the row or held", so sorting, lowering and the front-most rule still know it. `dimAlpha` never dims a held card.

- [ ] **Step 1: Write the failing tests.**
  - `stance.test.ts`, 1600×900, a 200×280 card at scale 198·0.9/280. Whole table, at (800, 690): center (1258, 999.87, 1336.49), scale 0.4070. Own seat: (1207.34, 1070.42, 1157.13), 0.2477. A far seat (`seatPose`, π): (1308.66, 1070.42, 478.87), 0.2477. All within 0.01 and 1e-4.
  - At those three and at `eye (1258, 500, 2000), yaw 0.6, pitch −0.5, fovY 1`, at (800, 690) turned 0 and at (640, 500) turned 0.08: each projected corner is on the sprite's within 1e-6 px, and `spriteOf` gives the input back within 1e-9. A low eye `(658, 100, 1900), pitch −0.2, fovY 1` gives depth 135.54 and a lowest corner at 20.
  - A lying card at rotation `TAP_ANGLE` crosses to a sprite at `TAP_ANGLE` at yaw 0, and a card facing π to an upright sprite (0 mod 2π) from a camera at yaw π.
  - `overSwapLine`: 703, 691 false from below; 689 true; then 702, 713 true; 715 false.
  - `held-card-scene.test.ts` (real `World3D`): moving up in 8 px steps through 714…680, the card's center is on the pointer within 1e-6 px and its projected width within 0.5 px of 127.3 on every frame, and it is drawn exactly once. Down again, the same. A release at y 650 sends nothing and ends in the row; one at y 590 sends `onObjectClick` once. A release at y 650 over another slot reorders once.
  - A hand transition mid-drag (an opponent's draw, then my own draw) leaves the card held and drawn once. The held card discarded by a transition ends the drag, sends nothing, and starts its flight within 1 px of the pointer. A press held through a cast answered elsewhere does the same into the pile.
  - Command zone → drag → cast → pile → battlefield: drawn once per frame, and each change of space moves the drawn center by less than 1 px before the tween's next step.
  - A 700 ms swing to a far seat under a held card: under the pointer within 1e-6 px on every frame.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify by hand** on `/?scenario=controls-instant&renderer=3d`: drag Divination slowly across the line both ways, then cast it. No pop in place or size; only sharpness may change (Task 7).
- [ ] **Step 5: Run** `npm test`; `?demo` shots; `npm run e2e:scenarios:3d`.
- [ ] **Step 6: Commit** `table: a hand card dragged off the row becomes the 3D card`.

### Task 6: The hand in the world

**Files:**
- Create: `table/src/layout/world-hand.ts`, `table/test/world-hand.test.ts`, `table/test/world-hand-scene.test.ts`
- Modify: `table/src/scene/TableScene.ts`, `table/src/tuning.ts`
- Test: `table/test/pings.test.ts`

**Interfaces — Consumes:** Tasks 1, 2, 5. **Produces:**

```ts
// layout/world-hand.ts (Pixi-free)
export const WORLD_HAND = { z: 1700, height: 75, scale: 0.45 } as const;   // at 75 no corner of a full fan is below 11
export const HAND_TILT = { min: 6, max: 75 } as const;                     // degrees from flat
export function handTilt(camera: Pick<CameraPose, 'yaw' | 'pitch'>): number;   // radians
/** A row card's place in the world fan under `seat`. */
export function worldHandPlace(row: Transform, fan: HandFan, viewport: Size, seat: SeatLayout, tilt: number): Transform & { stance: Stance };
// tuning.ts
export const ROW_FADE_MS = 150;
```

`k = 0.45 / row scale` (0.7071 at 1600×900). A card is `(row.x − middle of the run)·k` to the right of the mat's center (x 658), and its arc is `(row.y − the row's base y)·k` down the fan's own plane; rotation is the row's, yaw 0. So order, scroll and sort follow by construction. `tilt = clamp(90° + pitch, 6°, 75°)`, eased toward 75° by `max(0, −cos yaw)`.

Decisions:
- `TableScene.handMirrors`, world-space, layer 2, `back` set to the card back. A mirror exists only while its primary is in the row, so a key is drawn once in the world. It follows the sprite's *target*, not its hover lift. It wears the primary's look but takes `handFanAlphaAt` alone, and is taken off the table at or below `CAROUSEL_LIVE_ALPHA`, so it cannot be clicked there.
- A new card flies in from its library in both drawings. When a held card comes home, its mirror appears in place.
- Hovering a world card rests into the preview panel, anchored to it, like any table card. It does not lift the row. `readsByPanel` therefore depends on the drawing the pointer is on.
- A drag from the world hand is a cast drag: never a sort, never a scroll. It obeys the swap line like any other, so at a preset, where the fan lies inside the hand band (y 713–842), it starts as the sprite and crosses at the line. A free camera can show the fan above the cast line, so this drag casts only if it also rises by half the hand band (99 px at 900) from the press.
- Clicks and right-clicks on a world card do what they do on the row. The row's alpha is multiplied by a fade that goes to 0 over `ROW_FADE_MS` while `look.active` and back after; below the live threshold it takes no pointer. The fade counts in `needsPaint` and `animating`.
- `syncCameraFocus` skips my hand. Over a world hand card, `pingTargetAtPointer` returns nothing.

- [ ] **Step 1: Write the failing tests.**
  - `world-hand.test.ts`: x for 3 cards is 602.2, 658, 713.8; for 7, 490.6 to 825.4 in steps of 55.8; for 12, 351.1 to 964.9; within 0.1. Tilt is 15° at the whole table, 6° at your seat, 55° at pitch −35°, 75° level, and 75° at yaw π for every pitch. At tilt 15° the first of three is at height 73.0, z 1707.5. At every preset of a near seat the fan's top edge is below the band's top (702): 712.9 at the whole table, 732.5 at your seat. From each far seat's eye and from `(658, 500, −300)` the cards show their backs.
  - `world-hand-scene.test.ts` (real `World3D`): one `SceneActor` per card, with `screen` as in 2D and `world` as computed: middle of three at the whole table is left 463.6, top 712.9, right 510.6, bottom 778.6 within 0.1. A hand of 15: the scrolled-out cards have no `world`, and get one when the row scrolls. Reordering the row reorders the fan. No other seat's hand has a mirror.
  - From `eye (658, 420, 2100), yaw 0, pitch −35°` with the whole-table field of view, the middle of seven is at left 746.4, top 438.3, right 853.6, bottom 588.3 and is picked there. Drag it up 20 px and release: no answer. Up 110 px: one answer. The same drag with no ask: none. A sideways drag does not reorder.
  - Rest `HOVER_DWELL_MS` on it: the panel opens, anchored to its rect; the row stays down. Move to the row sprite: the row lifts and the panel closes.
  - Look held: after 150 ms the row's alpha is 0 and `pickAt` over a row card is not that card; released, it is back after 150 ms. A right button held without moving fades nothing.
  - `pings.test.ts`: over a world hand card, undefined.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verify by eye:** three and twelve cards from the whole table, your seat, chair height, low from the far side (backs), and from above behind the far seats. The fan and row do not fight for attention at presets; if they do, report it with a screenshot rather than hiding the fan.
- [ ] **Step 5: Run** `npm test`; `?demo` shots; `npm run e2e:scenarios:3d`.
- [ ] **Step 6: Commit** `table: your hand floats below your placemat`.

### Task 7: Plain filtering for screen sprites

**Files:**
- Modify: `table/src/scene/TableScene.ts`; `table/src/render/textures.ts` only if the seam below needs it
- Test: `table/test/texture-cleanup.test.ts`

**Interfaces — Produces:** in the scene, `private screenTextures: CardTextures` beside `textures`. On a deep world it is a second instance with `mipmaps` false; otherwise it is the same object.

- [ ] **Step 1: Decide by screenshot.** The `parity` board's hand row and a stack mirror at 1600×900, in 2D and 3D, cropped and enlarged four times. If nobody could tell them apart, record that in the design doc, skip the rest of the task, and close the carried item with it. Otherwise go on.
- [ ] **Step 2: Write the failing tests.** On a deep world, row sprites, stack mirrors and the carousel take faces from the plain cache, and the pile, the world fan and a held card from the smooth one. A card crossing the swap line changes face without passing through its text frame when both arts are in. Eviction in either cache spares every source on the screen or the table. Art arriving in either refreshes the right drawings; `destroy()` frees both. On a flat world there is one cache.
- [ ] **Step 3: Run** — FAIL. **Implement:** `textureFor` picks the cache by the space of the drawing; both get `inUse` and `onArtReady`. In world space a stack card takes the portrait tier, like the hand, not `detail`, which would fill that 24-entry cache with cards 60 px wide.
- [ ] **Step 4: Verify** with the same crops: the 3D row now matches the 2D one.
- [ ] **Step 5: Run** `npm test`; `?demo` shots byte-identical.
- [ ] **Step 6: Commit** `table: screen cards on the 3D table are as sharp as in 2D`.

### Task 8: Loose ends carried from E4b

**Files:**
- Modify: `table/src/scene/TableScene.ts`, `table/src/render/world3d/room-models.ts`, `room.ts`
- Test: `table/test/free-camera-scene.test.ts`, `table/test/director.test.ts`, `table/test/world3d-models.test.ts`, `table/test/world-pick.test.ts`, `table/test/scene-teardown.test.ts`

**Interfaces — Produces:** `export const MODELS_WAIT_MS = 15_000;` in `room-models.ts`, long enough for a slow line and well inside the e2e timeouts. `RoomModels` takes `now: () => number`.

Decisions:
- A look that ends over a row card raises it in the next `verifyHover`. Only a card lost to a look: other losses keep today's behavior in both renderers.
- A swing sent elsewhere keeps its curve; no code. Reading `moveCameraTo`: a redirect on the same side of the table retargets the glide under way without restarting it, and the only one that starts a new long swing sends the camera *back*, where starting from rest is right and ease-out would jerk. A test pins both.
- `loading` is false once the models are in, or `MODELS_WAIT_MS` after they were asked for. A late model still appears.
- The first `softImages` pass needs no code: `sharpenSome` starts its clock before calling it, so its time already counts. Text that is new or changed still rasters at once, since the alternative is a frame without it. Task 9 records both.

- [ ] **Step 1: Write the failing tests.** The look ending over a hand card, with no pointer move after: raised on the next frame. A swing to a far seat sent to the other far seat at 350 ms: the glide is not restarted and ends at 700 ms exactly on the new pose. Sent back to the whole table at 550 ms: it ends exactly on that preset, 700 ms later. A model request that never settles: `loading` true at 14 999 ms, false at 15 000, and the model is added if it comes at 20 000. With a real `World3D`, the harness's `toScreen` equals `project` at a free pose and is undefined behind the eye. Wheel events with `deltaMode` 0, 1 and 2 through the scene each move the eye as `LookGesture.wheel` says. `mount` with the 3D world: `lookHeld()` is false, true during a held look, false after.
- [ ] **Step 2: Run** — the look and the model tests FAIL; the others are missing coverage and may pass at once. Break each covered line by hand once to see its test fail.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`; `?demo` shots byte-identical.
- [ ] **Step 5: Commit** `table: loose ends of the free camera`.

### Task 9: Live specs, parity shots, docs

**Files:**
- Create: `e2e/scenarios/hand-stack.spec.ts`
- Modify: `e2e/playwright.config.ts` (3D only, beside `free-camera.spec.ts`), `e2e/parity/parity-shots.spec.ts`, `CLAUDE.md`, `docs/plans/2026-12-28-expanded-client-design.md`, this plan ("As built")

No new board: `dressing` (four Islands; Opt ×2, Counterspell) has everything. Viewport 1600×900, Scryfall aborted, cards found by name and zone, every wait a poll or `boardAtRest`.

- [ ] **Step 1: Write the spec.**
  - *Row to pile.* Press an Opt in the row and move to y 640 in steps: `screen`'s center is within 1 px of the pointer. Release: it is in the hand and nothing is on the stack. Drag again to y 450 and release: one Opt on the stack, with a `world` rect; no `placards` rect meets the table rect of the pile card (124 × 173.6 about its `x`, `y`).
  - *Pile as the target.* On a fresh board, cast both Opts, hide the mirror with its tab, then cast Counterspell: the ask shows the mirror. Click the lower Opt on its strip in the pile (a point of its `world` rect where `pickAt` gives its key); Counterspell's target is that Opt.
  - *World hand.* `setPose` to `eye (658, 420, 2100), yaw 0, pitch −35°, fovY 1.247`: an Opt's `world` rect holds a point where `pickAt` gives its key. Drag from there 20 px up: still in hand. 150 px up: on the stack.
  - *Held look.* Right button down and moved: `pickAt` at a row card's center stops giving its key; after release it gives it again.
  - *Far seat.* With two spells on the stack, focus a far seat: after rest, the buried one's `world` rect starts above the top one's, so the pile has turned to the viewer.
- [ ] **Step 2: Run** `npm run scenario:up`, then this spec five times in a row — all pass.
- [ ] **Step 3: Parity shots.** Add `e4c-pile-<table|own|far>`, `e4c-hand-<chair|behind>` and `e4c-held` (a card held above the swap line). Look at each. The header comment says what now differs between the 2D and 3D halves.
- [ ] **Step 4: Run everything.** `npm test`; build, carousel grep, up-front and lazy 3D gzipped sizes; `?demo` shots byte-identical; `npm run e2e:scenarios` and `npm run e2e:scenarios:3d` in full; `npm run e2e:parity`; `npm run scenario:down`. Then, on the plain stack, the `arrangement`, `social`, `touch` and `two-browser` specs in both renderers. Report counts and durations. Leave no server running that you started.
- [ ] **Step 5: Docs.** Design doc §6.4: E4c as built, its accepted gaps, the closed carried items struck out, and these carried to E4d: `lift` still a slide, new text rastered at once, and anything found on the way. `CLAUDE.md`: the 3D table's line mentions the pile and the hand; no new command.
- [ ] **Step 6: Commit** `e2e: the hand and the stack on the 3D table`, `docs: E4c as built`.

**Human checkpoint after Task 9 (Ricardo):** the fan beside the row at presets, the tilt while flying, the look of a deep pile, the moment of the swap, and seven attackers in a lane with a spell on the stack.

---

## Coverage

| Spec sentence or carried item | Task |
|---|---|
| Hand floats below the placemat, visible only to you, mirrored as the row | 6 |
| Drag to cast from either | 5, 6 |
| Opponents' hands stay backs | 6 (no mirror for them) |
| Row is the only 2D copy; swap line; matched pose | 5 |
| Pile at the center, above the placards | 3, 4 |
| A permanent drops to its controller; other spells fly to their zone | 3 |
| Screen pile, tab and "Hide the Stack" are the mirror; same reopening rules | 3 |
| Targeting on either | 4 |
| E4a: `lift` is a slide, `pick` has no height | 1 |
| E4a: one actor, one space | 3, 6 |
| E4a: hover, `hitBounds`, `fadeHandEnds`, `cardAt` tied to sprites | 3, 6 |
| E4a: mipmaps soften the hand and stack sprites | 7 |
| E4a: no seam test with a drag; `reproject` of a tapped card | 5 |
| E4b: a half-turning card picked by its unturned footprint | 1 |
| E4b: a look ending over a hand card | 8 |
| E4b: a redirected swing starts from zero | 8 (decided and pinned; no code) |
| E4b: first raster pass and new text outside the budget | 8 (decided), 9 (recorded) |
| E4b: untested `toScreen`, `deltaMode`, `lookHeld` | 8 |
| E4b: a model that never loads keeps the scene busy | 8 |

## Rulings the plan had to adjust

- **`screen` of a stack card is the mirror's rect also while it is hidden**, not only while shown: `dressing.spec.ts` pins it past x 1600, and the pile card has `world`.
- **The placards slide by 62 each side at presets but 103 at a free pose.** Turned to a free yaw, a pile card reaches 106.6 units from the center, and 62 would leave a life total under it. During the 0.7 s swing between the table's sides it stays at 62.
- **The world hand's tilt rises to 75° from the far side.** Following the pitch alone gives 6–10° at a far seat's view, which shows the *fronts*; backs need more than 52–55° there. At a far seat's preset the hand is off the screen, so this shows only at a free pose.
- **A drag from the world hand must also rise 99 px to cast.** A free camera can show the fan above the cast line, where a 6 px slip would otherwise cast.
- **Clicks on the world hand act as on the row**, beyond "hover preview and drag-to-cast only": its cards wear the row's highlight, and a lit card that ignores a click is worse than one that works.
- **The carried "redirected swing starts from zero speed" gets a test, not a change.** The only redirect that restarts a long swing reverses it.
- **A held commander is square to the camera on both sides of the swap line**, as it has no 2D copy to trade with. Battlefield cards being moved stay lying.
