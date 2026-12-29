# Commander Night — Expanded Table Client Design

**Status:** approved by Ricardo, 2026-12-28. Source: `expanded-client.md` (Ricardo's rough plan) plus
the design conversation of the same day. Lines marked **(call)** are choices made while writing
this up, not things Ricardo decided; correct them freely.

This document amends `docs/plans/2026-07-21-table-client-design.md` (the table client) where the
two disagree; §9 lists exactly which of its decisions change.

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
| Auto Order Triggered Abilities | XMage has a per-user preference that auto-orders *identical* triggers; other cases still ask. It is already on by default for every seat, so this toggle is what lets a player turn it off. Sent with the seat preferences (§7). |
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

Existing keys stay: `1`–`4` and `0` for camera presets, arrows for carousel pages, `Esc`, `A`.
`F4` and `F6` stay as they are **(call)**; Shift+Enter duplicates `F4`.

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
- Its controller can drag it anywhere on the placemat. Every client sees the drag live.
- **Tidy** re-lays out all of that player's cards with today's layout rules (lands row, spells
  row). Today's layout function survives as exactly two things: the default spot for a new card,
  and Tidy.
- Attackers still step forward during combat and return to their own spot afterwards **(call)**.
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
- Nothing prevents a player from overlapping their own cards; Tidy is the remedy **(call)**.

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
seat color. A placard holds **life and what kills you**: the life total as the big number, then
commander damage, poison and incoming unblocked damage as chips. The nameplate keeps the player's
name, commander name and other counters, and gets narrower. A player can be targeted by clicking
either the placard or the nameplate; both show the target ring and the incoming-damage warning.
Life and damage numbers and arrows aimed at a player land on the placard. Placards are drawn above
the battlefield cards, so nothing on the felt hides a life total. A press on a placard goes to the
card beneath it unless that player can be picked (a target prompt, or an attack being declared).

**Commander damage** chips are filled with the color of the seat whose commander dealt it (its
owner: the chip must not change color when a commander is stolen) **(call)**. A seat with one
commander shows only the amount; with two, each chip also carries the start of the name. When the
owner cannot be worked out the chip keeps today's dark red. Two exceptions to the color rule, both
because the game state carries no owner: a commander that is stolen and first seen after a reload
shows its controller's color until it is seen in a command zone; and a double-faced commander,
whose battlefield id differs from its command-zone id, always shows its controller's color. When a
placard is crowded, names are shed first, then the smallest commander damage amounts fold into
`+N`; poison and then incoming damage fold last.

**Hover:** resting the pointer on a card for a short delay (about 350 ms) opens the preview, with a
details panel beside it: types, power/toughness and damage, loyalty, counters, status (tapped,
summoning sick, token, copy, face-down, transformed, commander) and what it is attached to or
carries. Alt still opens it at once. The wheel keeps scrolling and Alt+wheel keeps zooming, so the
delay is all that separates hover from scroll. A click on a card spends its rest until the pointer
leaves it, so a card just clicked does not open its preview; right-click only inspects. Phased-out
status and a breakdown of what changed power/toughness are left out: the bridge does not send them.

**Stack hide:** today's screen-space stack pile (right edge) gets a tab that hides and shows it,
plus a Settings toggle; the choice is remembered. Hidden, the pile collapses to the tab with the
item count and the camera takes its room back. It reopens by itself while a prompt asks you to pick
something on the stack: a target choice only, not priority or mana payment. There is no world-space
stack yet; that arrives with E4, and the screen pile then becomes its mirror **(call)**. Which
player controls each stack item is not shown: the game state does not carry it for spells.

### 6.4 E4 — 3D

- **Renderer port.** The 2D renderer and the phone/touch-specific code are deleted once the 3D
  table reaches parity; there is one renderer to maintain **(call, following the phone decision)**.
  Replace the render layer (`CardActor`, `Effects`, `textures`, camera, the
  drawing half of `TableScene`). Keep the director, the two clocks, the pure layout functions,
  every store and all React chrome.
- **Free camera.** While the right mouse button is held: WASD pans, mouse movement rotates
  horizontally and vertically, the wheel zooms. The presets remain as home positions and the
  camera still follows the active player by default; any manual move is an override, released
  with Esc, exactly like today's camera override (Ricardo, 2026-12-28). The camera is clamped to the room.
- **The room.** Table with legs, chairs, floor, walls, ceiling, lamps. Low-poly, loaded as glTF.
  Found or built is open (§10).
- **World-space hand.** Your hand floats below your placemat in the world, visible only to you,
  and is mirrored as the flat row along the bottom of the screen. A card can be dragged to cast
  from either. Opponents' hands stay card backs.
- **Physical stack.** Cards pile at the center as they are cast. A permanent spell drops from the
  pile onto its controller's battlefield; other spells resolve and fly to their zone.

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
    quadrant, without nameplate and zone furniture).
  - The bridge checks that the mover controls the card and that `u`, `v` are in `[0,1]`; it keeps a
    card's spot for the whole game.

## 8. Order and gates

E1 → E2 → E3 → E4. E1–E3 are independent enough to reorder; E4 goes last because E3's drag and
placement work defines what the 3D table must reproduce.

### 8.1 The 3D gate

**Spike verdict, 2026-12-28: `@pixi/3d` is viable; three.js stays the fallback.** The throwaway
probe (branch `worktree-agent-a7bc397b275bb9404`, commit `51ba08f`, `spikes/pixi3d-table/`) ran
headless on a real GPU and was checked by screenshot; nobody has driven it by hand yet, and
Ricardo's own feel pass is the remaining gate.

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
| Layout is a pure function of state; cards reflow | Battlefield positions are player-owned shared state. The layout function only supplies default spots and Tidy (E3). |
| Renderer: 2D Pixi, depth faked | Real 3D in the browser (E4). |
| Hand is screen-space only | World-space hand, mirrored to the screen (E4). |
| Life totals on nameplates | Placards at the table center (E3). |
| Enter is only "primary affirmative" | On a plain priority ask, Enter is Pass Until Response; Shift+Enter is Pass Turn (E1). |
| Every seat is always asked for priority (no information leak) | Reversed: a seat with no legal action is passed automatically, except in Full Control (E1). |
| Hover preview behind Alt | Hover shows it directly, after a short delay (E3). |
| Phone and small-screen support (2026-11-14) | Dropped. Desktop only. |

## 10. Open, for Ricardo

1. Room models: find free assets, or make them? Not blocking; needed by E4.

Resolved: E2's sounds were found, not made. They are CC0 files from Kenney's Casino Audio, Interface
Sounds and Impact Sounds packs (`table/public/sounds/README.md`).

## 11. Left to the builder

Tuning values (drag throttle, ping rate limit, camera limits, animation timings); the exact look
of the settings panel, the ping ripple and the placards; how the phase strip and Full Control
indicator are drawn; file layout inside `table/src`.
