# Expanded client: follow-ups from the browser check

Ricardo checked PRs 25–33 in the browser on 2026-12-30 and found the expanded client about 90% of
the way there. This is the rest: what he asked to change, what did not behave as described, and
the larger table redesign he described afterwards. The branch `expanded-followups` sits on
`expanded-e4d-flip` (PR 33).

Items are his notes and answers, lightly edited. *Italics* are my reading of a point he left open;
each is cheap to change.

The work is in two rounds. Round 1 is tweaks and bugs on the table as it is. Round 2 changes the
table's size and layout, and touches the bridge (default spots, the grid) and so the protocol.

## Round 1: tweaks and bugs

### Free camera

- [x] **A1. Faster WASD**, with a small overshoot so the camera settles into its final position.
      Not much of it.
- [x] **A2. Orbit instead of turning in place.** Looking around rotates the camera about the point
      where the ray from the camera's viewpoint meets the table's surface. Directions stay as they
      are: left is counter-clockwise, right is clockwise. Look speed and pitch limits are good.
      When the ray misses the table, the pivot is a point slightly outside the table's top
      surface. *My reading: the point where the ray meets the table's plane, pulled in to a
      rectangle a little larger than the table top.*

### Follow camera

- [x] **A3. The half turn to a far seat always goes clockwise.**
- [x] **A4. Hold the far player's orientation for their whole turn.** It turns around too often
      now.

### Cards

- [x] **A5. P/T and the tap glyph are overlays on the card and follow its orientation.** Upside
      down on the far side of the table is fine: more realistic. (The upright overlays of E4b were
      a misunderstanding.)
- [x] **A5b. Counters as Arena does them:** one blue pip on the card's right border, whatever
      counters it has. Clicking the pip opens the inspect sheet, which explains the counters.
- [x] **A6. Hover preview with little to no delay** (350 ms now).
- [x] **B2. A card held out of the hand loses its glow, or changes its color, when letting go
      would cast it.** Today it never loses it. *My call: the glow changes color above the cast
      line.*

### The hand

- [x] **A7. The fan on the table is out at all times**, not only with the free camera. The row on
      the screen stays: both showing the same hand is intended.
- [x] **A8. The row does not hide while looking around.**
- More hand tweaks are to come from Ricardo; not yet described.

### The room

- [x] **A9. A touch brighter.**
- [x] **A10. West wall: a door with a lamp on each side.** (North is up in the home view.)
- [x] **A11. East wall: a window with blinds**, or a solid pane of light if the kit has none.
- [x] **A12. South wall: a bookshelf.** The north wall's bookshelves are good.
- [x] **A13. The table model: `tableCloth.glb`, scaled to fit our table**, in place of the
      fallback four legs. To be adjusted further by eye.

### Bugs

- [x] **B1. A left click on bare felt does not end the free camera.** The checklist said it does.
      *Find out which is true, then make the code and the docs agree; no behavior was asked for.*
- [x] **B4. Auto-order triggered abilities does not seem to work** (E1 seat preference). Seen in a
      real four-player game.
- [x] **B6. Casting Stonecoil Serpent asks "choose cast or ability" with casting as the only
      option.** It never happened with the old client.

### Settled, no work

- Pings: a burst of 4 is plenty. Two quick pings are by design.
- Pen and touch on the desktop: no need to test or support.
- Seat red and danger red can't be told apart by hue: no need to.

### As built

Built on 2026-12-30; the plan is `2026-12-30-expanded-client-followups-round1-plan.md`.

Calls made, each cheap to change:

- **Orbit (A2).** *(Redone after Ricardo tried it: a pivot that stayed behind when the keys or the wheel
  moved the eye, or that was pulled in to the table, swung the picture, and a wall or the ceiling pulled the
  eye in.)* The model is Tabletop Simulator's camera. The pivot is always on the line through the middle of
  the window: where it meets the table's plane, or 4000 units ahead (`ORBIT_REACH`) when it looks at a wall.
  The wheel goes along the same line. At a wall, the ceiling or the felt the turn and the wheel stop. The
  eye stays above the table, so one can hardly tilt above the horizon.
- **Settle (A1).** The overshoot is 4% of the way from letting go of the key to the stop, about 4 units.
  That may be too little to see (`PAN_OVERSHOOT`).
- **WASD and the wheel without the right button.** *(Asked for after Round 1.)* They move the camera at any
  time in a game; the first use takes the free camera from the view on the screen, and Esc returns. The
  wheel still scrolls the open carousel, and a long hand while the pointer is on its row; Alt and the wheel
  zoom a card. `A` no longer attacks with everything: that has its button. Letting go of the right button
  does not stop a key that is still down.
- **Clockwise (A3).** Only turns of more than a quarter turn. They always take 700 ms, so a glide from the
  free camera that has to turn up to three quarters of a circle looks faster.
- **Holding the side (A4).** On a far player's turn I choose my blocks from their side. A pull-back from a far
  seat I pinned stays on that side too, and Esc during a far player's combat shows the whole table from their
  side. Backtick is always from mine.
- **Counters (A5b).** The pip is 22 px of the card's own size with a white ring around it. A
  planeswalker's loyalty and a battle's defense show as a number where a creature has its P/T, and those
  counters alone give no pip; the inspect sheet still lists them. An attachment's pip is
  hidden under its host; a right-click on the attachment still lists its counters.
- **Cast highlight (B2).** Gold above the cast line, also for a commander dragged from the command zone. Off
  the canvas the card shows its usual highlight.
- **The fan (A7).** A press on it is a press on the card in the row, at every view. Where the row covers it,
  the row takes the press.
- **The room (A9–A13).** The cloth table's wood is darker than the fallback's, since the lamp made its rim a
  bright line. The kit's window is a whole piece of wall, so only its frame and glass are used, with blinds of
  our own. The door and the window stand half as deep as the kit has them.
- **Bare felt (B1).** The code already did what the checklist said: a left click pins the seat and ends the
  free camera. One thing was wrong and is fixed: with the right button still held, the look took the
  camera back.
- **Trigger order (B4).** XMage's setting orders only identical triggers. The client now answers the rest with
  the first ability offered, unless Full Control is on.
- **Cast as the only choice (B6).** The bridge answers XMage's picker itself. For a split or double-faced card
  with one castable face, it casts that face without showing which. While a seat reconnects the picker is
  shown as before.

After Round 1: the camera. Ricardo tried it and asked for the feel of Tabletop Simulator's camera.

- A turn goes about the point on the line through the middle of the window, and takes a new one once the
  keys or the wheel have moved the eye.
- A turn stops where the eye would leave the room. Nothing pulls the eye in, so its distance to the point
  stays the same.
- The wheel goes along that same line, and stops at the same bounds. It takes only the vertical part of a
  swipe: a sideways one scrolls a long hand or the open carousel, and is nothing to the camera.
- W, A, S and D and the wheel work without the right button. An open preview closes as they move the camera.
- `A` no longer declares all attackers. The button does.
- The free camera looks through the middle of the window. A view slides its picture to make room for the
  panels, which made a door's foot look nearer than its top. That slide is eased out in 260 ms
  (`FREE_CENTER_MS`), without moving what the middle of the window shows, and comes back with the view.
- A new game ends the look: a key or the button still down has to be pressed again.

Known:

- Shift+Ctrl+W is the browser's shortcut for closing the window, and a page cannot block it. A W
  while Full Control is held is enough.
- The keys go by their position. On an AZERTY keyboard the keys at W and A are Z and Q, so the bindings on
  Q and Z are lost there.
- A stray key or tick of the wheel takes the free camera, until Esc or Follow.
- A trackpad's swipe runs on for a while after the fingers are up, so it can take the free camera again
  right after Esc.

For Ricardo to look at, in a real browser on a real GPU, as everything was drawn by software here:

- The feel of the orbit, the speed and the settle, and large clockwise turns in 700 ms.
- Combat on a far player's turn, seen from their side. No live test has a far opponent attack.
- The fan at my own seat's view, where the row covers most of it, or all of it with eight cards. It is
  clear of the row at the whole-table view.
- The size of the pip: about 7 px at the whole-table view (1600×900).
- The room's walls, which are brighter but still dark. The knobs are `FILL`, `PLASTER` and `PANELING`
  in `room.ts`, and `WINDOW_LIGHT` in `room-models.ts`. The free camera can go into the wall lamps, as it can into the bookcases.
- Trigger order in a real game: that XMage's ask arrives as the client expects was read from its source and
  tested against made-up asks, not seen live.

## Round 2: the larger table

All card measurements here mean a permanent as drawn on the battlefield today, not a full-size
card. These decisions reverse several earlier ones (placards, combat lanes, free positions); that
is intended.

### Size and gaps

- [ ] **T1. Each mat fits 16 cards in a row, with 6 rows of permanents and 2 rows of lands.** A
      player's piles are outside this space.
- [ ] **T2. A 4-card gap between the near pair of players and the far pair.** The gap between the
      two players of an adjacent pair stays as it is.

### Life placards

- [ ] **T3. The placards become a larger 2×2 grid filling the center of the board, inside the
      4-card gap.**
- [ ] **T4. Three color-coded commander-damage chips toward the outer edge of each player's
      placard.**
- [ ] **T5. Poison, energy, rad, experience and the like sit inside the placard's area.**
- [ ] **T6. The placards still move out of the way for the stack**, with more room to do so.

### Combat

- [ ] **T7. Attackers move from their controller's positions to the center gap; arrows point to
      their targets (toward the placard).**
- [ ] **T8. Blockers meet them on their own controller's side of the gap.** A diagonal attacker or
      blocker never crosses the center.

### The stack

- [ ] **T9. Hovering an ability on the stack points to its source**, which tells apart two
      abilities with the same text.
- [ ] **T10. The stack piles horizontally when it holds many things.** *To check first: what it
      does today past three items.*
- [ ] **T11. The stack's orientation is fixed, and each item faces its controller (its source).**
      Players on opposite sides see both orientations when both have something on the stack.

### Moving cards

- [ ] **T12. A dragged permanent rises above the table, with a ghost on the felt where it will
      land.** Let go, it falls straight down onto the ghost.
- [ ] **T13. Positions follow a tight grid, not free placement.** Grid tiles are about 1/5 by 1/4
      of a card, and sized so that two adjacent cards have a distinct gap. A card occupies a cell
      of 5 × 4 tiles that is slightly larger than the card, and snaps in tile steps. Two cards may
      overlap: a drop lands on the grid point under the pointer.
- [ ] **T14. Other players see the same floating card, but not the ghost.**

Earlier notes that Round 2 answers: crowded placards (T3–T5), attackers hidden under placards
(T7–T8), identical abilities in the spread row (T9), wide boards (T1), the feel of the drop (T12),
how other seats see a drag (T14).

### Decided for Round 2

Ricardo's answers on 2026-12-30, and the calls the plan makes from them (the plan is
`2026-12-30-expanded-client-followups-round2-plan.md`):

- **Lands are the size of other permanents.** One card size and one grid for the whole mat.
- **Overlap is allowed** on the grid (T13).
- **An attacker's arrow stays for as long as it attacks** (T7), also after a reload.
- *Call:* a cell is 140 × 128 table units for a 124 × 114 card, so a tile is 28 × 32 and a mat's
  board is 80 × 32 tiles. The center gap is 4 cells deep (512).
- *Call:* the wire keeps `u` and `v`; the bridge snaps every move to the grid, and the client
  snaps the same way before it sends.
- *Call:* the room grows by as much as the table does and keeps its furniture's size. The table
  is about twice as wide, so at a seat's view a card is about half as large on the screen as
  before.
- *Call:* a dragged card follows the pointer smoothly above the felt while its ghost snaps; the
  fall ends on the ghost, at most half a tile to the side.
- *Call:* a blocker stands in its own controller's half of the gap, with a line to the attacker
  it blocks, since the two no longer touch.
- *Call:* the stack is a row along the gap, oldest on the left; it closes up once it is wider
  than four cards.

