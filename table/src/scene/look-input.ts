// The browser's side of the look gesture (look.ts): the events that start, move and end
// it, and what they keep from the browser. The keys, which need no button, come through chrome/shortcuts.ts and
// the wheel through the scene's own handler, which both have to choose who gets them.

import type { Point } from '../layout/types';

/** What the scene does about it. Points are in the canvas's own coordinates. */
export interface LookScene {
  /** A button went down on the canvas; whether a look may come of it. */
  lookDown(e: PointerEvent, p: Point): boolean;
  /** The pointer moved; whether it is looking around now. */
  lookMove(e: PointerEvent, p: Point): boolean;
  /** The button is up, or its release will not be heard. May come twice. */
  endLook(): void;
}

type Listener = readonly [EventTarget, string, (e: never) => void, boolean];

/** Listen on the canvas and the window. Returns the undo. */
export function listenForLook(canvas: HTMLCanvasElement, win: EventTarget, scene: LookScene): () => void {
  const pointOf = (e: PointerEvent): Point => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  // The browser's menu belongs to the press that opens it: some systems ask for it on the
  // press, others after the release, which a look can end over any panel.
  let menuIsOurs = false;
  let pressed = false;

  const onDown = (e: PointerEvent): void => {
    menuIsOurs = pressed = scene.lookDown(e, pointOf(e));
    // The look's keys would go into a text field that has the focus.
    if (pressed) (canvas.ownerDocument.activeElement as HTMLElement | null)?.blur();
  };
  const onMove = (e: PointerEvent): void => {
    // From here on over the panels and past the window's edge too.
    if (scene.lookMove(e, pointOf(e)) && !canvas.hasPointerCapture(e.pointerId)) canvas.setPointerCapture(e.pointerId);
  };
  const onEnd = (): void => { pressed = false; scene.endLook(); };
  const onMenu = (e: Event): void => {
    if (!menuIsOurs) return;
    e.preventDefault();
    if (!pressed) menuIsOurs = false;
  };
  const onLaterInput = (): void => { if (!pressed) menuIsOurs = false; };
  const onAnyDown = (): void => { menuIsOurs = pressed = false; };   // before `onDown`

  const listeners: readonly Listener[] = [
    [canvas, 'pointerdown', onDown, false],
    [canvas, 'pointermove', onMove, false],
    [canvas, 'lostpointercapture', onEnd, false],
    [win, 'pointerdown', onAnyDown, true],
    [win, 'contextmenu', onMenu, true],
    [win, 'keydown', onLaterInput, true],
    // Not in capture: Pixi's `rightclick` comes from its own pointerup listener, which is.
    [win, 'pointerup', onEnd, false],
    [win, 'pointercancel', onEnd, false],
    [win, 'blur', onEnd, false],
  ];
  for (const [target, type, fn, capture] of listeners) target.addEventListener(type, fn as EventListener, capture);
  return () => {
    for (const [target, type, fn, capture] of listeners) target.removeEventListener(type, fn as EventListener, capture);
  };
}
