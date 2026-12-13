---
name: scenario
description: Set up an exact Commander Night board state (specific cards in hand, on the battlefield, in graveyards) and drive it in a browser, to test a feature or review visuals without playing a game to get there. Use when asked to test or look at how a particular card, prompt, or interaction behaves, to reproduce a board-specific bug, or to write a deterministic end-to-end spec.
---

# Scenario harness

A scenario is a YAML file describing a board. The bridge builds that board in a real XMage game
(through XMage's test-mode cheat) and hands the hero seat to the browser with a live prompt. Rules
are fully enforced from there. Design and history: `docs/plans/2026-12-12-scenario-harness.md`.

**Local development only.** Test mode turns off password checks and deck validation for the whole
XMage server. Never start the prod XMage with the flag, and never point any of this at the prod host.

## 1. Bring the stack up

```sh
npm run scenario:up        # test-mode XMage + bridge + table dev server; waits until all answer
npm run scenario:status    # what is listening and who started it
npm run scenario:down      # stops only what scenario:up started
```

- `up` refuses an XMage that is already running without test mode. Stop that server (ask the user
  if it is not yours) and run `up` again.
- An already-running bridge is reused as is. It reads `scenarios/` on every request, so new or
  edited scenario files need no restart; changed bridge Java code does (`down`, then `up`).
- Logs are in `.scenario-stack/{xmage,bridge,table}.log`. Bridge health: `curl -s localhost:8484/healthz`.
- The table client is on `http://localhost:5273`. For the classic client, also run
  `cd client && npm run dev` (port 5173); the same links work there.
- Run `scenario:down` when you are done.

## 2. Write a scenario

`scenarios/<name>.yaml`; the file name is the scenario name (letters, digits, `-`, `_`).

```yaml
name: two-targets                 # must equal the file name
description: >
  One or two sentences: what is on the board and what it is for.
startAt: { turn: 2 }              # optional, 1..5, default 1. See "Turns" below.
opponents: passive                # optional: passive (default) or heuristic
seats:
  hero:                           # the browser seat; always takes the first turn
    battlefield: [Mountain x5]
    hand: [Jagged Lightning]
    graveyard: [Lightning Bolt]
    library: [Llanowar Elves]     # top of library; first listed is drawn first
  ai1:                            # ai1..ai3, in order; at least ai1 (fewer seats = a smaller game)
    battlefield: [Grizzly Bears x2]
  ai2:
    exile: [Sol Ring]
  ai3: {}
```

- **Zones:** `battlefield`, `hand`, `graveyard`, `exile`, `library`, `commander`, `tokens`.
  `Card xN` is a count. `tokens` takes XMage token class names (`TreasureToken`), not card names.
- **Card names** must exist in the pinned XMage card database, spelled exactly. An unknown name is
  rejected when the scenario loads, with every problem listed.
- **Printings:** the bridge pins each card to one fixed printing, the same every run, but an
  arbitrary one (often an old set). When the art matters, write `SET-Card Name`, for example
  `BLB-Patchwork Banner`. Basic lands vary among one set's arts.
- **Every seat's deck** is a stub: Chishiro, the Shattered Blade as commander plus 99 Forests. So
  every hand also holds Forests, and the hero has drawn for the turn. Put the lands a spell needs
  on the `battlefield`; Forests in hand only cover green. `deck: path/to/file.dck` on a seat
  replaces the stub.
- **What the cheat cannot do:** tapped permanents, counters, life totals, attachments, or a spell
  already on the stack with targets. Get those by playing the line: have the scenario put the
  pieces in place and take the last step or two yourself.
- **Turns.** Permanents the cheat creates are summoning-sick on turn 1. For anything that needs to
  attack or tap, use `startAt: { turn: 2 }`: the board is built on turn 1, the scripted seats pass
  a full round, and the hero's prompt arrives in their second main phase (about 11 s instead of 6).
  With four seats the game turn counter then reads 5.
- **Opponents.** `passive` seats pass priority, never attack or block, and discard Forests first.
  `heuristic` runs the normal AI, which makes the board non-deterministic after the handover.

Existing scenarios in `scenarios/` are the best templates.

## 3. Open it in the browser

Navigate the built-in browser to `http://localhost:5273/?scenario=<name>`. A "Setting up scenario"
panel shows until the board arrives: about 6 s, or about 11 s with `startAt: { turn: 2 }`. Then
check, with the browser's JavaScript tool:

```js
window.__night.snapshot().scenario   // { name, ready, problems, error }
```

- `ready: true` and `problems: []` means the board is the one the file describes.
- `error` set means the bridge refused: it says why (unknown card, bad YAML, scenarios not
  enabled, XMage not in test mode). The page shows the same text.
- `problems` non-empty means a requested card did not land; treat the board as wrong.
- **Reloading the page starts the scenario again from scratch.** That is the reset button. There is
  no way to resume a scenario game after a reload.

## 4. Drive it

Everything goes through `window.__night` (present in dev builds). Ids differ on every run, so
find things by name:

```js
const n = window.__night;
n.cards()      // [{ id, name, set, number, zone, seat, tapped, subtypes }]  every visible card
n.seats()      // [{ id, name, life, handSize, librarySize }]   names: "Hero", "AI 1", "AI 2", "AI 3"
n.prompt()     // { pending: { promptId, kind, message, ... }, selected, cantPay, pool } or null
n.snapshot()   // promptKind, promptId, inflight, turn, combatRole, payRemaining, scenario, ...
n.scene()      // rendered actors; scene().animating is true while cards are still moving
```

`cards()` also lists the stub deck's Forests in hand and each seat's commander (zone `command`),
so filter by name. Zone names here are `hand`, `battlefield`, `graveyard`, `exile`, `command`,
`stack`. `prompt()` is null for a moment between prompts; poll rather than read once.

Act on the pending prompt, always passing the `promptId` you decided for (a stale id is ignored
instead of answering the wrong prompt):

```js
const p = n.prompt().pending;
n.click(cardId, p.promptId)                                   // what a click on the card does
n.pass(p.promptId)                                            // pass priority / decline
n.answer({ type: 'option', key: 'Elf' }, p.promptId)          // chooseOption
n.answer({ type: 'objects', objectIds: [a, b] }, p.promptId)  // submit a multi-target pick
n.answer({ type: 'object', objectId: id }, p.promptId)        // single target, or a player id
n.answer({ type: 'confirm', value: true }, p.promptId)        // yes / done declaring attackers
```

Answer shapes for every prompt kind are in `docs/protocol/v1.md` §8. How the common lines go:

- **Cast a spell:** at a `priority` prompt, `click` the card in hand (it is in `pending.playable`).
  If the spell has targets, that prompt comes first and payment follows it. The table client pays
  the cost itself, with no prompt for you to answer. The classic client shows a `payMana` prompt: `click` the
  ids in `pending.sources` one at a time until it goes away.
- **Let it resolve:** `pass` at each `priority` prompt until the result shows. One action per
  prompt: after acting, wait until `snapshot().inflight` is false and `promptId` has changed
  before acting again.
- **Single target:** at `chooseTargets` with `max: 1`, `answer` with `object` (or `click` the
  candidate).
- **Multi-target:** at `chooseTargets` with `max > 1`, `click` each target (they collect in
  `prompt().selected`), then `answer` with `objects`.
- **Attack:** `pass` in the main phase; the next `priority` prompt has `combat.role === 'attackers'`.
  `click` a candidate, answer the defender `chooseTargets` with the player's `seats()` id, then
  `answer` `confirm: true` to finish declaring.

You can also just play it by hand: take a screenshot and click cards and buttons in the pane.

## 5. Look

- Wait for `window.__night.scene().animating === false` before judging a frame.
- Screenshot the browser pane for the live view, with real card art.
- Fixed-size headless frames: `cd table && npm run shoot -- --scenario <name>` writes
  `table/shots/<name>-1600x900.png` (`--size 2560x1440,1280x720` for more). It captures the board
  as it stands at the handover and shows text frames instead of card art. The default frame is the
  hero's seat view, so the far side of the table is cropped.

## 6. Promote it to a spec

When the behavior should stay fixed, write `e2e/scenarios/<name>.spec.ts` using the helpers in
`e2e/scenario.ts` (`openScenario`, `expectCards`, `castFromHand`, `passUntil`, `waitForPrompt`,
`click` / `answer` / `pass`). The three specs there are the templates. Run them with:

```sh
npm run e2e:scenarios                       # table client
NIGHT_CLIENT=classic npm run e2e:scenarios  # classic client (its dev server must be up)
```

Scenario specs hard-assert everything, because the board is the same on every run. Do not use
`coverageGoal` in them. In a wait loop, read the prompt before checking whether you are done,
never after; `passUntil` does this for you.

## 7. When something is off

- Stuck on "Setting up scenario": read `.scenario-stack/bridge.log`. The bridge gives up on a
  setup after 60 s and reports why.
- XMage gets slow after many games: `npm run scenario:down`, then `up`.
- The bridge keeps at most four scenario games alive; opening a fifth ends the oldest. A page
  whose game was ended that way needs a reload.
- A leftover `vendor/xmage-dist/xmage/mage-server/config/init.txt` is removed by `scenario:down`.
