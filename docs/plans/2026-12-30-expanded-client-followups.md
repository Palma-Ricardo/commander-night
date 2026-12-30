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

- [ ] **A1. Faster WASD**, with a small overshoot so the camera settles into its final position.
      Not much of it.
- [ ] **A2. Orbit instead of turning in place.** Looking around rotates the camera about the point
      where the ray from the camera's viewpoint meets the table's surface. Directions stay as they
      are: left is counter-clockwise, right is clockwise. Look speed and pitch limits are good.
      When the ray misses the table, the pivot is a point slightly outside the table's top
      surface. *My reading: the point where the ray meets the table's plane, pulled in to a
      rectangle a little larger than the table top.*

### Follow camera

- [ ] **A3. The half turn to a far seat always goes clockwise.**
- [ ] **A4. Hold the far player's orientation for their whole turn.** It turns around too often
      now.

### Cards

- [ ] **A5. P/T and the tap glyph are overlays on the card and follow its orientation.** Upside
      down on the far side of the table is fine: more realistic. (The upright overlays of E4b were
      a misunderstanding.)
- [ ] **A5b. Counters as Arena does them:** one blue pip on the card's right border, whatever
      counters it has. Clicking the pip opens the inspect sheet, which explains the counters.
- [ ] **A6. Hover preview with little to no delay** (350 ms now).
- [ ] **B2. A card held out of the hand loses its glow, or changes its color, when letting go
      would cast it.** Today it never loses it. *My call: the glow changes color above the cast
      line.*

### The hand

- [ ] **A7. The fan on the table is out at all times**, not only with the free camera. The row on
      the screen stays: both showing the same hand is intended.
- [ ] **A8. The row does not hide while looking around.**
- More hand tweaks are to come from Ricardo; not yet described.

### The room

- [ ] **A9. A touch brighter.**
- [ ] **A10. West wall: a door with a lamp on each side.** (North is up in the home view.)
- [ ] **A11. East wall: a window with blinds**, or a solid pane of light if the kit has none.
- [ ] **A12. South wall: a bookshelf.** The north wall's bookshelves are good.
- [ ] **A13. The table model: `tableCloth.glb`, scaled to fit our table**, in place of the
      fallback four legs. To be adjusted further by eye.

### Bugs

- [ ] **B1. A left click on bare felt does not end the free camera.** The checklist said it does.
      *Find out which is true, then make the code and the docs agree; no behavior was asked for.*
- [ ] **B4. Auto-order triggered abilities does not seem to work** (E1 seat preference). Seen in a
      real four-player game.
- [ ] **B6. Casting Stonecoil Serpent asks "choose cast or ability" with casting as the only
      option.** It never happened with the old client.

### Settled, no work

- Pings: a burst of 4 is plenty. Two quick pings are by design.
- Pen and touch on the desktop: no need to test or support.
- Seat red and danger red can't be told apart by hue: no need to.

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
      of a card, and sized so that two adjacent cards have a distinct gap. *My reading: a card
      occupies a cell of 5 × 4 tiles that is slightly larger than the card; a card snaps in tile
      steps. Open: whether two cards may then overlap, or a drop onto an occupied tile is moved
      to the nearest free place.*
- [ ] **T14. Other players see the same floating card, but not the ghost.**

Earlier notes that Round 2 answers: crowded placards (T3–T5), attackers hidden under placards
(T7–T8), identical abilities in the spread row (T9), wide boards (T1), the feel of the drop (T12),
how other seats see a drag (T14).
