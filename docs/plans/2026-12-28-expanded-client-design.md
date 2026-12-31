# Commander Night — Expanded Table Client Design

**Status:** approved by Ricardo, 2026-12-28. Source: `expanded-client.md` (Ricardo's rough plan) plus
the design conversation of the same day. Lines marked **(call)** are choices made while writing
this up, not things Ricardo decided; correct them freely.

This document amends `docs/plans/2026-07-21-table-client-design.md` (the table client) where the
two disagree; §9 lists exactly which of its decisions change.

The table was made larger on 2026-12-30/31 (Round 2 of the follow-ups). What that replaced is marked where it
stands, and the table as it is now is in §6.4, "Follow-ups, Round 2 as built".

## 1. Intent

The table client works and has no missing features that block a game night. The goal now is the
overall experience: the table should feel like a physical place you sit at with friends, and the
controls should feel as quick as Arena's. Nothing here is a rescue, so working code is only
replaced where the experience needs it.

## 2. Goals, non-goals, anti-goals

**Goals**

- Arena-grade controls: settings toggles for the automatic behaviors, a full keybind set, undo.
- A social layer: chat on a key, pings, sound.
- A table you can arrange: move your cards, reorder your hand, see everyone's arrangement live.
- A real 3D table in a modeled room with a free camera and a stack that physically piles up.

**Non-goals**

- A game-engine or native client. Rejected (§4).
- A physics engine. Ricardo would like some physical feel when a dragged card is dropped, and
  found the spike's hand-written tweens "feel normal". So: drops get a scripted settle (a short
  fall, a slight overshoot and rest) built on tweens, with no rigid-body simulation and no
  physics dependency **(call — Ricardo is open to it, not committed)**. A simulation would make
  card positions differ between clients, which the shared table (§6.3) cannot allow.
- Land-drop undo. XMage deliberately clears the undo point after a land is played
  (`PlayerImpl.java:1495`, "prevent undo after playing a land"). The existing turn rollback is the
  only way back. Ricardo agreed to drop it rather than work around XMage.
- Rebindable keys. The keybind set is fixed (Ricardo, 2026-12-28).

**Anti-goals** (failure even if it technically works)

- Arranging cards becomes a chore. Placement is manual, so a messy board must always be one
  Tidy away from readable.
- Input waits on animation. The July design's "input never waits" rule stands.
- Friends have to install something. It stays a URL.
- A regression in rules-facing behavior (prompts, auto-mana) caused by the renderer change.

## 3. Constraints

- **Protocol changes go in `docs/protocol/v1.md` first**, additive within v1.
- **One positional answer per XMage ask, through `XmageAnswers`, paced ≥150 ms.** Quick Tap and
  Float All Mana are therefore many paced sends presented as one action (§6.1), never a burst.
- Table positions, pings and hand order are not XMage concepts. Anything shared between seats
  travels on a new bridge relay (§7); XMage is never told.
- Firefox on Ricardo's machine swaps red/blue on canvas-built textures; any new canvas texture
  uses `CPU_CANVAS` (`table/src/render/canvas2d.ts`).
- Tests stay deterministic. The semantic e2e harness answers through `@night/core` actions, so it
  is unaffected by the renderer.
- **Phone support is dropped** (Ricardo, 2026-12-28: "mostly a gimmick"). The expanded client is
  desktop-only: mouse and keyboard. Nothing new needs a touch path. The target is a desktop
  browser on integrated graphics at 60 fps **(call)**, including Ricardo's Firefox/NVIDIA machine.

## 4. Approaches

Roughly three quarters of the rough plan does not depend on the renderer. Only the vertically
rotating camera, the modeled room and the physical stack need real 3D.

| | A. Stay 2D Pixi | B. 3D renderer in the browser | C. Game engine |
|---|---|---|---|
| Room and free camera | Faked | Real | Real, best tooling |
| Survives | Everything | `@night/core`, React chrome, scenario harness, e2e, URL deploy | Bridge and protocol only |
| Rewritten | Nothing | Render layer, ~5,000 lines | The whole client, in another language |
| Risk | No real room | Choice of 3D library | Months to parity; install or a web export |

**Chosen: B, with a spike first** (Ricardo, 2026-12-28). C is rejected because an engine's
advantages are in the room and camera, while the expensive parts of this client are the
rules-facing prompt and mana logic, which an engine does not help with. A remains the fallback if
3D costs more than the room is worth.

Within B, two libraries:

- **`@pixi/3d`** — Pixi's own 3D package; runs inside the same Pixi application, so the hand, HUD
  and textures could carry over. Version 0.2.1, released a week ago, needs `pixi.js ^8.24`.
- **three.js** — mature, but a clean break from Pixi.

A throwaway spike (`spikes/pixi3d-table/`, own worktree) decides between them. Its verdict is
recorded in §8.1 when it lands. Ricardo is fine upgrading Pixi core to 8.24 either way.

## 5. Shape: four projects

Each ships on its own and gets its own implementation plan. E1–E3 land on today's 2D client and
carry over to 3D; E4 is the renderer change.

| | Project | Contents | Bridge work |
|---|---|---|---|
| E1 | Controls | Pixi 8.24 upgrade, settings panel + toggles, keybinds, phase strip with stops, undo, Quick Tap, Float All | `undo` action, trigger auto-order, per-step stops |
| E2 | Social | Chat panel on T, pings on Tab, five sounds | Relay: ping |
| E3 | Arrangement | Move cards (shared), hand reorder, seat colors, life placards to center, hover details, screen stack mirror | Relay: card positions |
| E4 | 3D | Renderer port, free camera, modeled room, world-space hand, physical stack | None |

## 6. The projects

### 6.1 E1 — Controls

**Settings panel** (new; stored per browser through core's `storage.ts`, keys under `cn.`):

| Toggle | How it works |
|---|---|
| Auto Tap (for Mana) | The existing client auto-mana solver; this is its switch moved into Settings. |
| Auto Order Triggered Abilities | XMage has a per-user preference that auto-orders *identical* triggers; other cases still ask. It is already on by default for every seat, so this toggle is what lets a player turn it off. Sent with the seat preferences (§7). *(Changed in the follow-ups: the client also answers the asks that are left, with the first ability offered.)* |
| Auto Choose Replacement Effects | XMage has no global switch (only "remember my answer"). The client answers the replacement-order ask with the first option (Ricardo, 2026-12-28). |
| Auto Pass (Priority) | **On by default.** Priority is passed for you whenever you have no legal action (Ricardo, 2026-12-28). See "Auto Pass" below. |

**Keybinds**

| Key | Action | Notes |
|---|---|---|
| L | Show/hide the phase strip | See below. |
| Ctrl (tap) | Toggle Full Control | Fires on release of a bare Ctrl press, so Ctrl+C and the like never trigger it (Ricardo, 2026-12-28). |
| Shift+Ctrl (hold) | Full Control while held | |
| Space | Pass priority once | Unchanged from today. Matches Arena. |
| Enter | Pass Until Response | See below. |
| Shift+Enter | Pass Turn | Maps to `skip` mode `endOfTurn` (Ricardo, 2026-12-28). |
| Z | Undo | |
| Q, Q | Float All Mana | |
| Q (hold) | Quick Tap | |
| T | Open/close chat | E2. |
| Tab | Ping | E2. |
| W, A, S, D and the wheel | Move the free camera | E4b and the follow-ups (§6.4). Hold the right button to turn it. |

**Passing priority — Arena's keys** (Ricardo, 2026-12-28, superseding the same day's earlier
"Space is Pass Until Response"). Space passes priority once, as it does today; Enter is Pass
Until Response; Shift+Enter is Pass Turn. The corner Pass button is the single pass, the same as
Space.

Enter is today the "primary affirmative" key (confirm, done, submit). That stays: when the
current ask has a primary button, Enter presses it. A plain priority ask has no primary button
today, so Enter is free there and becomes Pass Until Response.

**Auto Pass** (Ricardo, 2026-12-28). The earlier ruling was that a seat is always asked for
priority, because skipping it reveals that the player has no instant-speed play. After months of
play that is not how the group plays in person, so the ruling is reversed: a player with no legal
action is passed automatically. Full Control is the exception and asks every time.

XMage has no such setting; its own skipping is per-step stops and the F-key skips, none of which
look at what you can do. But every priority prompt already carries what XMage computed as
playable for the seat (`playable`, from `GameView.canPlayObjects`, protocol §8), with mana
abilities tagged separately. The rule is therefore: **a priority ask with no `play`, `cast` or
`ability` entry is passed automatically.** Entries of kind `mana` do not count. Combat
declarations are never auto-passed. A step with a stop set on the phase strip always asks.

- XMage's playable list takes available mana into account, so an instant you cannot pay for does
  not hold the game. In unusual cases the list may miss a real option (alternative costs, mana
  from sacrifice); Full Control and phase stops are the player's remedy. How often this happens
  is unverified; the bridge's AI seats already rely on the same list.
- Auto Pass, Pass Until Response and the replacement-effect auto-answer are **client-side**,
  wired in `@night/core` the same way the auto-mana solver is **(call, settled while planning
  E1)**: they need no protocol change, are unit-testable against store fixtures, and a closed tab
  correctly stops answering for an absent player.

**Pass Until Response** (Ricardo, 2026-12-28) is the stronger, one-shot version on Enter: pass
all priority, across steps, phases and turns, **until another player puts something on the stack
and you have a legal response to it.** It differs from Auto Pass in that it also passes windows
where you *could* act but nothing new has happened (your own upkeep with an instant in hand).
No XMage skip mode does this: `stack` (`PASS_PRIORITY_UNTIL_STACK_RESOLVED`) only resolves the
stack that is already there and does nothing on an empty one (`HumanPlayer.java:1332`), and the
other skips stop for any stack object whether or not you can respond, or for none at all. It is
built from the same prompt data as Auto Pass: keep passing until a priority ask arrives where the
stack holds an object that was not there when Enter was pressed, it is not yours, and `playable`
has a `cast` or `ability` entry. It also ends on any ask other than priority (a combat
declaration, a target, a trigger), on a phase-strip stop, or when Enter or Esc is pressed again
**(call on these end conditions)**. Each pass goes through the paced answer path (§3).

Existing keys stay: `1`–`4` and `0` for camera presets, arrows for carousel pages, `Esc`.
`F4` and `F6` stay as they are **(call)**; Shift+Enter duplicates `F4`. (`A`, all attack, stayed too
until W, A, S and D came to move the camera; it has only its button now.)

**Phase strip — Arena-style, with stops** (Ricardo, 2026-12-28). L shows a strip of every step of
the turn, with the current one lit. Clicking a step sets or clears a stop there, separately for
your own turn and for opponents' turns.

What a stop means comes from XMage, found while planning E1. XMage already skips empty-stack
priority for a seat at any step that has no stop, *whatever the player could do there*, and every
seat today runs on XMage's defaults: stops at the two main phases only. So today nobody can act
on an empty stack in an upkeep, a draw step, beginning or end of combat, or an end step. Stops are
therefore what **open** those windows:

- Seven steps can carry a stop: upkeep, draw, first main, beginning of combat, end of combat,
  second main, end step. The declare-attackers, declare-blockers and damage steps always give
  priority and are shown on the strip without a toggle.
- Stops are sent to XMage as the seat's `UserSkipPrioritySteps`, so an unstopped step costs no
  round trip. XMage updates the preference object in place (`User.setUserData` →
  `UserData.update`, the same object the player holds), so a change applies mid-game; a
  scenario-tier test in the E1 plan confirms it.
- At a step with a stop, the priority ask is never auto-passed while the stack is empty.
- Defaults: both main phases on your own turn, nothing on opponents' turns **(call)**.

**Full Control** suspends all four automatic behaviors above and any active skip, so the player
is asked everything (Ricardo, 2026-12-28). While it is on, all seven stops are sent to XMage for
both turn kinds, and the player's own stops are restored when it goes off. A visible indicator
shows when it is on; clicking it turns Full Control off. One exception: XMage's own mana
auto-payment stays on, so a cost that can be paid only one way is still paid without asking.

**Undo**: Z takes back a spell cast or ability activation while the player is still paying or
choosing, and returns the mana tapped for it, by answering the open ask with its cancel (the same
answer as Esc). Like Esc, it also declines an optional ask outside a cast, such as the target of a
"may" trigger. It never sends XMage's `UNDO` during a payment: that leaves XMage asking for a cast
that is gone (found in the first live run, 2026-12-29).

Taking back mana tapped at a plain priority ask is what `UNDO` is for, and the protocol and bridge
carry it as `game.action {kind:'undo'}`. That half is **disabled in the client** until the bridge
can refresh the view after an `UNDO`: XMage's view after one is stale, so the table would show lands
tapped that are not. For now Z does nothing at a plain priority ask.

**Quick Tap**: while Q is held, clicking or sweeping across your mana sources selects them; on
release they are all tapped. **Float All Mana** taps every untapped source you control whose
production needs no choice (Ricardo, 2026-12-28). Both show one combined animation immediately and then feed
the taps to the bridge one ask at a time under the pacing rule in §3. If the engine refuses one,
the remaining taps stop and the presentation corrects itself from the next state.

### 6.2 E2 — Social

- **Chat:** a panel of its own, hidden by default, shown and hidden with T. The log keeps its
  panel. The protocol already carries chat. An unread marker stays visible while it is hidden.
- **Ping:** Tab pings whatever is under the cursor: a card, or a point on the table. Every seat
  sees a short ripple there in the pinging player's seat color and hears a sound. Rate-limited
  per seat by the bridge (Ricardo, 2026-12-28); expect spam.
- **Sound:** shuffle, start of turn, damage taken, tapping, casting, plus the ping. Driven by the
  existing event stream, played through `@pixi/sound`. Settings gets a volume slider and mute.
  Sound unlocks on the first click or key, as browsers require. The source files are
  CC0 recordings (§10).

### 6.3 E3 — Arrangement

E3 is built in two parts: **E3a** (arrangement and hand reorder) and **E3b** (seat-colored placemats,
commander damage colors, life placards, hover details, stack hide).

**Every card is separate** (Ricardo, 2026-12-29): piles are removed, so basics and tokens no longer
fold together.

**Moving cards — fully manual, with Tidy** (Ricardo, 2026-12-28; this replaces the earlier "auto layout,
pin on drag" choice of the same day). Every card on the battlefield has a position that only a
player changes:

- A new permanent is put down at a default free spot on its controller's placemat and then
  **never moves on its own**. Cards do not reflow when a neighbor leaves or arrives.
- Its controller can drag it to any point of a grid on the placemat, and every client sees the drag live.
  *(Positions were free until Round 2 of the follow-ups; protocol §10.2 has the grid.)* The board is
  16 by 8 cells, each a card and its gap, and a card moves in steps of a tile, a fifth of a cell
  across and a quarter of one up and down. The bridge and the client snap to it alike.
  A card being moved is lifted off the felt, with whatever is attached to it, and follows the
  pointer smoothly. It rises straight up from where it lay, so perspective puts it a little off the
  pointer. Its mover sees an outline on the felt where it will lie; the others see it
  float from spot to spot. It falls when it is let go, or when nothing more is heard of it.
- **Tidy** re-lays out all of that player's cards in the default rows: permanents in 6 rows of
  16 from the center gap, lands in 2 rows of 16 from the rail, closer together when there are more. Lands
  are the size of other permanents. Past 456 permanents or 152 lands it fills the tile rows in between. A new
  card on a full mat is shifted a tile at a time off the card it would cover.
- Attackers and blockers go to the gap at the table's center during combat, each in its own controller's
  half, and return to their own spot afterwards. *(They stepped forward into lanes along the seams until
  Round 2.)*
- **Prompts always win** (Ricardo, 2026-12-28). A drag moves a card only when nothing is
  happening: the player has no prompt, or only a plain priority prompt with an empty stack
  **(call on the exact boundary)**. In every other state a drag keeps today's meaning (declare
  attacker, point at a target) and moving is unavailable. Drag combat must not regress.
- Only a card's controller can move it (Ricardo, 2026-12-28: "for now").
- A card lives on its **controller's** placemat, not its owner's, so a control-gain effect carries
  it to a default spot on the new controller's placemat. Cards attached to something follow their
  host wherever it is: an aura on an opponent's permanent, equipment on a creature. Ricardo named
  these "to name a few"; the working rule is *controller's placemat, attachments with their
  host*, and other cases are settled against it as they come up.
- Positions are stored relative to the placemat, so they survive a layout or renderer change.
- **Every seat must see the same table, including after a reconnect and for AI seats.** Since
  positions are no longer derivable from game state, the bridge owns them: it assigns the default
  spot when a card enters and applies moves and Tidy. Positions travel on their own relay messages
  (§7) rather than in the keyframe.
- Nothing prevents a player from overlapping their own cards; Tidy is the remedy **(call, confirmed by
  Ricardo for the grid)**.

**Hand reorder:** drag cards within your hand to reorder. The order is local to your client (only
you see your hand) and lasts for the game **(call)**.

**E3b — table dressing** (Ricardo, 2026-12-29). All of it is client-side and drawn on the table
as world furniture, the way nameplates and chips are, so it tilts with the camera and carries over
to E4.

**Seat colors:** each placemat gets a thin outline in its seat's color: red, yellow, blue, white in
seat order. It is inset so neighbors do not touch, and your own is a little brighter. The four
colors stay as specified; seat color is told apart from danger red and brass by where it is used
(outlines and chip fills) **(call; judged on screenshots)**.

**Life placards** sit at the center of the table, one per seat on its owner's side, edged in the
seat color. *(Redone in Round 2 of the follow-ups; before, they were one row high, and the nameplate held the
other counters.)* The four are a 2 by 2 grid, 400 × 236 each, in the middle of the gap between the near and
the far boards. The life total is the big number, at the end toward the table's middle. At the outer end is a
column of three commander damage chips, one per opponent. Between them are the counters: poison, energy, rad,
experience, any other kind by name, and incoming unblocked damage. The nameplate keeps only the player's
name and commander name. A player can be targeted by clicking
either the placard or the nameplate; both show the target ring and the incoming-damage warning.
Life and damage numbers and arrows aimed at a player land on the placard. Placards are drawn above
the battlefield cards, so nothing on the felt hides a life total. Only a card being moved, in the air, can
pass over one. A press on a placard goes to the
card beneath it unless that player can be picked (a target prompt, or an attack being declared).

**Commander damage** chips are filled with the color of the seat whose commander dealt it (its
owner: the chip must not change color when a commander is stolen) **(call)**. *(As in Round 2 of the
follow-ups; before, there was a chip per commander, some with the start of its name, and they were the first
to fold when a placard was crowded.)* Every opponent has a chip at all times, in turn order, dimmed at 0. Two
commanders of one owner share it, as `12/4`, the most first; which is which is not shown. Damage whose
opponent cannot be worked out, or from the player's own commander, is a red chip among the counters.
Two exceptions to the color rule, both because the game state carries no owner: a commander that is stolen and first
seen after a reload shows its controller's color until it is seen in a command zone; and a double-faced
commander, whose battlefield id differs from its command-zone id, always shows its controller's color.
A red ring marks 21 damage by one commander, and 10 poison. When the counters do not fit, names shorten to
three letters, then the text gets smaller, and only then do chips fold into `+N`: other counters first,
poison late, incoming damage never.

**Hover:** resting the pointer on a card for a short delay (about 350 ms) opens the preview, with a
details panel beside it: types, power/toughness and damage, loyalty, counters, status (tapped,
summoning sick, token, copy, face-down, transformed, commander) and what it is attached to or
carries. Alt still opens it at once. The wheel keeps scrolling and Alt+wheel keeps zooming, so the
delay is all that separates hover from scroll. A click on a card spends its rest until the pointer
leaves it, so a card just clicked does not open its preview; right-click only inspects. Phased-out
status and a breakdown of what changed power/toughness are left out: the bridge does not send them.
*(Changed in the follow-ups: the delay is 60 ms.)*

**Stack hide:** today's screen-space stack pile (right edge) gets a tab that hides and shows it,
plus a Settings toggle; the choice is remembered. Hidden, the pile collapses to the tab with the
item count and the camera takes its room back. It reopens by itself while a prompt asks you to pick
something on the stack: a target choice only, not priority or mana payment. There is no world-space
stack yet; that arrives with E4, and the screen pile then becomes its mirror **(call)**. *(It has: §6.4.)*
Which player controls each stack item is not written on the screen pile. *(Since Round 2 each item on the
table faces that player, whom the bridge names for spells too.)*

### 6.4 E4 — 3D

E4 replaces how the table is drawn and adds what only real 3D can give: a camera that moves
freely, a room around the table, a hand that exists in the world, and a stack that is a pile of
cards at the center. No bridge or protocol work.

**Decisions (Ricardo, 2026-12-29).**

- **One switch at the end.** The 3D table is built behind a URL switch (`?renderer=3d`) and 2D
  stays the default until the room, camera, hand and stack are all there. Then the default flips
  once and the 2D world is deleted. The stages below merge behind the switch as they finish, so the
  3D table can be tried in real games before the flip **(call)**. *(E4d, 2026-12-30: flipped; the switch and the
  2D world are gone.)*
- **The room is a dim den at night**, furnished with found CC0 models (as the sounds were).
- **Holding and moving the right mouse button drives the camera.** A right-click that does not
  move still inspects.
- **Cards face their controller**, like a real table. Seats are the four quadrants with two
  chairs on the near long side and two on the far side, so the two far players' cards are turned
  180° and the near neighbor's cards read like yours. This applies to the 3D world only; the 2D
  world keeps every card upright until it is deleted, so parity screenshots differ in exactly
  this. Card spots are already stored relative to their seat and mirrored for far seats, and a
  half turn leaves a card's footprint unchanged, so E3a's spots and spacing carry over **(call)**.
  An attachment takes its host's facing, and sits toward the host's top edge so its name bar
  stays visible. Text furniture (nameplates, placards, pile counts) and the badges on a card
  (power/toughness, counters, the tap glyph) always read upright from where the camera is, so
  nothing you must read turns upside down. The stack pile and your hand face you **(calls)**.
  *Changed by Ricardo while E4b was built: text furniture lies flat and faces its own seat, and
  only the badges stay upright (see E4b). Changed again in the follow-ups: the badges lie on the card
  and follow its turn too. And in Round 2: the stack does not face you either. It lies in a fixed row, and
  each item faces the player who controlled it when it arrived.*
  Hover and inspect always show a card upright.
- **Seam, then 3D world** (the build approach, below).

**Approaches considered.**

| | 1. Seam, then 3D world | 2. Second scene alongside | 3. Port in place |
|---|---|---|---|
| How | Split the scene into its logic and a narrow "draw the world" interface; today's 2D drawing is the first implementation, 3D the second | Copy the scene file and port the copy | Rewrite the drawing where it stands |
| Fixes until the flip | Made once | Made twice | Made once |
| Tests | The existing table tests run against the logic and cover both worlds | Duplicated, or 2D only | Kept |
| Cost | A refactor before any 3D is visible | 3,300 duplicated lines; 3D reaches the flip largely untested | No 2D table to fall back on |

**Chosen: 1.** 3 contradicts the switch. 2 shows 3D sooner but leaves the 3D table untested at the
moment it becomes the only table.

**What changes and what does not.** Only the *world* is redrawn: felt, mats, the cards on the
table, piles, nameplates and placards, effects (arrows, pings, damage numbers, rings), the camera,
and picking (which card or placard is under the pointer). Everything in screen space stays 2D Pixi
in the same application and canvas, as the spike proved possible: the hand row along the bottom,
the stack mirror, drag ghosts above the swap line. All DOM chrome, `@night/core`, the director and
its two clocks and the scenario harness are untouched; the pure layout functions change only
where facing does (the attachment offset). Layout already works in flat table coordinates
(`WORLD`), which the 2D world projects by hand and the 3D world places on the table plane.
Effects (arrows, pings, numbers) stay a 2D layer drawn over the 3D world and projected through
its camera **(call)**. Until the free camera arrives, the 3D camera is set up to reproduce
today's projection exactly, so projection and picking are shared math that both worlds use.
*(E4d, 2026-12-30: the 2D world is deleted. The interface stays, with the 3D world as its one
implementation and stand-ins in the tests.)*

**Four stages**, each its own plan and PR, stacked:

**E4a — the seam and the 3D world at parity.** *Built (2026-12-29), behind `?renderer=3d`.* What
differs from the text above and below, or was settled while building:

- Text furniture and badges are upright quads that face the screen, ordered with the table's
  drawing. They do not lie on the felt. *(Text furniture: until E4b. Badges: until the follow-ups.)*
- *(Until E4b.)* A badge keeps to its card's own corner: power/toughness at the card's bottom right, counters at
  its top right. On a far seat's card that is the viewer's top left and bottom left, so the name
  stays readable.
- A far seat's piles, commander and hand are turned with its permanents.
- Effects are the 2D overlay, projected through the 3D camera; ghosts and fly-ins turn with their
  card.
- If the 3D table cannot start (no WebGL 2, or a chunk that does not load), the page draws the 2D
  one and logs one `[3d]` warning. `window.__night.renderer` says which one is drawn. *(E4d, 2026-12-30: there
  is no 2D table to draw. The page says why the table cannot start, and the field is
  `window.__night.table`: `loading`, `ready` or `failed`.)*
- Mipmaps make small card text and thin borders smoother and softer than in 2D, in the hand and
  the stack too.

- *First, the three things the spike left untested*, on the real `table/` package and before the
  bulk of the work: Firefox on Ricardo's machine (the red/blue swap and performance), picking
  among overlapping and tilted cards, and bundle size. If one fails with no workaround, stop and
  bring it back; three.js is the recorded fallback (§8.1). Bundle size fails only if the 3D
  build adds more than 400 KB gzipped to today's JavaScript; below that it is measured and
  reported **(call)**. The Firefox check needs Ricardo at his machine and is an early checkpoint.
- *The seam.* A pure refactor of `TableScene`: presses, drags, hover, prompts and the stack rules
  on one side; a world-drawing interface on the other, with today's drawing as its 2D
  implementation. Proven by the existing unit tests and live specs passing unchanged.
- *The 3D world* as the second implementation, at parity: the same table, the same camera presets
  and follow rules, and everything E1–E3 added (card dragging and shared spots, Tidy, pings,
  Quick Tap, placards above the cards, seat-colored mats, the hover rest, combat lanes and
  arrows). `@pixi/3d` pinned to an exact version. Card faces get mipmaps and anisotropic
  filtering; card materials are unlit so a card looks the same in the hand row and on the table
  **(call, from the spike)**.
- *Parity is judged* by the unit tests (the scene's logic, and the projection and picking math
  both worlds share), every live spec passing with `?renderer=3d`, and side-by-side screenshots
  of the same scenario boards. 3D pixels cannot be checked without a GPU, so they are judged in
  a browser. The refactor may re-point tests at moved internals but changes no assertion.

**E4b — free camera and the room.** *Built (2026-12-30), behind `?renderer=3d`.* What differs from
the text above and below, or was settled while building:

- *Text furniture lies flat* **(Ricardo)**. Nameplates, placards, pile labels and hand counts lie on
  the felt in every 3D view, presets too, and each faces its own seat, so the far seats' text is
  upside down from yours. The upright labels, and a plan to stand plates up in groups under the
  free camera, were dropped.
- *Badges are an overlay* **(Ricardo)**, which reverses E4a's own-corner rule. Power/toughness is
  upright at the viewer's bottom right of the card and counters are at the viewer's top right,
  whatever the card's turn or the camera's. The tap glyph is upright too, under both. *(Changed in the
  follow-ups: this was a misunderstanding. All of them lie on the card and turn with it:
  power/toughness at its own bottom right, the tap glyph in its middle, and one blue pip on its right
  border for counters of any kind.)*
- *A far seat is viewed from its own side* **(Ricardo)**, by the follow camera and by the seat keys
  and the compass alike. A camera move that turns by more than a quarter turn is a swing of 700 ms
  that eases in and out; the others keep their timing. *(The rest of this point is from the
  follow-ups. Before, a swing took the shortest way, and the whole table was always shown from my
  side.)* A swing always goes clockwise as seen from above, there and back. The follow camera stays
  on a far seat's side for its whole turn: when it shows the whole table (combat, my blocks, a
  pull-back), it does so from that side. A pull-back from a pinned far seat does the same. The whole
  table asked for by hand is from my side.
- *The free camera* (as changed in the follow-ups; before, it looked around in place) turns about what
  the middle of the window shows while the right mouse button is held on the table: the point where
  that line meets the table's plane, or 4000 units along it if the plane is farther or not there (about
  8000 on the larger table of Round 2).
  Whatever moves the eye gives it a new point. Turning never changes the distance to it: where the eye
  would leave the room, the turn stops. W, A, S and D move the eye level with the floor, at any time in
  a game and without the button: the first key, or turn of the wheel, takes the free camera from the
  view on the screen. It gets going in 90 ms and comes to rest a little past its stop and back (260
  ms), or stops dead under reduced motion. The wheel is a dolly toward the middle of the window and
  away from it, by its delta (120 units per classic notch, 239 since Round 2), and not a zoom. Letting go leaves the
  camera where it is; Esc glides to the seat that is followed by then. The eye stays inside the room
  and above the felt.
  - WASD belong to the camera alone: `A` attacked with everything before, which now has only its
    button. They do nothing in a text field or with Ctrl, Alt or Meta down.
  - The wheel moves the camera too, also over a card with its preview open. It still scrolls the open
    carousel, and a hand too long for its row while the pointer is on the row; with Alt it zooms the
    card. While the right button is held it is the camera's alone. Panels keep their own.
  - Esc, a seat key or the compass ends the look even with the button or a key still down; it has to be
    pressed again to look around or to move.
  - While the camera is free, or the button is held, Esc releases the camera and does nothing else:
    it cancels no cast, disarms no Pass Until Response, and leaves a card being moved and an open
    fan alone. The next Esc does what it does on the 2D table. An open inspect sheet still closes
    first. Releasing the camera ends a pinned seat view too.
  - A view slides its picture to make room for the panels (`viewOffset`). The free camera eases that
    away in 260 ms (`FREE_CENTER_MS`), or at once under reduced motion, as it drew a door's foot wider
    than its top. The eye moves sideways to make up for it, so what the middle of the window shows
    stays there. A glide back to a view brings that view's slide back.
  - A new game starts without the free camera, wherever the last one left it.
  - The pull-back to the whole table (a prompt that names something off screen, combat) does not
    override the free camera, and neither does a turn change.
  - A left click on bare felt still pins that seat, and so ends the free camera.
- *The room's light is baked* into vertex colors as the room is made: one lamp, a fill, and the
  table's shadow on the floor. There are no real-time lights or shadows. The same room with lit
  materials cost up to 3 ms more GPU time a frame at 1600×900 on integrated graphics. The ceiling has
  a warm glow of its own around the lamp's mount, and the chairs' backs get a little light that fades
  toward the foot. The furniture casts no shadow. The felt, the cards and all text stay unlit.
  *(Changed in the follow-ups: the fill is stronger, and two wall lamps and a window add small lights
  of their own, baked too.)*
- *Our own geometry:* floor, walls, ceiling, the table's body and its legs, which are plain boxes. The
  kit's floor and walls are plain slabs. *From the kit:* four chairs, the lamp, a rug, two bookcases
  and books (50 kB). A model that does not load is left out with one `[3d]` warning.
  *(Changed in the follow-ups: the table is the kit's cloth table, and our own body and legs stand in
  until it has loaded, or for good if it does not. A door, two wall lamps, a window and a third bookcase
  were added; the models are now 90 kB.)*
- *Text sharpens within a budget.* After a camera move, labels and badges are rastered again from the
  middle of the screen outward, for at most about 3 ms a frame (`RASTER_BUDGET_MS`): at once when a
  preset is reached, and at any other pose when the camera has stood still for 120 ms (`SETTLE_MS`) and
  the button is up. A raster is at most 4 times as fine as the preset's (`RASTER_MAX_RATIO`; about 8 since Round 2). Worst
  main-thread frame before and after, `parity` board, 1600×900, integrated Radeon: after a flight 21–25
  → about 4 ms, a follow glide 9–14 → 3.7–4.6 ms, a swing 9–11 → 3.8–4.5 ms. The price is that text at
  the edge of the screen is sharp only 300–390 ms after a glide to the whole table. (With the room, a
  glide's worst frame was 4.1–5.5 ms.)
- *The first frame is a test.* The bare table and its room are made and drawn once before the 3D table
  is accepted. If that throws, or WebGL reports an invalid operation (Pixi only logs a shader that
  does not compile, and its draws are then refused), an invalid framebuffer operation or no memory,
  the page draws the 2D table and logs one `[3d]` warning. Any other WebGL error leaves the 3D table
  and logs one warning with its code. Errors from before that frame are ignored. *(E4d, 2026-12-30: in place
  of the 2D table the page shows the failure message.)*

Known gaps, accepted for now:

- At the whole-table view (1600×900) the far seats' names and life totals can be made out, but upside
  down; their pile counts, and every commander name, cannot be read. At a shallow pitch the plates are
  nearly edge on and even life totals are lost.
- A far card's power/toughness covers the start of its name, and the counters on a far seat's attachment
  can hide under its host. *(Changed in the follow-ups: power/toughness no longer covers the name, and an
  attachment's pip is hidden under its host at every seat.)*
- The eye passes through the furniture, and so do clicks: picking knows only the plane of the felt.
  From a low eye behind a chair, a click on the chair lands on the card it hides.
- The compass keeps its layout when the camera is on the far side: the seat at the bottom of the
  screen can be a cell at the top.
- Nothing was measured on a discrete GPU. On integrated graphics the room and its furniture take the
  GPU's frame at 1600×900 from about 0.9 to 1.7–1.95 ms.

The design as it was:

- *Free camera.* While the right mouse button is held: WASD pans, mouse movement rotates
  horizontally and vertically, the wheel zooms. The presets remain as home positions and the
  camera still follows the active player by default; any manual move is an override, released
  with Esc, exactly like today's camera override. The camera is clamped to the room: it cannot
  pass through walls, the floor or the table top **(call)**.
- *The room.* Table legs, four chairs, a wooden floor, dark walls, a ceiling and one hanging lamp
  over the table. The felt and the cards are the brightest things in view and the room falls off
  into shadow. Our own table top stays; everything else comes from Kenney's Furniture Kit 2.0
  (CC0, 140 `.glb` models), which Ricardo saved as
  `table/public/assets/kenney_furniture-kit.zip` (2026-12-29). It has what the den needs:
  `chair`, `lampSquareCeiling`, `wall`, `wallCorner`, `floorFull`, `rugRectangle`, bookcases and
  small props. Only the models used are unpacked and committed, with the kit's license beside
  them as for the sounds; the archive itself is not committed **(call)**. Empty seats get a
  chair like any other **(call)**.

Of what E4a's review carried into E4b, two items are still open and moved on: the picking of a card
that is easing its half turn (E4c) and the thin furniture outlines (E4d).

**E4c — world-space hand and physical stack.** *Built (2026-12-30), behind `?renderer=3d`.* What
differs from the text below, or was settled while building:

- *The pile* is the real stack on the 3D table, at the table's center. *(Its place and turn are from Round 2 of
  the follow-ups. Before, it turned to face the viewer, with the seven newest cards 12 units apart.)* It is a
  row along the gap that stays put whatever the camera does: the oldest on the left as my side sees
  it, each newer one 44 units to the right and 3 units higher. A long row closes up both ways: it is
  never wider than four cards, nor its top more than 21 units up. Each item faces its controller's side of the
  table and keeps the facing it arrived with. The bridge names that controller, for spells as for abilities; where
  it cannot, the item faces its source's controller, else my side. A trigger's ghost flies to its item's place. The screen pile is the mirror: the same cards, the same clicks, the
  same tab and setting. `stackHidden` hides the mirror only.
- *The placards make room.* While the stack is not empty the life placards slide apart, each side by half the
  row's width, at every view. The slide takes 240 ms, and begins to go back at once when the stack empties.
- *The camera leaves room for them.* A seat view in the left column always leaves the viewport panel's width
  free, or the screen pile's if that is wider. Where the row is so long that a seat view would cut a placard
  off, or have it under the panel, the camera pulls back to the whole table until the row is shorter or
  gone, as it does for a prompt that names something off screen.
  *(Both points are as in Round 2. Before, the slide was 62 or 103 units, and the camera left 72 px.)*
- *A click goes to the card seen on top.* A pile card that the ask does not name swallows the click, even
  over a placard that it does name: a click that does nothing can be made again, a wrong answer cannot be
  taken back. *A drop* answers with the pile card seen on top if the ask names it, else with the player
  whose placard is beneath, else with nothing.
- *A card that leaves the pile* stays above it and the placards until it lands. A permanent lands on its
  controller's side.
- *The swap line* is the top of the hand band, with 12 px of hysteresis to either side. Above it the
  dragged card is the 3D one, square to the camera, at the size and place of the sprite. The cast line is
  unchanged, so between the two a release sends the card home and answers nothing.
  - The row is drawn over the 3D view, so a mask in the shape of the held card cuts it out of the row.
    Without it the card dropped behind its neighbors at the line.
  - The glow of a held card is lost where it is over the row **(accepted)**. Arrows and damage numbers
    are drawn over a held card **(accepted)**.
  - A held commander is the 3D card on both sides of the line, as it has no 2D copy.
- *Your hand in the world shows only with the free camera.* At the preset views, on a swing and on the
  glide back after Esc it is hidden, cannot be clicked, and the harness reports no `world` rect for it. A
  small hand's fan beside the row looked like a second hand. It fades in and out in 150 ms. *(Changed in
  the follow-ups: it shows at every view, takes the pointer there, and only fades in, when there is a
  hand to show. Both showing the same hand is intended.)*
  - The fan floats at your own edge of the table, 75 units up. It follows the row's order, scroll and
    sort, and tilts with the camera from 6 to 75 degrees. From across the table it shows card backs and
    takes no input.
  - A press on the fan is a press on the card in the row: hover opens the preview panel, a click acts as
    on the row, and a drag casts. A drag from the fan must cross the cast line *and* rise half the hand
    band (99 px at 1600×900). It never sorts or scrolls the hand. A finger or pen that wobbles on a card
    does not cast it.
- *The row fades* while the right button looks around, and is back when it is let go. A card under the
  pointer then rises, also if the mouse drifted as the button came up. *(Changed in the follow-ups: the row stays while
  looking around. The card under the pointer still rises when the look ends.)*
- *Screen cards have a texture cache of their own* on the 3D table, without mipmaps. Until a card's
  picture is ready in one cache, the other's is shown. Screen cards on the 3D table now match 2D pixel for
  pixel (software GL, DPR 1 and 2). Before, a hand card had 35% (DPR 1) and 47% (DPR 2) of the 2D edge
  energy, and the front card of the stack 28% and 75%.
- *The harness* still reports one actor per object. `screen` is the row's or the mirror's rect, also while
  the mirror waits past the right edge. `world`, new and optional, is the card in the pile or the fan.
- *Size, gzipped.* The JavaScript that only the 3D table loads is 201 kB (200 before). The main chunk of
  the 2D page went from 146 to 151 kB, because the scene's new code is in it.
- *Tests.* `e2e/scenarios/hand-stack.spec.ts` plays the pile, both hands and the far seat on the real rules
  server; it runs on the 3D table only. `npm run e2e:parity` adds `e4c-*.png`.

Known gaps, accepted for now:

- The portraits are held twice on the 3D table, about 1.3 MB plain and 1.7 MB with mipmaps each. With both
  caches full (220 each) that is about 0.65 GB by arithmetic, not measured. E4d should look at it again.
- A face-down card on the screen pile is slightly soft: both caches share one card back, with mipmaps.
- An ability's face has no picture to borrow, so its first showing can still flash its text frame.
- When an ask names spells on the stack, the mirror spreads and covers the pile at my own seat (1600×900,
  log open). The spread cards take the click there; the pile's do where nothing covers them.
- From a low eye the pile's height hardly shows, and the older cards are hidden behind the top one.
- ~~With seven attackers in a lane and a spell on the stack, the last one passes under the outer end of a
  placard. With the free camera the sixth just does.~~ Gone in Round 2: fighters stand clear of the placards
  however far they slide.
- With the free camera and nine items on the stack, the screen pile can cover part of a life total.
- In windows about 900 to 1217 px wide the slid placard may lose a few px under the viewport panel. *(Not
  looked at again at those widths since Round 2, which pulls the camera back for a placard it would cut off.)*
- When the stack refills 100 ms or more after it emptied, the placards show a part of their slide.
- A chair within 400 units of the eye could cut into a held card.
- A hand card that is discarded while it is held starts its flight behind the row.
- If Esc or a seat key ends a look with the button still down, letting go over a hand card does not raise it.

For Ricardo's judgment, in a real browser on a real GPU, as everything was drawn by SwiftShader here:

- the edge of the hole around a held card, also at a high DPR, and the moment of the swap;
- how the fan and the row fade, and how the placards' slide and the flights to and from the pile feel;
- the sharpness of the screen cards, and whether a card still flashes its text frame on its first showing;
- narrow windows, where the slid placard may lose a few px under the panel;
- the fan from behind the chair, whose back hides most of it;
- the look of a deep pile. *(And seven attackers in a lane with a spell on the stack, until Round 2.)*

The design as it was:

- *World-space hand.* Your hand floats below your placemat in the world, visible only to you,
  and is mirrored as the flat row along the bottom of the screen. A card can be dragged to cast
  from either. Opponents' hands stay card backs. The screen row is the only 2D copy of a card;
  crossing the swap line just above it trades the 2D sprite for the 3D card at a matched pose.
- *Physical stack.* Cards pile at the table center as they are cast, above the placards. A
  permanent spell drops from the pile onto its controller's battlefield; other spells resolve and
  fly to their zone. This pile is the real stack. E3b's screen pile, its tab and the "Hide the
  Stack" setting become its mirror: same contents, same rules for reopening. Targeting a spell or
  ability works on either **(call)**.

Carried into E4c from E4a's review, all closed:

- ~~`pose.lift` is documented as height, but both worlds draw it as a slide on the table plane. A hand in the world needs real height, and `pick` has none.~~ A pose has a real `height`, a yaw and a pitch, and picking knows them. `lift` is still the slide (carried into E4d).
- ~~An actor lives in exactly one space; the screen mirror needs two drawings of one key.~~ The second drawing is an actor of its own under the same key.
- ~~Hover lift, `hitBounds`, `fadeHandEnds` and `cardAt` are tied to `view.eventMode` and screen sprites.~~ A press or hover on either drawing goes to the one card.
- ~~Mipmaps and anisotropy are set on the one shared card-texture cache, which softens the hand and stack sprites in 3D. Decide the filtering per use here.~~ Two caches; the numbers are above.
- ~~No 3D test of the seam covers a drag (command zone → pinned drag → stack, or a transition landing mid-drag), and `reproject` is untested for a tapped card.~~ Both have tests.

Carried into E4c from E4b, all closed or moved on:

- ~~A card easing its half turn is picked by its unturned footprint (`cardQuad` ignores `facing`), and rotation and facing ease separately. *(From E4a.)*~~ Picked as it is drawn.
- ~~A look that ends over a hand card does not raise it until the pointer leaves the card and comes back.~~ It rises.
- ~~A swing that is sent elsewhere on its way starts again from zero speed.~~ Kept, with tests: the one redirect that starts a long swing again turns it back.
- The first pass over the images after a camera move (`softImages`) is outside the raster budget, and text that is new or has changed is rastered at once. *(Kept; carried into E4d.)*
- ~~Untested: the harness's `toScreen` on the 3D world (its test uses the 2D one), the wheel's `deltaMode` on its way through the scene, and the line in `mount` that tells the 3D world whether the look is held.~~ All three have tests.
- ~~A model request that never ends keeps `scene().animating` true, so the harness waits for it. Play is not affected.~~ It stops counting after 15 s.

**E4d — the flip.** *Built (2026-12-30).* The 3D table is the only table. What was deleted and kept, and what
was settled while building:

- *Deleted:* the 2D world and every branch on the renderer; the switch (`?renderer=`, `NIGHT_RENDERER`, the
  `*:3d` npm scripts); the projection made by hand for the 2D table; the touch gestures, the hint to turn a
  phone, their specs and scenario, and the `touch` job of the nightly run. The app's source lost about 470
  lines on balance.
- *Kept, though it looks like a leftover:*
  - `camera/camera.ts`, which still frames the presets. It now projects through `camera/pose.ts`, the
    camera math the 3D world uses, so there is one projection.
  - The compact layout, which is for small windows and not for phones.
  - The inspect sheet, which a right-click and a click on a name in the log open.
  - `CardView2D` and both texture caches: the hand row, the screen pile and drag ghosts are still Pixi
    sprites, and they need pictures without mipmaps.
  - `FurnitureLabels`, `sharpening` and `loading`, which the 3D world uses itself. *(Changed in the
    follow-ups: `offersHand` was on this list, and is deleted.)*
  - The record of a pressed card, which Quick Tap needs to swallow a press that began before Q.
  - The `WorldRenderer` interface, for the stand-ins in the tests.
  - "No pose" never meant 2D. It means that the camera is at a preset, and those branches all stay.
- *The framing did not move.* Where the presets put the felt was written down as numbers from the 2D table's
  own projection, at four window sizes, before that was deleted. The one that is left lands on them within
  1e-6 px.
- *A table that cannot start says so.* A small panel names the cause and has a Reload button; the rest of the
  page (home, lobby, chat, prompts) stays usable, and the console gets one `[3d]` warning. It is at the
  bottom center at home and in the lobby, and under the instruction line in a game.

  | Cause | When | Text |
  |---|---|---|
  | `download` | A chunk does not load, as in a tab left open over a deploy | Couldn't download the 3D table. Reloading usually fixes this. |
  | `unsupported` | The browser has neither WebGL 2 nor WebGPU, or the renderer it gives cannot draw 3D | This browser can't draw the table: it needs WebGL 2 or WebGPU. |
  | `start` | Anything else, the first frame's test included | The table couldn't start. |

  Unit tests cover each cause, and that a failed start leaves nothing behind. There is no live spec: the
  panel was checked by hand, with one chunk's request blocked, at home, in a lobby and in a game.
- *The 3D code is still loaded apart from the page's own*, and all of it is asked for as the page opens.
  Gzipped, the entry chunk is 148 kB (296 kB with what it imports up front) and the 3D table adds 219 kB, or
  251 kB if both of `@pixi/3d`'s GPU backends are counted.
- *The fan's cards ask for their own pictures only while the fan is seen.* At a preset view they borrow the
  row's. *(Changed in the follow-ups: the fan is seen at every view, so they always have their own.)*
- *A view is judged by its own frame.* The camera pulls back to the whole table for a point that a seat view
  does not show; it now counts the room beside the log as that view has it, the viewport panel's included.
- *Tests.* The scenes in the unit tests stand on the real 3D world, without a GPU. Where they used to be held
  against the 2D table they are held against numbers written down from it. Core 557 as before, table 1279 →
  1293. `npm run e2e:parity` now takes review shots: `e4-review-*.png` for the boards that were shot as
  2D/3D pairs, and `e4b-*` and `e4c-*` as before.

Decisions made on the way, each cheap to change:

- A pen or a finger on a desktop acts as a mouse without a right button. Two guards stay for it, so that no
  card stays raised after it lifts and none rises under it.
- The harness's `renderer` field became `table`: `loading`, `ready` or `failed`. A live spec fails at once on
  `failed`.
- No live spec for the failure message, as above. If the panel is ever wired up wrong, only a person sees it.
- CI limits: the scenario job went from 30 to 60 minutes and the job of each live spec from 90 to 150. The 32
  scenario specs take 10.5 minutes on Ricardo's desktop and 13.4 on 4 threads (2 cores) of it. A runner's
  cores are slower, by a guess of up to two times, and that job also needs about 3 minutes of setup and
  bridge tests. The longest live spec, `resilience`, took 8.6 minutes here, but its two games depend on
  chance: 20 minutes on a runner and 46 in a container of a runner's size, both on the 2D table. 150 is over
  the spec's own limit of 110. **No CI job has ever drawn the 3D table**, so the first nightly run is the
  real test.
- Left alone on purpose: the sizes of the texture caches, `lift` beside `height`, a lost graphics context,
  and the phone tags in `index.html`.
- The touch code went first, then the tests moved to the 3D world, and only then was the 2D world deleted, so
  that `npm test` passed after every step. One step's review fixes were made along with the next step, as a
  commit of their own.
- A check that keeps the end of a drag from counting as a click on the held card may be impossible to reach
  now. It stays, as proving that is not worth the risk.

Known gaps, accepted for now:

- If the browser drops the graphics context while the table is up, nothing handles it. Reload.
- The first frame's test draws only the felt and the room, so a shader that fails for cards or labels alone is
  not caught. On WebGPU a shader that does not compile is reported too late for the test.
- If Pixi fails to start for some other reason than a missing chunk, in a browser that can draw 3D, the page
  still says "Couldn't download".
- The failure panel cannot be dismissed. In a short window it can cover part of a prompt or of the log.
- A pen or a finger on a desktop has no right button, so it cannot inspect or look around. It opens no hover
  preview either.
- Each portrait is still held twice for the cards on the screen, with and without mipmaps. The fan no longer
  adds the second copy while it is hidden. What that saves was not measured.
- When the camera goes free, the hand's second pictures are decoded at that moment. Nobody has measured
  whether a full hand makes that a visible hitch. *(Changed in the follow-ups: they are decoded as cards
  come to hand.)*
- A deliberate change of the framing means writing down new numbers in `table/test/`: `framing.test.ts`,
  `frozen-view.ts`, `pose.test.ts` and `world-pick.test.ts`. *(Since Round 2 `regen-frozen.ts` there writes them
  to `frozen-numbers.ts`. They come from the camera under test, so they catch only a change nobody meant.)*

For Ricardo to check, in a real browser on a real GPU, as everything here was drawn by software:

- **Firefox.** Textures built on a canvas swap red and blue there. Nobody has looked at the 3D table in a real
  Firefox; a headless one only drew the demo table (E4b).
- **60 fps on integrated graphics** (§3).
- **The failure message:** block one 3D chunk in the browser's developer tools, reload, and see the panel and
  its button.
- **A pen or a touch screen on a desktop:** cast by dragging, and no card stays raised afterward.
- **The fan with a full hand:** it appears without a hitch when the camera goes free. *(Changed in the
  follow-ups: it is out at every view, so look for the hitch as the hand is dealt.)*
- The lists from E4b and E4c, below and above, which nobody has gone through yet.

The design as it was: 3D becomes the default. The 2D world implementation, the hand-built perspective
projection, the phone and touch code, and the switch are deleted; there is one renderer to maintain. A last
pass on Firefox and on integrated graphics at 60 fps (§3).

Carried into E4d from E4a's review:

- ~~The scene asks `this.renderer === '3d'` in many places instead of asking the world; they go with the 2D world.~~ Gone.

Carried into E4d from E4b. What is not struck out is still open:

- ~~The first-frame check falls back to the 2D table, which the flip deletes. Decide what the page shows instead.~~ The failure message. On WebGPU a shader that does not compile is still reported too late for the check.
- `World3D` starts and draws the demo table in headless Firefox (162), with no fallback. Nobody has played on it there, and its frame rate was not measured.
- Not measured on a discrete GPU or at 4K, where the room costs the most fill.
- Model URLs are absolute from the root (`/models/…`), so a deploy under a sub-path would not find them.
- The first-frame check draws only the felt and the room. A shader that fails only for cards or labels
  is not caught, and neither is a failure on WebGPU.
- The eager JavaScript grew by about 12 kB gzipped with E4b: the pose, look and director code, plus
  Pixi's bitmap-text modules, which the models' `Assets` import pulled into a shared chunk. A manual
  chunk rule can undo part of it. *(It matters less now: every page loads the 3D code too.)*
- For Ricardo's judgment, on a real monitor, in Chromium and Firefox: how the camera feels (its speed,
  the pitch limits, the wheel's step, how often it swings during a far player's turn), whether the flat
  text can be read, and the look of the room.
- Not tried on Windows: there the context menu comes after the right button is released, which only a unit test covers.
- Furniture outlines thin out with distance. The 2D table kept them at 1 px or more. *(From E4a.)*

Carried into E4d from E4c. What is not struck out is still open:

- `lift` is still a slide on the table plane beside the real `height`. *(Left on purpose: a wide change that nobody would see.)*
- The first pass over the images after a camera move is outside the raster budget, and new or changed text is rastered at once. *(From E4b.)*
- Each portrait is held twice, with and without mipmaps. *(Less often now, see above.)*
- ~~Phone support is dropped, but the touch code and its specs are still there. They go with the flip.~~ Gone.
- A drag's end does not look at the pointer's id. *(Left on purpose: it only mattered for touch.)*
- A hand sprite on its way back to the row does not count in `scene().animating`.
- The list above for Ricardo's judgment.

**Follow-ups, Round 1 as built** (2026-12-30). Ricardo checked E1–E4 in the browser and asked for the
changes in `docs/plans/2026-12-30-expanded-client-followups.md`. What they reverse above is noted at each
place. In short:

| Was | Is |
|---|---|
| Badges upright at the viewer's corners | They lie on the card and turn with it |
| A plate that names each kind of counter | One blue pip; a click on it opens the inspect sheet, which lists the counters with a note on each |
| Loyalty and defense named on that plate | A number where a creature has its P/T; those counters alone give no pip |
| The hand's fan only with the free camera | The fan at every view |
| The row fades during a look | The row stays |
| The preview after 350 ms | After 60 ms |
| A dragged card keeps its highlight | It turns gold while letting go would cast it |
| The free camera turns in place, 1200 units/s, stops dead | It orbits what it looks at, 2000 units/s, with a small settle |
| A swing takes the shortest way | A swing goes clockwise |
| The whole table always from my side | From the side of the seat that is followed or pinned; asked for by hand, from mine |
| Plain table, two bookcases | A cloth table, a door between two wall lamps, a window with blinds, a third bookcase, more light |
| Trigger order: XMage's own setting only | The client answers what XMage still asks, with the first ability offered |
| A picker with "cast" as its only choice | The bridge answers it; the client never sees it |

The calls made on the way and what is left for Ricardo's eye are in that document, under "As built".

**Follow-ups, Round 2 as built** (2026-12-31). The table became larger, and what lies at its center moved. In short:

| Was | Is |
|---|---|
| A table of 2516 units' width | 5012 × 2958, rail included. Each mat's board is 16 × 8 cells of 140 × 128: 6 rows of permanents, 2 of lands |
| The near and the far mats meet at a seam | A gap of 4 cells (512) between their boards, for placards, stack and combat |
| Lands at 3/4 the size of other permanents | The same size |
| A card lies anywhere on its mat | On a grid of 1/5 by 1/4 of a cell |
| A dragged card slides on the felt | It rises 60 units and falls onto its ghost; others see it float too, without the ghost |
| Placards one row high, counters on the nameplate | 400 × 236 each, in a 2 × 2 grid, with all counters and three commander damage chips |
| Attackers and blockers in lanes along the seams and at the center corner, tilted there | One row a seat, outward from the placards, in its own half of the gap, never turned |
| An arrow to the target for 1.5 s | A short pointer in the defender's color for as long as it attacks; the whole line while the pointer is on the attacker |
| Blockers in contact with their attacker | Across the gap from it, with a line: always when straight across, else on hover |
| A pile that turns to the viewer | A fixed row; each item faces its controller, as it did on arrival |
| Two abilities with one text look alike on the stack | Pointing at an ability draws an arrow to its source |

The room, the walls and the camera's distances and speeds grew with the table (`TABLE_GROWTH`, 1.99); furniture kept its
size. At a seat's view a card is about half as large on the screen as before.

**Known risks.** `@pixi/3d` is pre-1.0 and has had no release since the spike; the seam keeps a
move to three.js confined to one implementation. Rules text is readable only up close in 3D, so
hover and inspect stay essential. A long-lived stack of branches behind a switch drifts from
`main`; each stage merges its base in rather than rebasing.

## 7. Protocol additions (all additive, v1)

Written into `docs/protocol/v1.md` before any code.

- `game.action {kind:'undo'}` → XMage `UNDO`, for plain priority only. The client does not send it yet
  (§6.1, Undo).
- `game.action {kind:'prefs', stops:{mine, theirs}, autoOrderTriggers}` → XMage `UserData` for
  the seat (per-step stops and trigger auto-order).
- **Table relay**, new, bridge-owned state per game:
  - `table.ping` client → server, rebroadcast to all seats as `table.pinged`: a card id or a table
    point. A point is seat-relative, `{seat, u, v}`, because each client lays the table out with
    itself bottom-left.
  - `table.move` client → server: card id + `{u, v}`; throttled while dragging, one final message on
    drop. `table.tidy` re-lays out a seat's cards. Both are rebroadcast as `table.placed`.
  - `table.layout` (the whole table) follows every keyframe, and `table.placed` carries a new card's
    default spot, so every client and every reconnect sees the same table.
  - A spot is `{seat, u, v}` over the seat's board rectangle (the battlefield area inside its
    quadrant, without nameplate and zone furniture), on a grid since protocol §10.2 was changed for
    Round 2. The bridge moves a spot off the grid to the nearest point of it.
  - The bridge checks that the mover controls the card and that `u`, `v` are in `[0,1]`; it keeps a
    card's spot for the whole game.

## 8. Order and gates

E1 → E2 → E3 → E4. E1–E3 are independent enough to reorder; E4 goes last because E3's drag and
placement work defines what the 3D table must reproduce.

### 8.1 The 3D gate

**Spike verdict, 2026-12-28: `@pixi/3d` is viable; three.js stays the fallback.** The throwaway
probe (branch `worktree-agent-a7bc397b275bb9404`, commit `51ba08f`, `spikes/pixi3d-table/`) ran
headless on a real GPU and was checked by screenshot. Ricardo drove it afterwards (2026-12-28): the prototype looks good, and
hand-to-table dragging and the camera movement feel right. The gate is passed.

- 2D and 3D share one Pixi application, canvas and textures. The hand and HUD stay ordinary Pixi.
- Table, room, shadows, ~100 cards plus a 60-card deck, free camera, hover, drag on the table
  plane and a stack-to-placemat tween all worked. Steady 60 fps, ~26 draw calls, 0.2 ms of script
  per frame (WebGL2; WebGPU unverified).
- **A card cannot be half 2D and half 3D.** Hand ↔ table works by swapping the 2D sprite for a 3D
  card at a matched pose on a line just above the hand, then laying it down as the pointer
  rises. E4's world-space hand should make the screen row the only 2D copy and plan around that
  swap line.
- Lit 3D cards and 2D sprites of the same texture differ in brightness; continuity needs an unlit
  fade or unlit card materials.
- Card faces need mipmaps and anisotropic filtering turned on (both off by default) to stay
  readable at a tilt. Rules text is readable only up close, so hover/inspect stays essential.
- Risk: the package is days old and pre-1.0. The scene logic is mostly renderer-agnostic, so
  switching to three.js early would be cheap; pin the version exactly.
- Not tested: Firefox, phones, the `table/` upgrade to Pixi 8.24, bundle size, overlapping-card
  picking.

## 9. What this changes in the July table design

| July decision | Now |
|---|---|
| Camera: presets only, "free pan/zoom is not wanted" | Presets stay as homes; a free camera is added (E4). |
| Cards always upright, never rotated per seat | In 3D, cards face their controller; far seats are turned 180° (E4). |
| Layout is a pure function of state; cards reflow | Battlefield positions are player-owned shared state, on a grid. The layout function only supplies default spots and Tidy (E3). |
| Renderer: 2D Pixi, depth faked | Real 3D in the browser (E4). |
| Hand is screen-space only | World-space hand, mirrored to the screen (E4). |
| Life totals on nameplates | Placards at the table center (E3), a 2 × 2 grid that fills it (follow-ups). |
| Two halves that meet at a seam; lands smaller than the rest | A gap of four cards between them, and one card size (follow-ups). |
| Attackers march to the border they share with the defender, blockers in contact | Both stand in their own half of the gap, with a short pointer at each attacker, and lines as in §6.4 (follow-ups). |
| Enter is only "primary affirmative" | On a plain priority ask, Enter is Pass Until Response; Shift+Enter is Pass Turn (E1). |
| Every seat is always asked for priority (no information leak) | Reversed: a seat with no legal action is passed automatically, except in Full Control (E1). |
| Hover preview behind Alt | Hover shows it directly, after a short delay (E3; 60 ms since the follow-ups). |
| Phone and small-screen support (2026-11-14) | Dropped. Desktop only. |

## 10. Open, for Ricardo

Nothing open.

Resolved: the room uses found CC0 models, Kenney's Furniture Kit (§6.4). E2's sounds were found, not made. They are CC0 files from Kenney's Casino Audio, Interface
Sounds and Impact Sounds packs (`table/public/sounds/README.md`).

## 11. Left to the builder

Tuning values (drag throttle, ping rate limit, camera limits, animation timings); the exact look
of the settings panel, the ping ripple and the placards; how the phase strip and Full Control
indicator are drawn; file layout inside `table/src`.
