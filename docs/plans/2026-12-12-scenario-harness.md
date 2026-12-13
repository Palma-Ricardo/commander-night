# Scenario harness — deterministic board states on the live stack

**Status:** 2026-12-12. All milestones done: S0 (section 10), S1 (11), S2 (12), S3 (13), S4 (14). Opponent-POV scripting (an AI seat that plays a scripted line while the hero watches) is deferred.

## 1. Goal

Open one URL and land on an exact, real board state: named cards in named zones for every seat,
the hero seat holding priority, the full stack live (XMage → bridge → client). From there a human,
a Playwright spec, or an agent driving the built-in browser plays the interaction under test.

Three uses:

- **Feature tests.** "Choosing a creature type works" becomes a hard assert instead of a
  `coverageGoal` that fires only if a game happens to draw Patchwork Banner.
- **Visual review.** Evaluate layouts, animations, and prompt surfaces against boards we choose
  (20 tokens, a crowded stack, a five-target spell) rather than boards we stumble into.
- **Bug repro.** A punch-list item becomes a checked-in scenario file, not a deck plus luck.

Non-goals: replacing the full-game live tier (it stays the invariant soak), a general XMage
scripting language, anything on prod.

## 2. What exists today

| Tool | What it gives | What it can't do |
|---|---|---|
| `?demo` + `npm run shoot` | Static keyframe fixture, no bridge | No real prompts, no rules, hand-written state |
| `Recorder` / `replayJsonl` | Replay of recorded wire traffic | Replays only what a game happened to produce |
| Live tier / `e2e` autoplayer | Real games end to end | Board content is chance |
| `repro-issues.dck` style decks | Biases what gets drawn | Still shuffled, still slow to reach a state |

The gap is a *chosen* state on the *real* stack.

## 3. The XMage mechanism (source-verified, 1.4.63)

XMage ships a test-mode cheat facility. All references are under `vendor/mage`.

- **Enabling.** Server JVM flag `-Dxmage.testMode=true` (`Main.java:73`). Test mode also turns off
  deck validation (`TableController.java:151`) and login password checks (`Session.java:295`).
  Clients can read the flag: `Session.isTestMode()` (`SessionImpl.java:713`).
- **Script.** `mage-server/config/init.txt`, read from disk on every invocation
  (`SystemUtil.executeCheatCommands`, `SystemUtil.java:269`). Format is `[group]` headers followed
  by `zone:Player:Card Name:count` lines. An annotated example ships at
  `vendor/xmage-dist/xmage/mage-server/config/init.example.txt`.
- **Zones.** `hand`, `battlefield`, `graveyard`, `library` (put on top), `exiled`, `commander`,
  `stack` (simple cast, no targets), `token:<TokenClass>`, `emblem:<EmblemClass>`,
  `loyalty:<Card>:<n>`. A set can be pinned with `SET-Card Name`.
- **Players** are matched by exact player name, with aliases `me`/`human` for the invoking seat.
- **Trigger.** `session.cheatShow(gameId, playerId)` (`SessionImpl.java:1549`), a separate RPC,
  not a positional answer. It sets an async flag on that seat's `HumanPlayer`; the game thread
  processes it inside that seat's next (or current) `waitForResponse` (`HumanPlayer.java:387`).
- **Group pick.** Five built-in special groups are always prepended, so there is always more than
  one group and XMage always sends a `GAME_CHOOSE_CHOICE` ask, "Choose commands group to run"
  (`SystemUtil.java:373`). Answering it is a normal one-answer-per-ask exchange.
- **Only `HumanPlayer` implements it.** Every seat on our tables is a HUMAN session, bridge-hosted
  AI included, so any seat can invoke it.

### 3.1 Limits of the cheat format

No tapped state, no counters other than loyalty, no life totals, no attachments, no phase or turn
control, no targets for `stack:`. Cards put onto the battlefield arrive through
`CardUtil.putCardOntoBattlefieldWithEffects`, so they are summoning-sick on the turn they land.
Section 5.4 covers how scenarios reach those states anyway.

### 3.2 The interrupted-ask problem

The cheat runs inside an ask that is already open (typically the seat's priority ask). After it
finishes, `HumanPlayer` loops back to waiting on that same ask and does **not** send it again; the
`firePriorityEvent` call sits outside `waitForResponse`. From the bridge's point of view the choice
ask superseded the priority prompt, got answered, and then nothing is pending: the seat would idle
forever, unless XMage re-fires the ask on its own.

**Settled by S0: it re-fires.** 19–63 ms after the group answer XMage sends a `GAME_UPDATE` with
the new board and then a fresh `GAME_SELECT` for the same seat, built from the post-cheat state.
The bridge needs no held-prompt rebuild; it only has to keep the pre-cheat ask and the group
choice away from the browser.

## 4. Scenario files

Checked in under `scenarios/<name>.yaml`. One file is one board state.

```yaml
name: creature-type-choice
description: Patchwork Banner in hand with mana to cast it; the ETB asks for a creature type.
startAt: { turn: 1, step: main1 }     # default; turn 2 lets creatures attack (see 5.4)
opponents: passive                    # default; 'heuristic' runs the normal AI brain
seats:
  hero:
    battlefield: [Forest x3]
    hand: [Patchwork Banner]
    library: [Llanowar Elves]         # top of library, first listed = drawn first
  ai1:
    battlefield: [Grizzly Bears x2]
  ai2: {}
  ai3: {}
```

- Zones map 1:1 onto the cheat zones in section 3. `Card xN` is count shorthand. `SET-Card` pins a
  printing (useful when art matters for a visual review).
- `hero` is the browser seat. `ai1`–`ai3` are bridge-hosted seats; fewer than three may be listed.
- **Decks.** Every seat gets a stub deck: one commander plus 99 copies of a single basic. Deck
  validation is off in test mode, so this is legal there. Opening hands are therefore seven
  identical basics for everyone, which makes the starting state fully known. A scenario may
  override a seat's deck with `deck: path/to/file.dck` when the test is about a real list.
- **Card availability.** Names must exist in the pinned XMage card DB. The bridge validates every
  name against `CardDb` when it loads the file and rejects the scenario with the unknown names
  listed, rather than letting XMage log a warning and silently skip the line.

## 5. Bridge design

### 5.1 Enabling and the prod guard

New config block, off by default:

```yaml
scenarios:
  enabled: false
  dir: scenarios
  xmageConfigDir: vendor/xmage-dist/xmage/mage-server/config
```

Two independent guards: `scenarios.enabled` must be true, **and** the XMage session must report
`isTestMode()`. If either fails, a scenario request gets `error LOBBY_STATE` naming which one.
Prod's `bridge.yaml` and systemd units are not touched; the test-mode flag exists only in the local
launch command. Because test mode disables password checks and deck validation server-wide, it must
never be set on the prod XMage unit, and the runbook says so.

### 5.2 Requesting a scenario (protocol v1 change)

One optional field on `lobby.create`, added to `docs/protocol/v1.md` §5 first:

```ts
{ t:'lobby.create'; id; format:'commander-ffa'; name?: string; scenario?: string }
```

With `scenario` set, the bridge loads and validates the file at create. The lobby has no
deck/ready phase and seats only its host: the host's `lobby.join` (which carries their display
name, as always) starts the match at once, with the host as `hero` and the AI seats filled. The
client reaches the board through its normal resume handling.

Readiness is signaled by a new server event so tests have a hard edge to wait on:

```ts
{ t:'scenario.ready'; name: string; problems?: string[] }   // sent once, when the board is built
```

`problems` lists requested cards that did not land (or a setup failure); tests assert it is absent.

`NightSnapshot` gains `scenario: { name: string; ready: boolean } | null`.

### 5.3 Setup sequence in the seat pump

A `ScenarioDirector` owns the setup for one game and drives the pumps through three phases. It is
the only code that calls `cheatShow`, and it answers only asks XMage actually sent, each exactly
once through `XmageAnswers`, so the positional-channel rule holds throughout.

1. **Opening, scripted.** While the director is active, every seat's asks are answered in-bridge
   and not forwarded to the browser: starting-player pick → hero (whichever seat XMage asks, it is
   bridge-driven, so the hero always goes first); mulligan → keep.
2. **Apply.** On the hero's first priority ask:
   - Under a process-wide lock, write `init.txt` containing one group `night-<gameId>` with the
     scenario's commands, seat aliases resolved to the real XMage usernames of this game.
   - Call `cheatShow`. Hold the open priority prompt aside instead of presenting it.
   - When the "Choose commands group to run" choice arrives, match the `night-<gameId>` entry and
     answer its key. This ask is consumed internally, like a compound-target replay step.
   - Wait for the `GAME_UPDATE` that `fireUpdatePlayersEvent` sends after the commands run, then
     release the lock. Check the resulting state against the scenario (every requested card
     present in its zone); a mismatch fails the scenario with a `game.log kind:error` listing
     what is missing.
   - XMage then re-fires the hero's priority ask from the new state (S0). The pre-cheat ask is
     dropped unanswered (XMage replaced it), and the re-fired one continues the sequence. No
     nudge is sent.
3. **Advance to `startAt`.** If the start point is later than the hero's first priority, the
   director keeps answering for all seats (pass priority, first-legal for anything else) until the
   hero's priority ask at the requested turn and step. Then it emits `scenario.ready`, steps out,
   and the hero's prompt goes to the browser as a normal `game.prompt`.

After `scenario.ready` the game is an ordinary game. Opponent seats run a new `PassiveBrain`
(always pass, never attack, block nothing, first-legal on forced choices) unless the scenario asks
for `heuristic`.

### 5.4 Reaching states the cheat format can't express

- **Creatures that can attack or tap.** `startAt: { turn: 2 }`: the board is applied on turn 1 and
  the director passes a full round, so everything is past summoning sickness. The cost is one
  round of draws and any upkeep triggers from scenario cards; a scenario whose cards trigger in
  that window should stay on turn 1.
- **Tapped permanents, counters, life totals, attachments, a populated stack.** Reached by play,
  not by setup: the spec (or the agent) performs the lead-in actions through `window.__night`
  after `scenario.ready`. The Playwright helper in section 6 takes an optional `leadIn` so a spec
  reads as setup → lead-in → the interaction under test.
- A real limit stays: states that no legal line of play reaches from a cheat-built board are out of
  scope. If that bites often, the follow-up is a small server-side plugin; not part of this plan.

## 6. Client and test surface

- **Deep link.** `/?scenario=<name>` on either client: connect, send `lobby.create` with the
  scenario, land on the board. It sits beside `?demo` in `table/src/app.ts` and the classic
  client's equivalent. A bridge without scenarios enabled returns the error and the client shows
  it as a notice.
- **Playwright.** `e2e/scenario.ts` exports `openScenario(page, name, { leadIn? })`, which
  navigates to the deep link and resolves when `snapshot().scenario.ready` is true. Feature specs
  live in `e2e/scenarios/*.spec.ts`, one per scenario, and hard-assert: the state is deterministic,
  so nothing there goes through `coverageGoal`. First spec: `creature-type-choice` asserts a
  `chooseOption`-kind prompt appears after the cast, answers "Elf", and checks the result.
- **Screenshots.** `npm run shoot -- --url 'http://localhost:5273/?scenario=<name>'` already works
  with the existing flags once the deep link exists; the only change is an option to wait on
  `scenario.ready` instead of the actor count.
- **Stack launcher.** `npm run scenario:up` / `scenario:down` start and stop a local XMage with the
  test-mode flag, the bridge with a scenarios-enabled config (`bridge/scenario.yaml`), and the
  table dev server, each only if not already running, tracking the PIDs it started.
- **CI.** Scenario specs join the nightly full tier (which already runs XMage), with the test-mode
  flag added to that job's XMage launch. The per-PR fast tier is unchanged.

## 7. The agent skill

A project skill at `.claude/skills/scenario/SKILL.md`, checked in, written last so every command
it names exists. Contents:

1. **Bring the stack up**: `npm run scenario:up`, how to tell it is healthy (`/healthz`), and the
   reminder to restart XMage between long sessions.
2. **Write a scenario**: the YAML format, the card-DB constraint, the limits in 3.1, and when to
   use `startAt: turn 2` or a lead-in.
3. **Open it in the built-in browser**: navigate to `http://localhost:5273/?scenario=<name>`,
   wait for `window.__night.snapshot().scenario.ready`.
4. **Drive it**: read `window.__night.prompt()`, act with `click(objectId, promptId)` /
   `answer(value, promptId)` / `pass(promptId)` through the browser's JavaScript tool; find objects
   by name via `scene()` and the game store; wait on `scene().animating === false` before judging
   a frame.
5. **Look**: screenshot the pane for visuals; `npm run shoot` for fixed-size headless frames.
6. **Promote**: turn an exploration into `e2e/scenarios/<name>.spec.ts`.
7. **Tear down**: `npm run scenario:down`; never point any of this at the prod host.

## 8. Milestones

| | Deliverable | Exit |
|---|---|---|
| **S0** | Spike (`-Pspike`): test-mode server, `cheatShow` from a bridge seat, tap captured | Answers 3.2 (re-fire or not), confirms the starting-player pick and the stub deck load; findings appended here |
| **S1** | Scenario file loader + `CardDb` validation + `init.txt` writer; `ScenarioDirector`; `PassiveBrain`; config + guards | Unit tests on scripted callback sequences (incl. a replay of the S0 tap); live test reaches `scenario.ready` with the requested board |
| **S2** | Protocol §5 `scenario` field + `scenario.ready` + samples; deep link in both clients; harness snapshot field | `/?scenario=creature-type-choice` lands on the board in a browser |
| **S3** | `openScenario`, first three specs (creature-type choice, a multi-target spell, a turn-2 combat), shoot flag, `scenario:up/down`, nightly CI wiring | Specs green three runs in a row, no retries |
| **S4** | The skill, plus CLAUDE.md commands section | A fresh agent session, given only the skill, sets up and screenshots a new scenario |

## 9. Risks and open questions

- **Asks during the advance phase.** Passing a round with arbitrary scenario cards on the board can
  raise asks the director's first-legal rule answers badly. Mitigation: default to turn 1; keep
  turn-2 scenarios simple.
- **`init.txt` is a single global file.** The lock makes concurrent scenario games safe within one
  bridge; two bridges against one XMage are not supported.
- **Test mode changes server behavior** beyond cheats (lease period, validation). Scenario runs are
  for interaction and visuals, not for validating deck legality or timeouts.
- **XMage upgrades.** The cheat format and the group-choice message are internal; an upgrade may
  change them. The S1 live test is the tripwire.
- **Opponent-facing visuals are deferred** (decided 2026-12-12). When they come, the first route
  needs no second browser: give an AI seat the cards and a scripted line of play, and the hero
  seat watches it happen. That is a per-seat `script:` on top of this design, not a change to it.
  A second human seat (`seats.guest`) stays possible after that.

## 10. S0 findings (2026-12-12)

`bridge/src/spike/java/night/spike/CheatSpikeMain.java`, run four times against a local 1.4.63
server started with `-Dxmage.testMode=true`; all four runs identical apart from who was asked for
the starting player. Run it with
`mvn -Pspike -Dspike.main=night.spike.CheatSpikeMain compile exec:exec`. Taps for all four seats
of each run are under `bridge/logs/tap/cheat-spike-*`, and the readable trace is
`bridge/logs/cheat-spike-*.log`.

- **Stub deck loads.** One commander + 99 Forest is accepted; every opening hand is seven Forests.
- **Hero always goes first.** XMage asked a random seat "Select a starting player" (the hero once,
  an AI seat three times); answering with the hero's player id put the hero on turn 1 every time.
- **Cheat arrives as designed.** `cheatShow` returned true and the "Choose commands group to run"
  choice came 26 ms later, keyed `1`–`6`, our group last as `night-spike (7 commands)`. The match
  must be on the value's prefix; the key is positional.
- **All zones and all seats landed**: hero battlefield, hand, graveyard, and library top; ai1
  battlefield; ai2 hand; ai3 exile. Player names in `init.txt` are the XMage usernames.
- **Priority re-fires** (3.2), and the re-fired ask accepts a card the cheat added: casting
  Patchwork Banner from it ran three `GAME_PLAY_MANA` asks against the cheated-in Forests, then
  "Choose a creature type" (keyed, 415 options), then the Banner on the battlefield. Every answer
  after the cheat stayed aligned with its ask, so the cheat does not disturb the positional
  channel.
- **Timing.** Table start to the hero's turn-1 priority is about 2.5 s; the cheat adds about 0.3 s.
  A scenario should be on screen roughly 3 s after the game starts.

One thing S0 did not cover: `startAt: turn 2` (passing a full round). That is exercised in S1.


## 11. S1 as built (2026-12-12)

Bridge side, on branch `scenario-harness`. Unit tier 370 green; the scenario tier
(`mvn -Pscenario test`, tag `scenario`, needs a test-mode XMage) 3 tests green three runs in a row.

- `night.bridge.scenario`: `Scenario`, `ScenarioLoader` (all problems reported at once, card names
  checked against `CardDb`), `InitTxt`, `StubDeck`, `ScenarioDirector`.
- **The director is a `SeatDriver`, not pump surgery.** The hero seat gets the director as its
  driver and a `GatedSink` as its sink. Until the board is built the director answers the hero's
  prompts through `SeatPump.submitAnswer`, the same path an AI seat uses, so the FSM, promptId
  fencing, the mulligan window and `XmageAnswers` pacing all apply unchanged. The pump gained two
  small methods: `requestCheat()` and `handOver()`.
- **The browser sees nothing during setup** (stronger than the draft, which only hid prompts):
  the gate drops every message, then `handOver` opens it on the pump thread and runs the §14
  resume replay. First messages: `scenario.ready`, a keyframe, the pending prompt, the log tail.
  No seq gaps to explain, and no new client code path.
- `PassiveBrain` for AI seats and for the hero during setup; `opponents: heuristic` seats stay
  passive until ready, then switch.
- Guards: `scenarios.enabled`, `Session.isTestMode()` at launch, and the director refuses to
  overwrite an `init.txt` it did not write. `init.txt` is deleted once the board is built.
  A 60 s watchdog hands the seat over with a problem instead of leaving a blank screen.
- The bridge half of the protocol change came forward from S2 (the live test needs it):
  `docs/protocol/v1.md` §5, three samples, the Java records, and the TS types/codec/builder in
  `@night/core` (the corpus test covers every sample). `route.ts` ignores `scenario.ready` for now.
- Tests: `ScenarioLoaderTest`, `InitTxtTest`, `PassiveBrainTest`, `ScenarioDirectorReplayTest`
  (the S0 hero tap through a real pump: one answer per ask, first priority unanswered, one cheat
  request, nothing to the browser before ready), and `ScenarioLiveTest` (lands on
  `creature-type-choice` and plays the cast → pay → choose Elf line; `turn-two-combat` arrives on
  game turn 5 with untapped, non-sick creatures and the hand card not discarded; unknown scenario
  rejected).
- **Timing.** A turn-1 scenario is ready about 2 s after the join. `startAt: turn 2` takes about
  11 s: the passed round is some 60 paced answers.

Left for S2: the client deep link, the harness snapshot field, and making use of `scenario.ready`.
Not built: `emblem` / `loyalty` / `stack` cheat zones (add when a scenario needs one).

## 12. S2 as built (2026-12-12)

`/?scenario=<name>` lands on the board in both clients. Checked by hand in the built-in browser:
the table client on `creature-type-choice` (cast the Banner through `window.__night`, pass, and the
415-option creature-type chooser is on screen), the classic client on `turn-two-combat`, and the
refusal screen for an unknown name. Unit tiers: core 328, classic 30, table 253, bridge 370; the
scenario tier still 3/3.

- **Core.** A `scenario` store (`name`, `ready`, `problems`, `error`); `route` records
  `scenario.ready` and toasts each problem; `actions.startScenario` is `lobby.create {scenario}` +
  `lobby.join` (display name defaults to "Hero", so no sign-in step);
  `actions.openScenarioOnConnect` drops any resume anchor and starts the scenario on the first
  `ready` only; `parseScenarioQuery` in `deeplink.ts`.
- **Harness.** `snapshot().scenario` is `null` or `{ name, ready, problems, error }`. Specs wait on
  `ready`, then assert `problems` is empty and `error` is null.
- **Both shells** show a "Setting up scenario" panel in place of home/lobby until the keyframe
  lands, and the bridge's reason if it refuses.
- **Reload is reset.** Loading the link again starts the scenario afresh. The bridge retires the
  host's previous scenario lobby and tears its game down, so reloading does not pile up XMage
  sessions.
- **Bridge fix found in the browser:** the hand-over's log tail no longer carries status lines.
  The setup's "… has joined" lines arrived after the only keyframe and sat on screen as a banner.
- `bridge.yaml` (dev tier) now has `scenarios.enabled: true`; `.claude/launch.json` defines the
  `table` and `classic` dev servers for the browser pane.

Findings for S3/S4:

- **Printings are random unless pinned.** XMage's cheat picks a random printing of each card, so
  art differs between runs, and it can pick one Scryfall has no image for (a Sol Ring `40K/252*`
  came back 404). Scenarios meant for visual review should pin `SET-Card Name`. Having the loader
  pin a deterministic printing itself is a candidate for S3.
- **Time to board in a browser is about 6 s** for a turn-1 scenario, not 3: connecting the four
  XMage sessions takes about 4 s of it, serially. Parallel connects would roughly halve that.
- A page-level observation, not a harness one: the creature-type chooser lists its 415 options in
  XMage's order, unsorted and with no filter.

## 13. S3 as built (2026-12-12)

Exit criterion met: the three specs passed three runs in a row against the table client, with no
retries, and once against the classic client. A run of all three takes about 45 s.

- **Stack launcher.** `npm run scenario:up` / `scenario:down` / `scenario:status`
  (`scripts/scenario-stack.sh`). `up` starts test-mode XMage, the bridge (`mvn -Prun`, whose
  `bridge.yaml` has scenarios enabled, so there is no separate `bridge/scenario.yaml`) and the table
  dev server, each only if not already running, and waits until each answers. It refuses an
  already-running XMage that is not in test mode. `down` stops only what `up` started (process
  groups recorded in `.scenario-stack/`, which also holds the logs).
- **Playwright.** `e2e/scenario.ts`: `openScenario(page, name)`, `card` / `cards` / `expectCards`
  (by name, zone and seat), `seat`, `waitForPrompt(kind, when?)`, `castFromHand`, `passUntil`,
  and `click` / `answer` / `pass`, which all name the prompt they were decided for. Specs live in
  `e2e/scenarios/`: `creature-type-choice`, `two-targets` (Jagged Lightning, a pick-two-of-three),
  `turn-two-combat` (declare an attacker, choose the defender, 2 damage lands). Run them with
  `npm run e2e:scenarios` (`NIGHT_CLIENT=classic` for the classic client). They are excluded from
  the ordinary e2e runs, whose stack has no test-mode XMage.
- **Harness additions** (`window.__night`): `cards()` lists every visible card with its name,
  printing, zone, seat and tapped state; `seats()` lists the players with id, life, hand and
  library size. The wire's ids change every run, so specs address the board by name.
- **Printings are pinned** (`scenario/Printings.java`). The cheat cannot name a collector number, so
  the bridge pins each unpinned card to a set that prints it exactly once, preferring an ordinary
  printing (numeric collector number, three-letter set code), then the lowest set code. Two runs of
  `creature-type-choice` now show identical printings. The choice is stable but arbitrary (Sol Ring
  comes out as the 2ED one); write `SET-Card Name` to choose. Basic lands stay random among the
  arts of one set.
- **Scenario games are capped at four.** Every test and every screenshot is a new browser session,
  which the "host's next scenario" rule never sees; creating a fifth scenario game retires the
  oldest.
- **Screenshots.** `cd table && npm run shoot -- --scenario <name>` waits on `scenario.ready` and
  fails with the bridge's reason if the scenario is refused.
- **CI.** A `scenarios` job in the nightly/manual Full workflow: XMage with the new `test-mode`
  input of the `xmage-server` action, then `mvn -Pscenario test` (failing on any skip), then the
  specs against the table client. Not yet run on GitHub: the branch has not been pushed.

Things the specs turned up:

- **The classic client does not pay costs by itself**; only the table client has the auto-mana
  solver. The helper's waits pay a cost that is still standing 1.5 s after it was asked, so the
  same spec runs on both.
- **Read the prompt before asking "is it done?"**, never after. Read the other way round,
  `passUntil` passed the very prompt it was waiting for (the attack declaration is a `priority`
  prompt too). The order is fixed in `passUntil` and noted there.
- The headless `shoot` frames show text frames, not card art. That is the existing limitation of
  the shoot harness, not something scenarios add.

## 14. S4 as built (2026-12-12)

The skill is `.claude/skills/scenario/SKILL.md`, and `CLAUDE.md` points to it. It covers the stack,
the scenario file format and its limits, opening and checking a scenario, driving it through
`window.__night`, looking, promoting to a spec, and troubleshooting.

Exit criterion met. A fresh agent given only the skill brought the stack up, wrote
`scenarios/graveyard-recursion.yaml` (Raise Dead with two creatures in the graveyard), took the
headless screenshot, opened it in the built-in browser (`ready: true`, no problems), cast Raise
Dead on Hill Giant through `window.__night`, confirmed Hill Giant in hand, and brought the stack
down, with no step failing. Its report listed six places where it had to guess (single-target
answers, targets before payment, fewer than four seats, `prompt()` being null between prompts,
what `cards()` includes, time to handover); each is now stated in the skill. The scenario it wrote
is kept as a fourth example; it has no spec.

Not exercised by that run: the classic client, `startAt`, `heuristic` opponents, `tokens`, `deck:`,
and the refusal paths. The first three of those are covered by the S2/S3 checks; `tokens` and
`deck:` have loader unit tests only.
