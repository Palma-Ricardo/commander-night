// The DOM side of the look gesture (scene/look-input.ts): which events start and end it,
// and what is kept from the browser, with stand-ins for the canvas and the window.

import { describe, expect, it, vi } from 'vitest';
import { listenForLook } from '../src/scene/look-input';

/** An event target that delivers in the order of a real one: capture first. */
class Target {
  listeners: { type: string; fn: (e: object) => void; capture: boolean }[] = [];
  addEventListener = (type: string, fn: never, capture = false): void => { this.listeners.push({ type, fn, capture }); };
  removeEventListener = (type: string, fn: never, capture = false): void => {
    this.listeners = this.listeners.filter(l => !(l.type === type && l.fn === fn && l.capture === capture));
  };
  fire(type: string, e: object, capture: boolean): void {
    for (const l of [...this.listeners]) if (l.type === type && l.capture === capture) l.fn(e);
  }
}

function setup() {
  const field = { blur: vi.fn() };
  const captured = new Set<number>();
  const canvas = Object.assign(new Target(), {
    getBoundingClientRect: () => ({ left: 100, top: 50 }),
    ownerDocument: { activeElement: field },
    hasPointerCapture: (id: number) => captured.has(id),
    setPointerCapture: vi.fn((id: number) => { captured.add(id); }),
  });
  const win = new Target();
  const scene = {
    lookDown: vi.fn((e: { button: number }) => e.button === 2), lookMove: vi.fn(() => false), endLook: vi.fn(),
  };
  const stop = listenForLook(canvas as unknown as HTMLCanvasElement, win as unknown as Window, scene);
  /** An event on the canvas, or on a panel over it. */
  const fire = (type: string, more: object = {}, on: 'canvas' | 'panel' = 'canvas') => {
    const e = { button: -1, buttons: 0, pointerId: 7, clientX: 130, clientY: 90, preventDefault: vi.fn(), ...more };
    win.fire(type, e, true);
    if (on === 'canvas') canvas.fire(type, e, false);
    win.fire(type, e, false);
    return e;
  };
  const press = () => fire('pointerdown', { button: 2, buttons: 2 });
  const menu = (on: 'canvas' | 'panel') => fire('contextmenu', {}, on).preventDefault.mock.calls.length > 0;
  return { canvas, win, scene, field, stop, fire, press, menu };
}

describe('the look’s events', () => {
  it('starts it on a press, in the canvas’s own coordinates, and takes the focus from a text field', () => {
    const t = setup();
    t.fire('pointerdown', { button: 0, buttons: 1 });
    expect(t.field.blur).not.toHaveBeenCalled();
    t.press();
    expect(t.scene.lookDown.mock.calls.at(-1)).toEqual([expect.objectContaining({ button: 2 }), { x: 30, y: 40 }]);
    expect(t.field.blur).toHaveBeenCalledTimes(1);
  });

  it('holds on to the pointer once it looks', () => {
    const t = setup();
    t.press();
    t.fire('pointermove', { buttons: 2 });
    expect(t.scene.lookMove).toHaveBeenCalledWith(expect.objectContaining({ buttons: 2 }), { x: 30, y: 40 });
    expect(t.canvas.setPointerCapture).not.toHaveBeenCalled();
    t.scene.lookMove.mockReturnValue(true);
    t.fire('pointermove', { buttons: 2 });
    t.fire('pointermove', { buttons: 2 });
    expect(t.canvas.setPointerCapture.mock.calls).toEqual([[7]]);
  });

  it.each(['pointerup', 'pointercancel', 'blur', 'lostpointercapture'])('ends it on %s', type => {
    const t = setup();
    t.press();
    expect(t.scene.endLook).not.toHaveBeenCalled();
    t.fire(type);
    expect(t.scene.endLook).toHaveBeenCalledTimes(1);
  });

  it('keeps the menu away on the press, and on the release wherever that is', () => {
    const t = setup();
    expect(t.menu('panel')).toBe(false);
    t.press();
    expect(t.menu('canvas')).toBe(true);
    t.fire('keydown', { code: 'KeyW' });    // flying
    t.fire('pointerup', { button: 2 }, 'panel');
    expect(t.menu('panel')).toBe(true);
    expect(t.menu('panel')).toBe(false);    // that release's one is spent
  });

  it('leaves alone a menu asked for later, by a key or by another press', () => {
    const t = setup();
    for (const next of [() => t.fire('keydown', { code: 'ContextMenu' }, 'panel'), () => t.fire('pointerdown', { button: 2 }, 'panel')]) {
      t.press();
      expect(t.menu('canvas')).toBe(true);
      t.fire('pointerup', { button: 2 });
      next();
      expect(t.menu('panel')).toBe(false);
    }
  });

  it('listens for nothing once stopped', () => {
    const t = setup();
    t.stop();
    expect([t.canvas.listeners, t.win.listeners]).toEqual([[], []]);
  });
});
