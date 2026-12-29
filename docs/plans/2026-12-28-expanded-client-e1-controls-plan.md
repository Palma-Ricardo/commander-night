# Expanded Client E1 — Controls Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the table client Arena-grade controls: a settings panel with four automatic
behaviors, a phase strip with per-step stops, Full Control, Arena's pass keys, undo, Quick Tap and
Float All Mana.

**Architecture:** All decision logic is pure functions in `@night/core` (`state/`), wired to the
stores the same way `wireAutoManaSolver` is, and unit-tested against store fixtures. The table
package only adds React chrome (settings panel, phase strip, indicators) and key handling. The
bridge gains two `game.action` kinds: `undo`, and `prefs`, which writes the seat's XMage
`UserData` (per-step stops, trigger auto-order).

**Tech Stack:** TypeScript, zustand vanilla stores, React 19 chrome, PixiJS 8.24, vitest; Java 25
bridge, Jackson records, JUnit; Playwright scenario tier.

**Spec:** `docs/plans/2026-12-28-expanded-client-design.md` (§6.1, §7). Read it first.

## Global Constraints

- Protocol changes land in `docs/protocol/v1.md` before code (Task 2), additive within v1.
- Exactly one positional answer per XMage ask, through `XmageAnswers`. Nothing in this plan sends
  a second answer to one prompt: every automatic answer is gated on `!prompt.inflight` and
  captures the `promptId` it resolved against, and goes through `actions.answerPrompt`.
- `game.action` sends (`undo`, `prefs`, `skip`) are out-of-band and are not positional answers.
- Tests are deterministic: no assertion may depend on shuffles, draws or AI choices.
- Desktop only. Do not add touch paths.
- Keybinds are fixed; no rebinding UI.
- American English in all copy and comments.
- After any `table` build, run `grep -c carousel table/dist/assets/index-*.js` and expect a
  non-zero count (the silent-empty-bundle check from `CLAUDE.md`).
- Commit after each task, on a feature branch (`expanded-e1-controls`), never on `main`.

## Review Focus

1. **A prompt that changes between decision and send.** An automatic pass decided for prompt N
   must never answer prompt N+1. Pinned in Task 5 (`drops a verdict when the prompt moved on`).
2. **Floating mana.** Auto-passing with mana in the pool makes XMage ask "mana will be lost";
   the player must see that ask, and Auto Pass must not have caused it. Pinned in Task 5.
3. **Full Control toggled mid-ask.** Turning it on while a priority ask is pending must leave
   that ask unanswered; turning it off must not retroactively pass it without a fresh look.
   Pinned in Task 5.
4. **Typing in a text field.** Space, Enter, Z, L, Q and a bare Ctrl must do nothing while an
   input, textarea or select has focus (the chooseOption search box, the lobby). Pinned in Task 7.
5. **A tap the engine refuses mid Quick Tap.** The remaining queued taps must stop, not land on
   whatever prompt comes next. Pinned in Task 8.

## File Structure

| File | Responsibility |
|---|---|
| `docs/protocol/v1.md`, `docs/protocol/samples/game.action.{undo,prefs}.json` | Wire contract for the two new actions |
| `bridge/.../proto/GameAction.java` | `Undo`, `Prefs` action records |
| `bridge/.../xmage/SeatPrefs.java` (new) | Pure: prefs + auto-mana flag → XMage `UserData` |
| `bridge/.../xmage/SeatSession.java`, `game/SeatPump.java` | Send `UserData`; handle the two actions |
| `packages/core/src/protocol/protocol.ts`, `codec.ts` | TS mirror of the two actions |
| `packages/core/src/stores/settings.ts` | Persisted toggles and stops (shape v4) |
| `packages/core/src/stores/controls.ts` (new) | Session-only control state: Full Control, Pass Until Response, tap queue |
| `packages/core/src/state/prefs.ts` (new) | `effectivePrefs` + `wirePrefsSync` |
| `packages/core/src/state/autopass.ts` (new) | Auto Pass and Pass Until Response verdicts + wiring |
| `packages/core/src/state/autoreplace.ts` (new) | Replacement-effect auto-answer |
| `packages/core/src/state/quicktap.ts` (new) | Float All source selection + the paced tap queue |
| `packages/core/src/state/shortcuts.ts`, `net/actions.ts` | New keys and actions |
| `table/src/chrome/SettingsPanel.tsx`, `PhaseStrip.tsx`, `FullControlBadge.tsx` (new) | Chrome |
| `table/src/chrome/shortcuts.ts`, `chrome/modifier-keys.ts` (new) | Key wiring; Ctrl tap/hold and Q tap/hold detection |
| `scenarios/controls-*.yaml`, `e2e/scenarios/controls.spec.ts`, `bridge/.../live/PrefsScenarioTest.java` | Deterministic end-to-end checks |

---

### Task 1: Upgrade Pixi to 8.24

**Files:** Modify `table/package.json`, `package-lock.json`.

- [ ] **Step 1:** Set `"pixi.js": "^8.24.0"` in `table/package.json`; run `npm install` at the repo root.
- [ ] **Step 2:** Run `npm test`. Expected: core and table suites pass with the same counts as before the change (record the counts in the commit body).
- [ ] **Step 3:** Run `cd table && npm run build && grep -c carousel dist/assets/index-*.js`. Expected: exit 0 and a non-zero count.
- [ ] **Step 4:** Run `cd table && npm run shoot` and open the PNG. Expected: the demo table renders as before (felt, four quadrants, cards with art or text frames, hand fan). Fix any API breakage in `table/src/render/` before continuing; do not start using new 8.24 APIs.
- [ ] **Step 5:** Commit: `table: upgrade pixi.js to 8.24`.

---

### Task 2: Protocol — `undo` and `prefs` actions

**Files:**
- Modify: `docs/protocol/v1.md` §9 and the §15 mapping table
- Create: `docs/protocol/samples/game.action.undo.json`, `docs/protocol/samples/game.action.prefs.json`
- Modify: `packages/core/src/protocol/protocol.ts`, `packages/core/src/protocol/codec.ts`
- Modify: `bridge/src/main/java/night/bridge/proto/GameAction.java`
- Test: `packages/core/test/codec.test.ts`, `packages/core/test/corpus.test.ts`, `bridge/src/test/java/night/bridge/net/CodecTest.java` (`ProtocolSamplesTest` picks the samples up on its own)

**Interfaces — Produces:**

```ts
// protocol.ts
export type StopStep = 'UPKEEP'|'DRAW'|'PRE_MAIN'|'BEGIN_COMBAT'|'END_COMBAT'|'POST_MAIN'|'END_TURN';
export const STOP_STEPS: readonly StopStep[];          // in turn order, as listed above
export interface Stops { mine: StopStep[]; theirs: StopStep[] }
// added to GameAction['action']:
//   | { kind:'undo' }
//   | { kind:'prefs'; stops: Stops; autoOrderTriggers: boolean }
```

```java
// GameAction.Action
record Undo() implements Action {}
record Prefs(@JsonProperty(required = true) Stops stops,
             @JsonProperty(required = true) boolean autoOrderTriggers) implements Action {
    public record Stops(@JsonProperty(required = true) List<StopStep> mine,
                        @JsonProperty(required = true) List<StopStep> theirs) {}
    public enum StopStep { UPKEEP, DRAW, PRE_MAIN, BEGIN_COMBAT, END_COMBAT, POST_MAIN, END_TURN }
}
```

- [ ] **Step 1: Write the spec text.** In `v1.md` §9 add both kinds to the `GameAction` union with these notes: `undo` → XMage `UNDO`, cancels the seat's in-progress cast or activation and returns mana tapped for it, a no-op when there is nothing to undo, never undoes a land drop. `prefs` → replaces the seat's stops and trigger auto-order; a step outside the seven is `BAD_MESSAGE`; XMage skips empty-stack priority at any of the seven steps without a stop; the three combat steps with priority always ask; applies immediately, mid-game; XMage's defaults (both main phases, both turn kinds; auto-order on) hold until the first `prefs`. Add both rows to the §15 mapping table.
- [ ] **Step 2: Add the samples.**

```json
{ "t": "game.action", "id": "c40", "gameId": "g1", "action": { "kind": "undo" } }
```
```json
{ "t": "game.action", "id": "c41", "gameId": "g1", "action": { "kind": "prefs", "stops": { "mine": ["UPKEEP", "PRE_MAIN", "POST_MAIN"], "theirs": ["END_TURN"] }, "autoOrderTriggers": false } }
```

- [ ] **Step 3: Write failing tests.** TS `codec.test.ts`: `encode` then `decode` round-trips both sample messages unchanged; strict decode rejects `stops.mine: ['CLEANUP']`. Java `CodecTest`: both samples decode to `GameAction.Action.Undo` / `Prefs` with `stops.mine() == [UPKEEP, PRE_MAIN, POST_MAIN]`, `autoOrderTriggers() == false`; a `prefs` with `"mine":["CLEANUP"]` fails to decode.
- [ ] **Step 4:** Run `npm test -w @night/core` and `cd bridge && mvn test -Dtest='CodecTest,ProtocolSamplesTest'`. Expected: the new tests fail (unknown kind).
- [ ] **Step 5:** Implement the TS types and codec cases and the Java records. The Java `switch` in `SeatPump` is exhaustive over the sealed interface, so add two temporary cases that reply `Ack` and do nothing; Task 3 fills them in.
- [ ] **Step 6:** Re-run both commands. Expected: pass.
- [ ] **Step 7:** Commit: `protocol: undo and prefs game actions`.

---

### Task 3: Bridge — undo and seat preferences

**Files:**
- Create: `bridge/src/main/java/night/bridge/xmage/SeatPrefs.java`
- Modify: `bridge/src/main/java/night/bridge/xmage/SeatSession.java`, `bridge/src/main/java/night/bridge/game/SeatPump.java`
- Test: `bridge/src/test/java/night/bridge/xmage/SeatPrefsTest.java`, `bridge/src/test/java/night/bridge/live/PrefsScenarioTest.java`
- Create: `scenarios/controls-upkeep-stop.yaml`

**Interfaces:**
- Consumes: `GameAction.Action.Undo`, `GameAction.Action.Prefs` (Task 2).
- Produces:

```java
public final class SeatPrefs {
    /** XMage's default UserData with only these fields changed. */
    public static UserData toUserData(GameAction.Action.Prefs prefs, boolean autoMana);
}
// SeatSession
public boolean updatePreferences(UserData userData);   // session.updatePreferencesForServer
```

- [ ] **Step 1: Write the failing unit test** `SeatPrefsTest`:

```java
@Test void stopsMapToXmageFlags() {
    var prefs = new Prefs(new Stops(List.of(UPKEEP, POST_MAIN), List.of(END_TURN)), false);
    UserData ud = SeatPrefs.toUserData(prefs, true);
    var mine = ud.getUserSkipPrioritySteps().getYourTurn();
    var theirs = ud.getUserSkipPrioritySteps().getOpponentTurn();
    assertTrue(mine.isUpkeep());  assertTrue(mine.isMain2());
    assertFalse(mine.isMain1());  assertFalse(mine.isDraw());
    assertTrue(theirs.isEndOfTurn()); assertFalse(theirs.isMain1());
    assertFalse(ud.isAutoOrderTrigger());
    assertTrue(ud.isManaPoolAutomatic());
}
@Test void everythingElseKeepsXmageDefaults() {
    UserData ud = SeatPrefs.toUserData(new Prefs(new Stops(List.of(), List.of()), true), false);
    UserData def = UserData.getDefaultUserDataView();
    assertFalse(ud.isManaPoolAutomatic());
    assertEquals(def.confirmEmptyManaPool(), ud.confirmEmptyManaPool());
    assertEquals(def.isPassPriorityCast(), ud.isPassPriorityCast());
    assertEquals(def.isUseFirstManaAbility(), ud.isUseFirstManaAbility());
    assertEquals(def.getAutoTargetLevel(), ud.getAutoTargetLevel());
}
```

(Use the real getter names from `vendor/mage/.../UserData.java`; the point is that every field other than stops, auto-order and `manaPoolAutomatic` equals the default view's.)

- [ ] **Step 2:** Run `cd bridge && mvn test -Dtest=SeatPrefsTest`. Expected: fails to compile.
- [ ] **Step 3: Implement.** `SeatPrefs.toUserData` starts from `UserData.getDefaultUserDataView()` and sets the three things. Mapping: `PRE_MAIN`→`main1`, `BEGIN_COMBAT`→`beforeCombat`, `END_COMBAT`→`endOfCombat`, `POST_MAIN`→`main2`, `END_TURN`→`endOfTurn`. Why `autoMana` is a parameter: XMage's `UserData.update` overwrites `manaPoolAutomatic` from whatever is sent, so the pump must carry the seat's last `AutoMana` choice (default `true`) and pass it in, or a `prefs` would silently re-enable auto-payment.
- [ ] **Step 4:** In `SeatPump`: remember the last `AutoMana(enabled)` in a field owned by the pump's executor. `Undo` → `answers.action(PlayerAction.UNDO)`. `Prefs` → `seatSession.updatePreferences(SeatPrefs.toUserData(prefs, autoMana))`; reply `Err BAD_MESSAGE` if it returns false. AI seats never receive these (they have no client).
- [ ] **Step 5:** Run `cd bridge && mvn test`. Expected: all pass.
- [ ] **Step 6: Scenario-tier check that a stop applies mid-game.** `scenarios/controls-upkeep-stop.yaml`: the human seat on turn 2 or later with an empty board and an empty stack, opponents passive (follow the `scenario` skill and an existing file such as `scenarios/two-targets.yaml` for the format). `PrefsScenarioTest` (modeled on `ScenarioLiveTest`): run a full turn cycle with default prefs and assert the human seat receives **no** priority prompt whose state step is `UPKEEP`; then send `prefs` with `mine:[UPKEEP, PRE_MAIN, POST_MAIN]`, run to the seat's next turn, and assert it **does** receive a priority prompt with step `UPKEEP`.
- [ ] **Step 7:** Run `npm run scenario:up`, then `cd bridge && mvn -Pscenario test -Dtest=PrefsScenarioTest`. Expected: pass. **If the second assertion fails, stop and report**: it means XMage does not apply preferences mid-game, and the design's fallback (client-side stops) replaces Tasks 3 and 4's sync; do not improvise it.
- [ ] **Step 8:** Commit: `bridge: undo action and per-seat stop preferences`.

---

### Task 4: Core — settings, control state, preference sync

**Files:**
- Modify: `packages/core/src/stores/settings.ts`, `stores/index.ts`, `stores/storage.ts` (no new key), `net/actions.ts`, `src/index.ts`, `src/harness.ts`
- Create: `packages/core/src/stores/controls.ts`, `packages/core/src/state/prefs.ts`
- Test: `packages/core/test/settings.test.ts` (new), `packages/core/test/prefs.test.ts` (new)

**Interfaces — Produces:**

```ts
// stores/settings.ts — SETTINGS_V = 4; older persists are discarded as today
export interface SettingsState {
  keyframesMode: boolean;
  autoTap: boolean;            // default true
  autoOrderTriggers: boolean;  // default true
  autoReplacement: boolean;    // default false
  autoPass: boolean;           // default true
  stops: Stops;                // default { mine: ['PRE_MAIN','POST_MAIN'], theirs: [] }
  phaseStrip: boolean;         // default false
}
export const DEFAULT_SETTINGS: SettingsState;

// stores/controls.ts — never persisted; reset when a game is left
export interface ControlsState {
  fullControlLatched: boolean;
  fullControlHeld: boolean;
  /** Pass Until Response is armed; ids of the stack items present when it was. */
  passUntil?: { stackIds: Id[] };
  /** Quick Tap / Float All: sources still to tap, in order. */
  tapQueue: Id[];
}
export const isFullControl = (c: ControlsState): boolean => c.fullControlLatched || c.fullControlHeld;
// Stores gains `controls`.

// state/prefs.ts
export interface SeatPrefs { stops: Stops; autoOrderTriggers: boolean }
export function effectivePrefs(s: SettingsState, c: ControlsState): SeatPrefs;
export function wirePrefsSync(stores: Stores, send: (p: SeatPrefs) => void): () => void;

// net/actions.ts additions
setSetting<K extends keyof SettingsState>(key: K, value: SettingsState[K]): void;  // persists
toggleStop(turn: 'mine' | 'theirs', step: StopStep): void;                          // persists
setFullControl(patch: Partial<Pick<ControlsState, 'fullControlLatched' | 'fullControlHeld'>>): void;
undo(): Promise<void>;                                                             // game.action undo
```

Decisions:
- `effectivePrefs` returns all seven steps for both turn kinds and `autoOrderTriggers: false` while `isFullControl`; otherwise the settings' values. Stops are emitted in `STOP_STEPS` order so equal sets compare equal.
- `wirePrefsSync` sends once when a game's first state arrives (keyed on `gameId`) and again whenever `effectivePrefs` changes by deep equality. It sends nothing with no game.
- `setSetting('autoTap', v)` also calls the existing `setAutoMana(v)` when a game is live, and `wirePrefsSync`'s game-start hook calls `setAutoMana(settings.autoTap)` so the persisted choice reaches XMage. `stores.game.autoMana` stays the solver's switch.
- `setFullControl` turning Full Control on (either flag, from off) clears `passUntil` and `tapQueue`, and sends `skip cancel` if `state.me.skip` is set.
- The harness (`createCoreHarness`) exposes `setSetting`, so e2e specs can turn `autoPass` off.

- [ ] **Step 1: Write failing tests.**

```ts
// settings.test.ts
it('defaults', () => expect(createSettingsStore(memoryKV()).getState()).toEqual(DEFAULT_SETTINGS));
it('discards a v3 persist', () => { /* kv holds {v:3,keyframesMode:true} → state is DEFAULT_SETTINGS, key removed */ });
it('round-trips through persistSettings', () => { /* set autoPass false + a stop, persist, new store reads them */ });

// prefs.test.ts
it('uses the player stops normally', () =>
  expect(effectivePrefs(DEFAULT_SETTINGS, idle)).toEqual(
    { stops: { mine: ['PRE_MAIN', 'POST_MAIN'], theirs: [] }, autoOrderTriggers: true }));
it('opens every step in Full Control', () => {
  const p = effectivePrefs(DEFAULT_SETTINGS, { ...idle, fullControlHeld: true });
  expect(p.stops.mine).toEqual([...STOP_STEPS]); expect(p.stops.theirs).toEqual([...STOP_STEPS]);
  expect(p.autoOrderTriggers).toBe(false);
});
it('sends once per game and on change only', () => { /* wirePrefsSync: no game → 0 sends; state arrives → 1;
   unrelated store churn → still 1; toggleStop → 2; latch Full Control → 3; unlatch → 4 */ });
```

- [ ] **Step 2:** Run `npm test -w @night/core`. Expected: fail.
- [ ] **Step 3:** Implement stores, `prefs.ts` and the actions.
- [ ] **Step 4:** Run `npm test -w @night/core`. Expected: pass, including the existing suites.
- [ ] **Step 5:** Commit: `core: settings v4, control state, seat preference sync`.

---

### Task 5: Core — Auto Pass and Pass Until Response

**Files:**
- Create: `packages/core/src/state/autopass.ts`
- Modify: `packages/core/src/net/actions.ts`
- Test: `packages/core/test/autopass.test.ts`

**Interfaces:**
- Consumes: `SettingsState`, `ControlsState`, `isFullControl` (Task 4).
- Produces:

```ts
export interface PassContext { state: GameState; settings: SettingsState; controls: ControlsState }
/** A priority ask offers a land, spell or non-mana ability. */
export function hasLegalAction(p: Prompt): boolean;
/** Like hasLegalAction, but only 'cast' and 'ability' entries count. */
export function hasResponse(p: Prompt): boolean;
export function autoPassVerdict(p: Prompt, ctx: PassContext): 'pass' | 'hold';
export function passUntilVerdict(p: Prompt, ctx: PassContext): 'pass' | 'stop';
export function wireAutoPass(
  stores: Stores, answer: (promptId: number, a: AnswerValue) => void): () => void;
// actions
passUntilResponse(): void;   // arm + pass the pending plain priority ask
```

The pass answer is the one `promptControls` uses: `{ type: 'confirm', value: false }`.

Rules (each is a test):

`autoPassVerdict` is `'pass'` only if **all** hold; otherwise `'hold'`:
1. `p.kind === 'priority'` and `p.combat === undefined`
2. `settings.autoPass` and not `isFullControl(controls)`
3. `controls.tapQueue` is empty
4. not `hasLegalAction(p)`
5. the seat's mana pool is empty (read it the way `state/mana.ts` does)
6. `state.turn.step` is defined
7. not (the stack is empty **and** the step is a stop for this turn kind, where "mine" means `state.turn.activePlayerId === state.me.playerId`)

`passUntilVerdict` (only consulted while `controls.passUntil` is set) is `'pass'` only if **all** hold; otherwise `'stop'`:
1. `p.kind === 'priority'` and `p.combat === undefined`
2. the seat's mana pool is empty
3. rule 7 above does not apply (a stop ends it)
4. not (some stack item's `id` is absent from `passUntil.stackIds`, its `controllerId !== state.me.playerId`, and `hasResponse(p)`). A stack item with no `controllerId` counts as not yours.

`wireAutoPass`, on every prompt-store change with a `pending` prompt and `!inflight`:
- if `passUntil` is set: `'pass'` → answer; `'stop'` → clear `passUntil` and fall through to Auto Pass only if the stop reason was not rule 4 (a response is available: the player must be asked).
- else `autoPassVerdict === 'pass'` → answer.
- Answer with the `promptId` read at decision time, synchronously in the subscription callback.
- Any pending prompt that is not a plain priority ask clears `passUntil`.
- It also re-evaluates when `settings` or `controls` change (toggling Auto Pass on, or Full Control off, with an ask pending).

`passUntilResponse()`: only when the pending prompt is a plain priority ask, not inflight, and Full Control is off: set `passUntil = { stackIds: state.stack.map(s => s.id) }` and answer the pass. With `passUntil` already set it disarms instead (Enter toggles).

- [ ] **Step 1: Write the failing tests** in `autopass.test.ts`. Build fixtures with a helper `ctx(overrides)` and `priority(playable, extra?)`. One `it` per numbered rule above, plus:

```ts
it('mana abilities alone are not a legal action', () =>
  expect(hasLegalAction(priority({ land1: [{ kind: 'mana', text: '{T}: Add {G}' }] }))).toBe(false));
it('a land drop is a legal action but not a response', () => {
  const p = priority({ c1: [{ kind: 'play', text: 'Play Forest' }] });
  expect(hasLegalAction(p)).toBe(true); expect(hasResponse(p)).toBe(false);
});
it('passes an empty-handed ask in a combat step', /* step DECLARE_ATTACKERS, empty stack → 'pass' */);
it('holds at a stop on an empty stack, passes there when the stack is not empty', ...);
it('Pass Until Response passes my own upkeep with an instant in hand', ...);
it('Pass Until Response stops for an opponent spell I can answer', ...);
it('Pass Until Response keeps passing an opponent spell I cannot answer', ...);
it('Pass Until Response ignores my own new stack objects', ...);
it('a non-priority prompt disarms Pass Until Response', ...);
// Review Focus 1–3
it('drops a verdict when the prompt moved on', /* answer spy receives each promptId at most once,
   and never a promptId other than the pending one at call time */);
it('holds with floating mana even with nothing playable', ...);
it('turning Full Control on leaves the pending ask unanswered; turning it off re-evaluates it', ...);
it('never answers while inflight', ...);
```

- [ ] **Step 2:** Run `npm test -w @night/core -- autopass`. Expected: fail.
- [ ] **Step 3:** Implement `autopass.ts` and `passUntilResponse`.
- [ ] **Step 4:** Run `npm test -w @night/core`. Expected: pass.
- [ ] **Step 5:** Commit: `core: auto pass and pass until response`.

---

### Task 6: Core — replacement-effect auto-answer; Full Control gates the mana solver

**Files:**
- Create: `packages/core/src/state/autoreplace.ts`
- Modify: `packages/core/src/state/automana.ts` (the solver's "toggle on" predicate)
- Test: `packages/core/test/autoreplace.test.ts`, `packages/core/test/automana.test.ts`

**Interfaces — Produces:**

```ts
/** XMage's replacement-order ask, as the bridge delivers it. */
export function isReplacementOrderAsk(p: Prompt): boolean;
export function wireAutoReplacement(
  stores: Stores, answer: (promptId: number, a: AnswerValue) => void): () => void;
```

- `isReplacementOrderAsk`: `p.kind === 'chooseOption'` and `p.message` starts with `Choose replacement effect to resolve first` (XMage `HumanPlayer.java:142`; the bridge folds the sub-message into `message`, so match the prefix).
- `wireAutoReplacement` answers `{ type: 'option', key: p.options[0].key }` when `settings.autoReplacement`, not Full Control, not inflight, and at least one option exists.
- The auto-mana solver treats Full Control as "toggle off" (it leaves `autoPay` undefined and does not click). XMage's own auto-payment is left alone.

- [ ] **Step 1: Write failing tests:** answers the first option's key for the replacement ask; ignores a `chooseOption` with any other message; does nothing with the setting off, in Full Control, or inflight; `automana.test.ts` gains `stands aside in Full Control` (a payMana ask the solver would otherwise click gets zero clicks while `fullControlLatched`).
- [ ] **Step 2:** Run `npm test -w @night/core`. Expected: the new tests fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test -w @night/core`. Expected: pass.
- [ ] **Step 5:** Commit: `core: auto-choose replacement effects; Full Control pauses the mana solver`.

---

### Task 7: Keys — Arena pass keys, undo, Full Control, phase strip toggle

**Files:**
- Modify: `packages/core/src/state/shortcuts.ts`, `table/src/chrome/shortcuts.ts`, `table/src/app.ts`
- Create: `table/src/chrome/modifier-keys.ts`
- Test: `packages/core/test/shortcuts.test.ts`, `table/src/chrome/modifier-keys.test.ts`

**Interfaces — Produces:**

```ts
// core shortcuts.ts
export type ShortcutEffect =
  | { do: 'answer'; promptId: number; answer: AnswerValue }
  | { do: 'action'; action: GameActionValue }
  | { do: 'control'; control: 'passUntilResponse' | 'togglePhaseStrip' };
export function resolveShortcut(
  key: string, prompt: PromptStoreState, gameOver: boolean, mods?: { shift: boolean }): ShortcutEffect | undefined;

// table modifier-keys.ts — pure reducers over key events, no DOM
export type CtrlEvent = { type: 'down' | 'up'; key: string; shift: boolean };
export type CtrlOutput = 'toggleLatch' | 'holdStart' | 'holdEnd' | undefined;
export function createCtrlTracker(): (e: CtrlEvent) => CtrlOutput;
export type QOutput = 'floatAll' | 'quickTapStart' | 'quickTapEnd' | undefined;
export function createQTracker(now: () => number): (e: { type: 'down' | 'up'; repeat: boolean }) => QOutput;
```

Key table (`resolveShortcut`):

| Key | Effect |
|---|---|
| `' '` | unchanged: `fire(controls.pass)` |
| `Enter`, no shift | `fire(controls.primary)` if a primary exists; else, on a plain priority ask (`controls.pass` present), `{do:'control', control:'passUntilResponse'}` |
| `Enter` + shift | `{do:'action', action:{kind:'skip', mode:'endOfTurn'}}` |
| `z` / `Z` | `{do:'action', action:{kind:'undo'}}` |
| `l` / `L` | `{do:'control', control:'togglePhaseStrip'}` |
| `Escape`, `F4`, `F6`, `a`/`A` | unchanged |

Tracker rules:
- **Ctrl:** a Ctrl `down` then Ctrl `up` with no other key `down` in between → `toggleLatch`. Any other key while Ctrl is down cancels the tap. Shift held together with Ctrl (either order) → `holdStart` once; releasing either → `holdEnd`, and that sequence never yields `toggleLatch`.
- **Q:** `down` (non-repeat) starts a 250 ms window. `up` inside the window followed by a second `down` within 300 ms of the first `up` → `floatAll`. Still held when the window ends → `quickTapStart`, and its `up` → `quickTapEnd`. A single short tap yields nothing.

Wiring in `table/src/chrome/shortcuts.ts`:
- The existing guard `e.ctrlKey || e.metaKey || e.altKey || isTextInput(e.target)` stays in front of `resolveShortcut`; pass `{ shift: e.shiftKey }`.
- Add a `keyup` listener. Feed Ctrl/Shift/any-key events to the Ctrl tracker and `q` events to the Q tracker, both skipped entirely when `isTextInput(e.target)`; on window `blur`, emit `holdEnd`/`quickTapEnd` if active.
- `toggleLatch` → `appActions.setFullControl({ fullControlLatched: !current })`; `holdStart`/`holdEnd` → `fullControlHeld`.
- `passUntilResponse` → `appActions.passUntilResponse()`; `togglePhaseStrip` → `setSetting('phaseStrip', !current)`.
- `Escape` disarms `passUntil` first when it is armed (before decline and camera release).
- Q outputs call the Task 8 actions.
- `table/src/app.ts`: call `wireAutoPass`, `wireAutoReplacement`, `wirePrefsSync` (sending through `appActions.sendGameAction({kind:'prefs', ...})`) next to `wireAutoManaSolver`.

- [ ] **Step 1: Write failing tests.** `shortcuts.test.ts`: one case per table row, including "Enter with a confirm pending fires the primary, not Pass Until Response" and "Enter with no prompt does nothing". `modifier-keys.test.ts`: bare Ctrl tap → `toggleLatch`; Ctrl+C → nothing; Ctrl down, Shift down → `holdStart`, Shift up → `holdEnd`, Ctrl up → nothing; Q double-tap → `floatAll`; Q held 300 ms → `quickTapStart` then `quickTapEnd`; single Q tap → nothing; key repeat events ignored. Review Focus 4: a component test (or a jsdom test of the listener) that Space, Enter, Z, L, Q and bare Ctrl dispatched with an `<input>` as target call no action.
- [ ] **Step 2:** Run `npm test`. Expected: the new tests fail.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: pass.
- [ ] **Step 5:** Commit: `table: Arena pass keys, undo, Full Control and phase strip keys`.

---

### Task 8: Quick Tap and Float All Mana

**Files:**
- Create: `packages/core/src/state/quicktap.ts`
- Modify: `packages/core/src/net/actions.ts`, `table/src/scene/TableScene.ts` (selection while Q is held, pending-tap look), `table/src/chrome/shortcuts.ts`
- Test: `packages/core/test/quicktap.test.ts`

**Interfaces:**
- Consumes: `ControlsState.tapQueue` (Task 4), `sourceProduction` (`state/automana.ts`), the Q tracker (Task 7).
- Produces:

```ts
/** My untapped permanents the pending priority ask lists with a 'mana' action and whose
 *  production needs no choice (sourceProduction returns exactly one alternative). Board order. */
export function floatAllSources(state: GameState, p: Prompt): Id[];
/** Subset of `picked` that the pending priority ask lists with a 'mana' action. */
export function quickTapSources(p: Prompt, picked: Id[]): Id[];
export function wireTapQueue(
  stores: Stores, answer: (promptId: number, a: AnswerValue) => void): () => void;
// actions
floatAllMana(): void;            // tapQueue = floatAllSources(...)
quickTap(picked: Id[]): void;    // tapQueue = quickTapSources(...)
// TableScene
beginQuickTapSelect(): void;     // clicks and drags over my permanents collect ids instead of acting
endQuickTapSelect(): Id[];       // returns the collected ids, clears the selection
```

`wireTapQueue`, on each prompt-store change:
- Pending prompt is a plain priority ask, not inflight, queue non-empty → pop the head. If that id still has a `mana` entry in `playable`, answer `{ type: 'object', objectId }`; if not, **clear the whole queue** (the engine refused it or the board changed).
- Pending prompt of any other kind while the queue is non-empty → clear the queue and leave the prompt to the player (a mana-ability picker, a "mana will be lost" confirm).
- Both actions do nothing unless a plain priority ask is pending. They work in Full Control too. `autoPassVerdict` rule 3 keeps Auto Pass out of the way while the queue drains.

Presentation: the scene shows every queued source as tapped-pending the moment it is queued (rotate to the tapped pose at reduced opacity, one shared tween), and drops that look per card when state confirms the tap or the queue is cleared. No per-card tap animation plays for a queued source.

- [ ] **Step 1: Write failing tests** in `quicktap.test.ts`: `floatAllSources` returns basics and single-color rocks, skips a tapped land, skips a dual land (two alternatives), skips an opponent's land, skips a source the ask does not list; `quickTapSources` filters picked ids to listed mana sources; the queue sends exactly one answer per priority ask and waits for the next ask before the next; Review Focus 5: `stops the queue when a queued source is no longer tappable` (second ask arrives without that id in `playable` → zero further answers, queue empty) and `stops the queue on a non-priority prompt`.
- [ ] **Step 2:** Run `npm test -w @night/core -- quicktap`. Expected: fail.
- [ ] **Step 3:** Implement core, then the scene selection and pending look, then wire Q outputs: `floatAll` → `floatAllMana()`; `quickTapStart` → `scene.beginQuickTapSelect()`; `quickTapEnd` → `quickTap(scene.endQuickTapSelect())`.
- [ ] **Step 4:** Run `npm test`. Expected: pass.
- [ ] **Step 5:** Commit: `table: Quick Tap and Float All Mana`.

---

### Task 9: Chrome — settings panel, phase strip, Full Control badge, Pass button

**Files:**
- Create: `table/src/chrome/SettingsPanel.tsx`, `table/src/chrome/PhaseStrip.tsx`, `table/src/chrome/FullControlBadge.tsx`, `table/src/chrome/phase-strip.ts`
- Modify: `table/src/chrome/GameOverlay.tsx`, `TurnControls.tsx`, `CornerCluster.tsx`, `table/src/styles.css`
- Test: `table/src/chrome/phase-strip.test.ts`

**Interfaces — Produces:**

```ts
// phase-strip.ts — pure view model
export interface StripCell { step: Step; label: string; current: boolean;
                             stoppable: boolean; stop: boolean }
/** One cell per step from UPKEEP to END_TURN (UNTAP and CLEANUP are omitted: no priority).
 *  `stop` reads settings.stops[mine ? 'mine' : 'theirs']; a non-stoppable step has stop:true. */
export function stripCells(state: GameState, stops: Stops): StripCell[];
```

Behavior:
- **Settings panel:** opened from a gear button in `TurnControls` (`data-table="settings"`). Four checkboxes labeled exactly `Auto Tap (for Mana)`, `Auto Order Triggered Abilities`, `Auto Choose Replacement Effects`, `Auto Pass (Priority)`, each calling `setSetting`. Below them a read-only keybind list with the rows from the design's §6.1 table. The auto-mana checkbox and menu item in `TurnControls` are removed (the panel owns it now). Not a backdrop modal: a pop-panel like the concede panel, closed by Esc or an outside click.
- **Phase strip:** rendered under the turn ribbon when `settings.phaseStrip`. One row: it shows the stops for the *current* turn kind, with a small `My turn / Their turns` switch to view and edit the other kind. Clicking a stoppable cell calls `toggleStop`. Cells carry `data-table="phase-<STEP>"` and `aria-pressed`.
- **Full Control badge:** visible while `isFullControl`, text `Full Control`, `data-table="full-control"`; clicking it clears the latch.
- **Pass button:** unchanged behavior (single pass, same as Space). While `passUntil` is armed it reads `Passing… (Enter)` and clicking it disarms. Update the F4 hint in the skip menu to `Shift+Enter / F4`.

- [ ] **Step 1: Write failing tests** for `stripCells`: 11 cells in order `UPKEEP … END_TURN`; the current step is marked; on my turn with default stops `PRE_MAIN` and `POST_MAIN` have `stop:true` and `UPKEEP` has `stop:false`; on an opponent's turn every stoppable cell is `stop:false`; `DECLARE_ATTACKERS`, `DECLARE_BLOCKERS`, `FIRST_COMBAT_DAMAGE`, `COMBAT_DAMAGE` are `stoppable:false, stop:true`; with `state.turn.step` undefined no cell is current.
- [ ] **Step 2:** Run `npm test -w @night/table`. Expected: fail.
- [ ] **Step 3:** Implement the view model and the three components; mount them in `GameOverlay`.
- [ ] **Step 4:** Run `npm test`, then `cd table && npm run build && grep -c carousel dist/assets/index-*.js`. Expected: pass, non-zero.
- [ ] **Step 5:** Commit: `table: settings panel, phase strip, Full Control badge`.

---

### Task 10: End-to-end scenarios and the existing live tiers

**Files:**
- Create: `scenarios/controls-instant.yaml`, `e2e/scenarios/controls.spec.ts`
- Modify: `e2e/driver.ts` or `e2e/scenario.ts` only if a helper is missing

Boards (deterministic; follow the `scenario` skill):
- `controls-instant.yaml`: the human seat on its own first main phase with four untapped Islands and a Divination in hand; opponents passive with empty hands.

Spec cases, each an independent test:
1. **Undo:** start casting Divination (drag or harness action), tap one Island for it, press Z. Expect: Divination is back in hand, all four Islands untapped, a plain priority ask pending.
2. **Auto Pass holds when you can act, and Float All:** with default settings, the first-main priority ask stays pending (Divination is castable). Press Q twice. Expect all four Islands tapped, four blue mana floating, and the priority ask still pending (floating mana holds Auto Pass).
3. **Stops open a window:** click `phase-UPKEEP` on the strip (press L first). Pass the turn (Shift+Enter). Expect, on the seat's next turn, a priority ask while the ribbon reads Upkeep.
4. **Full Control:** press and release Ctrl. Expect the `full-control` badge; pass once with Space and expect the next ask to arrive at the very next step rather than being skipped.

- [ ] **Step 1:** Write the scenario and the spec.
- [ ] **Step 2:** Run `npm run scenario:up` then `npm run e2e:scenarios`. Expected: the four new tests and the three existing scenario specs pass.
- [ ] **Step 3: Existing tiers.** With XMage, the bridge and the table dev server up, run `npx playwright test -c e2e/playwright.config.ts two-browser` and `npm run e2e:table`. Auto Pass now answers prompts the auto-player used to answer itself. Expected: green. If the auto-player's coverage goals drop because prompts vanish before it sees them, have its setup call the harness `setSetting('autoPass', false)` and say so in the commit; do not weaken any assertion.
- [ ] **Step 4:** Delete `e2e/touch.spec.ts` only if it now fails for reasons unrelated to this plan's code; otherwise leave it (phone support is dropped by the design, but removing touch code is E4's job).
- [ ] **Step 5:** Run `cd bridge && mvn test` and `npm test` one last time. Expected: pass.
- [ ] **Step 6:** Commit: `e2e: controls scenarios`.

---

## Not in this plan

Chat on T and ping on Tab (E2), moving cards (E3), anything 3D (E4), land-drop undo (dropped),
key rebinding (dropped), removing phone and touch code (E4).
