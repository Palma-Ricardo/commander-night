# Expanded Client E2 — Social Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chat in its own panel on T, a Tab ping every seat sees and hears, and sound effects with volume and mute.

**Architecture:** Ping is the first bridge-owned relay: a new client message the bridge rate-limits per seat and fans out to every seat's pump; it never touches XMage. Sound is a pure function from the semantic event stream to cue names (core), played by a thin `@pixi/sound` board (table). Chat needs no wire change; its UI moves out of the log panel.

**Tech Stack:** Java 25 bridge (records, Jackson), `@night/core` (zustand vanilla stores, vitest), `table/` (PixiJS 8.24, React chrome, `@pixi/sound`), Playwright.

**Spec:** `docs/plans/2026-12-28-expanded-client-design.md` §6.2, §7, §11. Branch `expanded-e2-social`, cut from `expanded-e1-controls`.

## Global Constraints

- Wire-protocol changes land in `docs/protocol/v1.md` first, then code. Additive only; no major bump.
- Ping never reaches XMage. No `session.sendPlayer*`, nothing through `XmageAnswers`.
- One owning executor per piece of mutable state: a ping reaches a seat only through that seat's `SeatPump` executor.
- Tests are deterministic. No `Math.random`, no wall-clock sleeps in unit tests; clocks are injected.
- Keybinds are fixed: T toggles chat, Tab pings. Neither fires while a text input has focus.
- Desktop only. American English in code comments, copy and docs.
- `table/vite.config` keeps `resolve.dedupe: ['react', 'react-dom']`. After a build, `grep -c carousel table/dist/assets/index-*.js` must be ≥ 1.
- Sound files are the eleven CC0 files already in `table/public/sounds/` (see its `README.md`). Add no others.
- Commit trailer: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`. Never push.

## Decisions this plan makes (not in the spec)

1. **Two wire names.** Client sends `table.ping`; the bridge broadcasts `table.pinged` (one Java class per direction, names must differ).
2. **Over the limit: ack and drop.** No new error code. The sender renders only the echo, so a dropped ping simply does not appear.
3. **A table point is seat-relative.** World coordinates differ per viewer (each client puts itself bottom-left), so a point travels as `{seat, u, v}`: `u`,`v` in `[0,1]` inside that seat's quadrant, 0 at the table's center seam and 1 at the outer edge.
4. **Only public cards are pingable by id.** A cursor over a hand card pings nothing.
5. **Seat colors** are red, yellow, blue, white by index in `state.players` (design §6.3), so every viewer agrees.
6. **Settings stop resetting on a version bump.** `parseSettings` fills missing fields from defaults.
7. **Pings skip the idempotency cache**, so spam cannot evict real command replies.

## Review Focus

1. A seat spamming Tab: other seats see at most the limited rate, and the spammer's game commands still get their replies.
2. A ping for a card the receiver cannot place (left the battlefield, unknown id): no throw, ripple falls back to the pinger's nameplate.
3. Sound before any click or key: no console error, no queued burst when audio unlocks.
4. A reconnect or first paint with a large event batch: no sound burst.
5. T, Tab, Esc while typing in chat: T and Tab type or move as text input normally does; Esc closes the panel and returns keys to the game.

---

### Task 1: Protocol and bridge wire types for ping

**Files:**
- Modify: `docs/protocol/v1.md` (new §10.1 "Table relay: ping"; §15 mapping note that it has no XMage counterpart)
- Create: `bridge/src/main/java/night/bridge/proto/TablePing.java`, `TablePinged.java`, `PingTarget.java`
- Modify: `bridge/src/main/java/night/bridge/proto/ClientMsg.java`, `ServerMsg.java`, `Msg.java`
- Create: `docs/protocol/samples/table.ping.card.json`, `table.ping.point.json`, `table.pinged.card.json`, `table.pinged.point.json`
- Test: `bridge/src/test/java/night/bridge/net/ProtocolSamplesTest.java`, `CodecTest.java`

**Interfaces:**
- Produces (wire, normative):
  ```ts
  type PingTarget = { card: Id } | { seat: Id; u: number; v: number };   // u,v in [0,1]
  { t:'table.ping';   id: string; gameId: Id; target: PingTarget }        // client → server
  { t:'table.pinged'; gameId: Id; playerId: Id; target: PingTarget }      // server → every seat, sender included
  ```
- Produces (Java): `record TablePing(String id, String gameId, PingTarget target) implements ClientMsg`; `record TablePinged(String gameId, String playerId, PingTarget target) implements ServerMsg`; `sealed interface PingTarget permits PingTarget.Card, PingTarget.Point` with `record Card(String card)`, `record Point(String seat, double u, double v)`, deduced by which fields are present.

- [ ] **Step 1:** Write §10.1 in `v1.md`: the shapes above, ack-and-drop over the limit, echo-only rendering, `u`/`v` meaning, "a client ignores a `card` it cannot place", bridge rejects `u`/`v` outside `[0,1]` or a `seat` not in the game with `BAD_MESSAGE`.
- [ ] **Step 2:** Add the four sample files and failing tests: `tablePingCardSampleDecodes`, `tablePingPointSampleDecodes` (decode to the records with exact field values), `assertProduces("table.pinged.card.json", …)`, `assertProduces("table.pinged.point.json", …)`. Run `cd bridge && mvn test -Dtest=ProtocolSamplesTest,CodecTest`; expect compile failure.
- [ ] **Step 3:** Add the records and register both names in `Msg.java` and the `permits` lists.
- [ ] **Step 4:** Run the same command; expect PASS, including `everyMessageTypeHasAWireName`.
- [ ] **Step 5:** Commit `protocol: table.ping / table.pinged`.

### Task 2: Bridge relay and per-seat rate limit

**Files:**
- Create: `bridge/src/main/java/night/bridge/game/PingLimiter.java`
- Modify: `bridge/src/main/java/night/bridge/net/WsEndpoint.java` (`command()` switch, ~125-184), `game/GameCoordinator.java`, `game/SeatPump.java`
- Test: `bridge/src/test/java/night/bridge/game/PingLimiterTest.java`, `net/WsEndpointTest.java`

**Interfaces:**
- Consumes: Task 1 records; `GameCoordinator.seats()` and `record Seat(userId, displayName, xmage, pump)`; `SeatPump.sink`, its executor, its `playerId`.
- Produces:
  - `final class PingLimiter { PingLimiter(int burst, Duration refill, LongSupplier nanoClock); boolean tryAcquire(); }` — token bucket, one per seat. Defaults `burst = 4`, `refill = 750 ms`, as named constants.
  - `void GameCoordinator.broadcastPing(TablePinged msg)` — enqueues `sink.send(msg)` on each seat's pump executor.
  - `void SeatPump.deliver(ServerMsg msg)` — runs `sink.send(msg)` on the pump's executor.

- [ ] **Step 1:** `PingLimiterTest` with a fake clock: 4 acquires succeed, 5th fails; after 750 ms one more succeeds; after 10 s only 4 succeed in a row (bucket caps at burst).
- [ ] **Step 2:** `WsEndpointTest` additions, using the existing real-socket `Client` helper: `table.ping` to an unknown game replies `UNKNOWN_GAME`; a point with `u = 1.5` replies `BAD_MESSAGE`; a point whose `seat` is not in the game replies `BAD_MESSAGE`. If the test class has a started two-seat game fixture, also: seat A pings, both sockets receive `table.pinged` with A's `playerId`; A sends 6 at once, B receives exactly 4 and A gets 6 acks. If no such fixture exists, cover that pair with a `GameCoordinator`-level test using recording sinks and say so in the report.
- [ ] **Step 3:** Run; expect FAIL.
- [ ] **Step 4:** Implement. The `TablePing` case validates, asks the sender seat's limiter, always acks a valid ping, and broadcasts only when a token was taken. It does not go through `IdemCache`.
- [ ] **Step 5:** `cd bridge && mvn test`; expect all pass (470 + new).
- [ ] **Step 6:** Commit `bridge: relay table.ping to every seat, rate-limited per seat`.

### Task 3: Core — ping types, store, action, seat colors

**Files:**
- Modify: `packages/core/src/protocol/protocol.ts`, `commands.ts`, `codec.ts` (`serverChecks`), `net/route.ts`, `net/actions.ts` (`resetGameStores` too), `stores/index.ts`
- Create: `packages/core/src/stores/pings.ts`, `packages/core/src/state/seat-colors.ts`
- Test: `packages/core/test/corpus.test.ts` (`SERVER_TYPES`, `builders`, the count), `route.test.ts`, `actions.test.ts`, new `seat-colors.test.ts`

**Interfaces:**
- Produces:
  - Types `PingTarget`, `TablePing`, `TablePinged` matching Task 1.
  - `commands.tablePing(ctx: CommandContext, opts: { gameId: Id; target: PingTarget }): TablePing`
  - `interface Ping { n: number; playerId: Id; target: PingTarget }`; `PingsState { pings: Ping[]; count: number }`; `createPingsStore()`. `route` appends on `table.pinged` for the current game (`inCurrentGame`), `n = ++count`, keeping the last 16.
  - `actions.ping(target: PingTarget): Promise<void>`
  - `SEAT_COLORS = ['#e5484d', '#f5d90a', '#3e8ef7', '#f2f2f2'] as const`; `seatColor(state: GameState, playerId: Id): string` — index in `state.players`, modulo 4; unknown id returns the last.

- [ ] **Step 1:** Failing tests: corpus round-trips the four samples; `route` on `table.pinged` appends with increasing `n` and ignores another game's id; 20 pings leave 16; `actions.ping` sends a `table.ping` carrying the current game id; `seatColor` returns the four colors in `players` order regardless of which seat is `me`.
- [ ] **Step 2:** `npm test -w @night/core`; expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run; expect PASS.
- [ ] **Step 5:** Commit `core: table ping store, action and seat colors`.

### Task 4: Table — Tab pings, ripple in seat color

**Files:**
- Create: `table/src/layout/seat-point.ts`
- Modify: `table/src/scene/TableScene.ts`, `table/src/render/Effects.ts`, `table/src/chrome/shortcuts.ts`, `table/src/chrome/TableCanvas.tsx`, `table/src/tuning.ts`
- Test: `table/test/seat-point.test.ts`, `table/test/shortcuts.test.ts`

**Interfaces:**
- Consumes: `seatLayouts(state)` (`layout/world.ts:321`, `.player/.quadrant/.corner`), `screenToWorld`/`worldToScreen` (`camera/camera.ts`), `Effects.dustRing` as the pattern (`render/Effects.ts:133`), `worldPointOf(id)` and `seatPoint(playerId, state)` in `TableScene`, Task 3's `actions.ping`, `seatColor`, pings store.
- Produces:
  - `worldToSeatPoint(layouts, world: Point): { seat: Id; u: number; v: number } | undefined` — undefined off the felt.
  - `seatPointToWorld(layouts, p): Point | undefined` — undefined for an unknown seat.
  - `TableScene.pingTargetAtPointer(): PingTarget | undefined` — a public card under the cursor → `{card}`; a hand card → undefined; otherwise the felt point; pointer off canvas → undefined.
  - `TableScene.showPing(ping: Ping, state: GameState): void`
  - `Effects.pingRipple(world: Point, color: string): void` — expanding ring, about 900 ms (`tuning.ts`).

- [ ] **Step 1:** Failing tests. `seat-point`: for each of the four seats, `seatPointToWorld(worldToSeatPoint(p))` returns `p` within 1e-6; the same `{seat,u,v}` resolved against two layouts with different `me` lands inside that seat's quadrant in both, at the same distance from the center seam; `u`,`v` stay in `[0,1]`. `shortcuts`: Tab calls the ping handler and `preventDefault`s; Tab with a text input focused does neither; Tab works at game over.
- [ ] **Step 2:** `npm test -w table`; expect FAIL.
- [ ] **Step 3:** Implement. Tab is handled in `table/src/chrome/shortcuts.ts` before `resolveShortcut` (which returns undefined at game over). `TableCanvas` subscribes to the pings store and calls `scene.showPing` for each `n` it has not shown; pings present when the canvas mounts are skipped. `showPing` resolves a card through `worldPointOf`, falling back to `seatPoint(ping.playerId, state)`.
- [ ] **Step 4:** Run; expect PASS. `npm run build -w table` and the `carousel` grep.
- [ ] **Step 5:** Commit `table: Tab pings the card or point under the cursor`.

### Task 5: Core — sound settings and cues

**Files:**
- Modify: `packages/core/src/stores/settings.ts`
- Create: `packages/core/src/state/sound-cues.ts`
- Test: `packages/core/test/settings.test.ts`, `actions.test.ts:338` (the `v`), new `sound-cues.test.ts`

**Interfaces:**
- Produces:
  - `SettingsState` gains `volume: number` (default `0.6`) and `muted: boolean` (default `false`); `SETTINGS_V = 5`. `parseSettings` keeps every stored field of the right type, fills the rest from `DEFAULT_SETTINGS`, and clamps `volume` to `[0,1]`; unparseable JSON still returns defaults.
  - `type SoundCue = 'shuffle' | 'turn' | 'damage' | 'tap' | 'cast'`
  - `soundCues(events: GameEvent[], state: GameState): SoundCue[]` — each cue at most once, in first-occurrence order:
    - `shuffle` → `shuffle` (any player)
    - `tap` → `tap` (`untap` is silent)
    - `move` with `to: 'stack'` and `verb: 'cast'` → `cast`
    - `damage` whose `targetId` is `state.me.playerId`, or `life` for me with `to < from` → `damage`
    - `step` that begins a turn (the turn's first step) with `activePlayerId` equal to me → `turn`

- [ ] **Step 1:** Failing tests: a stored v4 blob keeps its stops and gains `volume: 0.6, muted: false`; `volume: 7` clamps to 1, `volume: "x"` becomes 0.6; one test per cue rule including its negative (untap, another player's damage, life gain, an opponent's turn start, a non-cast move to the stack); twelve tap events yield one `tap`; an empty array yields `[]`.
- [ ] **Step 2:** `npm test -w @night/core`; expect FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run; expect PASS.
- [ ] **Step 5:** Commit `core: sound settings and event-to-cue mapping`.

### Task 6: Table — sound board, wiring, settings controls

**Files:**
- Modify: `table/package.json` (add `@pixi/sound`, exact version), `table/src/chrome/TableCanvas.tsx`, `table/src/chrome/SettingsPanel.tsx`, `table/src/styles.css`
- Create: `table/src/audio/sound-board.ts`, `table/src/audio/variants.ts`
- Add to git: `table/public/sounds/*` (already in the worktree)
- Test: `table/test/variants.test.ts`, `table/test/sound-board.test.ts`

**Interfaces:**
- Consumes: Task 5 `soundCues`, settings; Task 3 pings store. Read the `pixijs-skills:pixijs-sound` skill before writing any `@pixi/sound` code.
- Produces:
  - `VARIANTS: Record<SoundCue | 'ping', string[]>` — `shuffle: ['shuffle']`, `turn: ['turn']`, `damage: ['damage-1','damage-2']`, `tap: ['tap-1','tap-2','tap-3']`, `cast: ['cast-1','cast-2','cast-3']`, `ping: ['ping']`; files at `/sounds/<name>.ogg`.
  - `nextVariant(cue, counters: Map<string, number>): string` — round-robin, no randomness.
  - `createSoundBoard(player: { play(name: string, volume: number): void }): { play(cue: SoundCue | 'ping'): void; setVolume(v: number): void; setMuted(m: boolean): void }` — the `@pixi/sound` adapter is the only code that touches the library, so the board is testable in node.

- [ ] **Step 1:** Failing tests: `nextVariant('tap')` cycles `tap-1, tap-2, tap-3, tap-1`; a muted board never calls `player.play`; volume 0.25 is passed through; unmuting restores it.
- [ ] **Step 2:** `npm test -w table`; expect FAIL.
- [ ] **Step 3:** Implement. In `TableCanvas.paint()`, inside the `lastAppliedSeq` gate (not in `playJuice`, which is skipped under reduced motion), play `soundCues(events, state)`; skip the first paint after mount and any paint that follows a resume. Each new ping in the pings store plays `ping`. Sounds requested before the browser unlocks audio are dropped, not queued. Settings panel: a Volume range input (`data-table="volume"`, 0–100) and a Mute toggle (`data-table="mute"`); the slider blurs on pointer up so game keys keep working.
- [ ] **Step 4:** Run; expect PASS. Build and `carousel` grep.
- [ ] **Step 5:** Commit `table: sound effects with volume and mute` (includes the sound files and their README).

### Task 7: Chat in its own panel on T

**Files:**
- Create: `table/src/chrome/ChatPanel.tsx`, `table/src/chrome/chat-store.ts`
- Modify: `table/src/chrome/LogPanel.tsx` (remove the chat tab, `ChatInput`, the unread badge; keep `useRematchCode`), `GameOverlay.tsx`, `shortcuts.ts`, `SettingsPanel.tsx` (`KEYBINDS`: T, Tab), `styles.css`
- Modify: `e2e/chrome.ts` (`sendChat`, `openChat`), `e2e/resilience.spec.ts:58-69`
- Test: `table/test/shortcuts.test.ts`, `table/test/chat-store.test.ts`

**Interfaces:**
- Consumes: `appStores.log` (`entries`, `unreadChat`), `appActions.sendChat`, `appActions.markChatRead`.
- Produces:
  - `chatStore`: `{ open: boolean }`, `toggleChat()`, `closeChat()`; closed by default, not persisted.
  - `ChatPanel`: `data-table="chat"` with the chat lines (`.log-chat` rows kept) and the input (`.chat-input input` kept); `data-table="chat-toggle"` is always visible and carries `.chat-unread` with the count while the panel is closed and `unreadChat > 0`.
  - Opening focuses the input and calls `markChatRead`; lines arriving while open are marked read. Esc in the input closes the panel and blurs. T is handled before the game-over gate, so post-game chat still opens.
  - The log panel shows game lines only; chat lines no longer appear there.

- [ ] **Step 1:** Failing tests: T toggles `chatStore.open`; T with a text input focused does nothing; T works at game over; `toggleChat` twice returns to closed.
- [ ] **Step 2:** `npm test -w table`; expect FAIL.
- [ ] **Step 3:** Implement. Placement and look are the builder's (design §11); it must not cover the hand, the turn controls, or the log rail at 1600x900 and 1280x720.
- [ ] **Step 4:** Update the e2e helpers: `openChat` presses T (or clicks `chat-toggle`) and waits for `data-table="chat"`; `resilience.spec.ts` asserts `.chat-unread` on `chat-toggle`.
- [ ] **Step 5:** Run unit tests; expect PASS. Build and `carousel` grep.
- [ ] **Step 6:** Commit `table: chat in its own panel, toggled with T`.

### Task 8: Live coverage, screenshots, docs

**Files:**
- Create: `e2e/social.spec.ts`
- Modify: `docs/plans/2026-12-28-expanded-client-design.md` (§10: sounds resolved as found, CC0, Kenney; §7: the two wire names and seat-relative point), `e2e/playwright.config.ts` only if the new spec needs listing

**Interfaces:**
- Consumes: the two-seat setup in `e2e/two-browser.spec.ts:28-53` (`openHome`, `createLobby`, `joinViaLink`, `submitDeckAndReady`, `startGame`, `waitForBoard`).

- [ ] **Step 1:** `e2e/social.spec.ts`, two browsers, one game:
  - Seat A hovers the felt and presses Tab; seat B's pings store gains one entry with A's player id (read through the page hook `e2e/driver.ts` already uses for store state). Seat A's own store gains it too.
  - Seat A presses Tab 8 times in one tick; after 1 s seat B has gained exactly 4.
  - Seat B sends a chat line; seat A's `chat-toggle` shows `.chat-unread`; A presses T, the line is visible, the badge is gone.
  - No console errors on either page.
- [ ] **Step 2:** Bring the stack up (`npm run scenario:up` or XMage + bridge + `npm run dev -w table`), run `npx playwright test -c e2e/playwright.config.ts social two-browser resilience`, then `npm run e2e:scenarios`. Expect all pass. Stop what you started.
- [ ] **Step 3:** Screenshots to `e2e/artifacts/` at 1600x900: chat panel open, chat closed with an unread badge, a ping ripple mid-animation, the settings panel with Volume and Mute.
- [ ] **Step 4:** Update the design doc.
- [ ] **Step 5:** `npm test`, `cd bridge && mvn test`; expect PASS.
- [ ] **Step 6:** Commit `e2e: two-seat ping and chat panel; docs`.

## Not covered by any automated test

- How the sounds actually sound, and whether their levels match. Ricardo listens.
- Audio unlock behavior in Helium.
