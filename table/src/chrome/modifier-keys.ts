// The two keys that mean something only as a sequence: Ctrl (tap to latch Full
// Control, Shift+Ctrl to hold it) and Q (double tap to float all, hold to quick
// tap). Pure reducers over key events; chrome/shortcuts.ts does the listening.

export type CtrlEvent = { type: 'down' | 'up'; key: string; shift: boolean };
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

  return ({ type, key, shift }) => {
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
