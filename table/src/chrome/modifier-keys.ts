// The two keys that mean something only as a sequence: Ctrl (tap to latch Full
// Control, Shift+Ctrl to hold it) and Q (double tap to float all, hold to quick
// tap). Pure reducers over key events, and the guard that says which events may
// be game shortcuts; chrome/shortcuts.ts does the listening.

/** `ctrl` is the event's own word on whether Ctrl is down. `pointer`: a click or
 *  the wheel, which use Ctrl for something other than a tap. */
export type CtrlEvent =
  | { type: 'down' | 'up'; key: string; shift: boolean; ctrl: boolean }
  | { type: 'pointer'; ctrl: boolean };
export type CtrlOutput = 'toggleLatch' | 'holdStart' | 'holdEnd' | undefined;

export function createCtrlTracker(): (e: CtrlEvent) => CtrlOutput {
  let ctrl = false;    // Ctrl is down
  let tap = false;     // ...and nothing else has been pressed since it went down
  let holding = false; // Shift and Ctrl are down together

  const hold = (): CtrlOutput => {
    tap = false;
    if (holding) return undefined;
    holding = true;
    return 'holdStart';
  };
  const release = (): CtrlOutput => {
    if (!holding) return undefined;
    holding = false;
    return 'holdEnd';
  };

  return e => {
    if (ctrl && !e.ctrl && (e.type === 'pointer' || e.key !== 'Control')) {
      // Ctrl went up and we never heard it (another window took the key-up).
      ctrl = false;
      tap = false;
      return release();
    }
    if (e.type === 'pointer') { tap = false; return undefined; }
    const { type, key, shift } = e;
    if (type === 'down') {
      if (key === 'Control') {
        if (ctrl) return undefined;   // auto-repeat must not revive a spoiled tap
        ctrl = true;
        tap = true;
        return shift ? hold() : undefined;
      }
      if (!ctrl) return undefined;
      if (key === 'Shift') return hold();
      tap = false;
      return undefined;
    }
    if (key === 'Shift') return release();
    if (key !== 'Control' || !ctrl) return undefined;
    ctrl = false;
    if (holding) return release();
    return tap ? 'toggleLatch' : undefined;
  };
}

/** The modifiers to resolve a keydown with, or undefined when it is not a game
 *  shortcut. Holding Full Control means Shift and Ctrl are down, and the game
 *  keys must still work, as their unshifted selves. */
export function shortcutMods(
  e: { repeat: boolean; ctrlKey: boolean; shiftKey: boolean; metaKey: boolean; altKey: boolean },
  textInput: boolean,
  fullControlHeld: boolean,
): { shift: boolean } | undefined {
  // Repeats: a held key must not answer prompts that arrive mid-hold — each
  // repeat would capture the NEW promptId, defeating the §7 fencing.
  if (e.repeat || e.metaKey || e.altKey || textInput) return undefined;
  if (fullControlHeld) return { shift: false };
  return e.ctrlKey ? undefined : { shift: e.shiftKey };
}

export type QOutput = 'floatAll' | 'quickTapStart' | 'quickTapEnd' | undefined;

/** How long Q must stay down to count as held rather than tapped. */
export const Q_HOLD_MS = 250;
const Q_DOUBLE_TAP_MS = 300;

/** The tracker has no timer of its own: a hold is noticed on the first repeated
 *  `down` at or after Q_HOLD_MS, so the caller sends one when the window ends. */
export function createQTracker(
  now: () => number): (e: { type: 'down' | 'up'; repeat: boolean }) => QOutput {
  let downAt: number | undefined;     // start of the press whose window is open
  let tappedAt: number | undefined;   // release of the last short tap
  let quickTapping = false;

  return ({ type, repeat }) => {
    const t = now();
    if (type === 'up') {
      if (quickTapping) { quickTapping = false; return 'quickTapEnd'; }
      if (downAt !== undefined && t - downAt < Q_HOLD_MS) tappedAt = t;
      downAt = undefined;
      return undefined;
    }
    if (repeat) {
      if (quickTapping || downAt === undefined || t - downAt < Q_HOLD_MS) return undefined;
      quickTapping = true;
      return 'quickTapStart';
    }
    if (tappedAt !== undefined && t - tappedAt <= Q_DOUBLE_TAP_MS) {
      tappedAt = undefined;
      return 'floatAll';
    }
    tappedAt = undefined;
    downAt = t;
    return undefined;
  };
}
