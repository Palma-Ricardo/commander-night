// Ctrl and Q are read over a whole press sequence, not one keydown.

import { describe, expect, it } from 'vitest';
import {
  createCtrlTracker, createQTracker, shortcutMods, type CtrlEvent,
} from '../src/chrome/modifier-keys';

// `ctrl` is the event's own ctrlKey: true throughout, but for a lost release.
const down = (key: string, shift = false, ctrl = true): CtrlEvent => ({ type: 'down', key, shift, ctrl });
const up = (key: string, shift = false, ctrl = key !== 'Control'): CtrlEvent => ({ type: 'up', key, shift, ctrl });
const pointer = (ctrl: boolean): CtrlEvent => ({ type: 'pointer', ctrl });
const run = (events: CtrlEvent[]) => events.map(createCtrlTracker());

describe('Ctrl tracker', () => {
  it('a bare tap toggles the latch', () => {
    expect(run([down('Control'), up('Control')])).toEqual([undefined, 'toggleLatch']);
  });

  it('another key while Ctrl is down cancels the tap, despite Ctrl auto-repeat', () => {
    expect(run([down('Control'), down('c'), down('Control'), up('c'), up('Control')]))
      .toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('a cancelled tap does not spoil the next one', () => {
    expect(run([down('Control'), down('c'), up('Control'), down('Control'), up('Control')]).at(-1))
      .toBe('toggleLatch');
  });

  it('Ctrl then Shift holds until Shift is released, and never latches', () => {
    expect(run([down('Control'), down('Shift', true), down('Shift', true), up('Shift'), up('Control')]))
      .toEqual([undefined, 'holdStart', undefined, 'holdEnd', undefined]);
  });

  it('Shift then Ctrl holds until Ctrl is released, and never latches', () => {
    expect(run([down('Shift', true), down('Control', true), up('Control', true), up('Shift')]))
      .toEqual([undefined, 'holdStart', 'holdEnd', undefined]);
  });

  it('a click or wheel while Ctrl is down cancels the tap, and only that tap', () => {
    expect(run([down('Control'), pointer(true), up('Control'), down('Control'), up('Control')]))
      .toEqual([undefined, undefined, undefined, undefined, 'toggleLatch']);
  });

  it('a click while holding does not end the hold', () => {
    expect(run([down('Control'), down('Shift', true), pointer(true), up('Shift')]))
      .toEqual([undefined, 'holdStart', undefined, 'holdEnd']);
  });

  it('a click before Ctrl does not spoil the tap', () => {
    expect(run([pointer(false), down('Control'), up('Control')]).at(-1)).toBe('toggleLatch');
  });

  it.each([
    ['key down', down('x', false, false)],
    ['key up', up('x', false, false)],
    ['pointer event', pointer(false)],
  ])('a %s with Ctrl up ends a hold whose release was lost, and the next hold starts', (_, e) => {
    expect(run([down('Control'), down('Shift', true), e, down('Control'), down('Shift', true)]))
      .toEqual([undefined, 'holdStart', 'holdEnd', undefined, 'holdStart']);
  });

  it('a lost Ctrl release does not spoil or become a tap', () => {
    expect(run([down('Control'), down('x', false, false), down('Control'), up('Control')]))
      .toEqual([undefined, undefined, undefined, 'toggleLatch']);
  });

  it('Shift alone does nothing', () => {
    expect(run([down('Shift', true), up('Shift')])).toEqual([undefined, undefined]);
  });
});

describe('Q tracker', () => {
  const tracker = () => {
    let t = 0;
    const q = createQTracker(() => t);
    const at = (ms: number, type: 'down' | 'up', repeat = false) => { t = ms; return q({ type, repeat }); };
    return at;
  };

  it('a double tap floats all', () => {
    const at = tracker();
    expect([at(0, 'down'), at(100, 'up'), at(350, 'down'), at(700, 'down', true), at(800, 'up')])
      .toEqual([undefined, undefined, 'floatAll', undefined, undefined]);
  });

  it('a hold starts a quick tap when the window ends, and its release ends it', () => {
    const at = tracker();
    expect([at(0, 'down'), at(260, 'down', true), at(290, 'down', true), at(300, 'up')])
      .toEqual([undefined, 'quickTapStart', undefined, 'quickTapEnd']);
  });

  it('a single tap yields nothing', () => {
    const at = tracker();
    expect([at(0, 'down'), at(100, 'up')]).toEqual([undefined, undefined]);
  });

  it('a second tap more than 300 ms after the first starts over', () => {
    const at = tracker();
    expect([at(0, 'down'), at(100, 'up'), at(401, 'down'), at(450, 'up'), at(500, 'down')])
      .toEqual([undefined, undefined, undefined, undefined, 'floatAll']);
  });

  it('key repeat inside the window is ignored', () => {
    const at = tracker();
    expect([at(0, 'down'), at(50, 'down', true), at(100, 'up'), at(120, 'down', true), at(130, 'up')])
      .toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

describe('shortcut guard', () => {
  const key = (more: Partial<Parameters<typeof shortcutMods>[0]> = {}) =>
    ({ repeat: false, ctrlKey: false, shiftKey: false, metaKey: false, altKey: false, ...more });
  const held = key({ ctrlKey: true, shiftKey: true });

  it('passes a plain key with its Shift', () => {
    expect(shortcutMods(key(), false, false)).toEqual({ shift: false });
    expect(shortcutMods(key({ shiftKey: true }), false, false)).toEqual({ shift: true });
  });

  it('drops Ctrl keys unless Full Control is held, and then ignores Shift', () => {
    expect(shortcutMods(key({ ctrlKey: true }), false, false)).toBeUndefined();
    expect(shortcutMods(held, false, false)).toBeUndefined();
    expect(shortcutMods(held, false, true)).toEqual({ shift: false });
  });

  it('still drops text fields, repeats, Meta and Alt while held', () => {
    expect(shortcutMods(held, true, true)).toBeUndefined();
    for (const more of [{ repeat: true }, { metaKey: true }, { altKey: true }]) {
      expect(shortcutMods({ ...held, ...more }, false, true)).toBeUndefined();
    }
  });
});
