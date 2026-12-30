# Expanded client: follow-ups from the browser check

Ricardo checked PRs 25–33 in the browser on 2026-12-30 and found the expanded client about 90% of
the way there. This is the rest: what he asked to change, what did not behave as described, and
what he set aside for a later round. The branch `expanded-followups` sits on `expanded-e4d-flip`
(PR 33).

Each item is his note, lightly edited. *Italics* are open points to settle before building.

## A. Changes asked for

### Free camera

- [ ] **A1. Faster WASD**, with a small overshoot so the camera settles into its final position.
      Not much of it.
- [ ] **A2. Orbit instead of turning in place.** Looking around rotates the camera about the point
      where the ray from the camera's viewpoint meets the table's surface. Directions stay as they
      are: left is counter-clockwise, right is clockwise. Look speed and pitch limits are good.
      *Open: what the pivot is when the view ray misses the table (looking at a wall).*

### Follow camera

- [ ] **A3. The half turn to a far seat always goes clockwise.**
- [ ] **A4. Hold the far player's orientation for their whole turn.** It turns around too often
      now.

### Cards

- [ ] **A5. P/T (and counters, tap glyph) are overlays on the card and follow its orientation.**
      Upside down on the far side of the table is fine: more realistic.
      *This reverses the E4b decision (upright overlays at the viewer's corner). Open: whether
      counters and the tap glyph turn with the card too, or only P/T.*
- [ ] **A6. Hover preview with little to no delay** (350 ms now).

### The hand

- [ ] **A7. The fan on the table is out at all times**, not only with the free camera.
      *This reverses the E4c rule. Open: from your own seat the row and the fan then both show the
      same hand; whether the screen row stays.*
- [ ] **A8. The row does not hide while looking around.**

### The room

- [ ] **A9. A touch brighter.**
- [ ] **A10. West wall: a door with a lamp on each side.** (North is up in the home view.)
- [ ] **A11. East wall: a window with blinds**, or a solid pane of light if the kit has none.
- [ ] **A12. South wall: a bookshelf.** The north wall's bookshelves are good.
- [ ] **A13. The table model: `tableCloth.glb`, scaled to fit our table**, in place of the
      fallback four legs. To be adjusted further by eye.

## B. Did not behave as described: look into it

- [ ] **B1. A left click on bare felt does not end the free camera.** The checklist said it does.
- [ ] **B2. A card dragged out of the hand never loses its glow.** It was meant to lose it at the
      swap line. *Decide which is wanted before changing it.*
- [ ] **B3. The first two pings can be spammed.** The limit is a burst of 4, refilling one per
      750 ms, so a short burst is by design. *Decide the burst size he wants (1?).*
- [ ] **B4. Auto-order triggered abilities does not seem to work** (E1 seat preference). Seen in a
      real four-player game.
- [ ] **B5. Dragging a permanent has no drop** (no settle when it is let go). Feels okay; see C5.

## C. Set aside for a following round of tweaks

- [ ] **C1. Life placards when crowded.** At a three-digit life total about two chips fit; names
      drop, then small amounts fold into `+N`.
- [ ] **C2. An attacker crossing the center diagonally hides under the placards.**
- [ ] **C3. Two abilities with the same text look identical in the spread row** (targeting an
      ability on the stack).
- [ ] **C4. Wide boards.** A full third spell row overlaps the second land row; 30 tokens after
      Tidy touch the command zone.
- [ ] **C5. Drag to move: the feel of the drop.**
- [ ] **C6. How other seats see a drag.** It works; he wants to change how it works. *Not yet
      said how.*

## Closed by the check (no work)

- Pen and touch on the desktop: no need to test or support.
- Seat red and danger red can't be told apart by hue: no need to.
- Everything else on the checklist passed, in Chromium and Firefox, including a real four-player
  game.
