// The document key listeners, driven without a DOM: which events reach the
// actions, and which a focused text field keeps to itself.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const actions = vi.hoisted(() => ({
  answerPrompt: vi.fn(async () => {}),
  sendGameAction: vi.fn(async () => {}),
  undo: vi.fn(async () => {}),
  passUntilResponse: vi.fn(),
  setSetting: vi.fn(),
  setFullControl: vi.fn(),
}));

vi.mock('../src/app', async () => {
  const { createStores } = await import('@night/core/stores');
  const { memoryKV } = await import('@night/core/stores/storage');
  return { appStores: createStores(memoryKV()), appActions: actions };
});

import { appStores } from '../src/app';
import { createKeyHandlers } from '../src/chrome/shortcuts';
import { demoKeyframe } from '../src/fixtures/keyframe';

const INPUT = { tagName: 'INPUT' } as unknown as EventTarget;
const BODY = { tagName: 'BODY' } as unknown as EventTarget;

const ev = (key: string, target: EventTarget, more: Partial<KeyboardEvent> = {}) => ({
  key, target, repeat: false, ctrlKey: false, shiftKey: false, metaKey: false, altKey: false,
  preventDefault: vi.fn(), ...more,
}) as unknown as KeyboardEvent;

const calls = () => Object.values(actions).flatMap(f => f.mock.calls);

function press(keys: ReturnType<typeof createKeyHandlers>, key: string, target: EventTarget) {
  const ctrl = key === 'Control';
  keys.keydown(ev(key, target, { ctrlKey: ctrl }));
  keys.keyup(ev(key, target));
}

beforeEach(() => {
  vi.clearAllMocks();
  appStores.game.setState({ state: demoKeyframe.state, over: undefined });
  appStores.prompt.setState({
    pending: {
      t: 'game.prompt', seq: 1, gameId: demoKeyframe.state.gameId, promptId: 7, message: 'm',
      kind: 'priority', playable: {}, canPass: true,
    },
    inflight: false,
  });
  appStores.controls.setState({ fullControlLatched: false, fullControlHeld: false, passUntil: undefined });
});

afterEach(() => { vi.useRealTimers(); });

describe('key handlers', () => {
  it('leave every key alone while a text field has focus', () => {
    vi.useFakeTimers();
    const keys = createKeyHandlers();
    for (const key of [' ', 'Enter', 'z', 'l', 'q', 'Control']) press(keys, key, INPUT);
    keys.keydown(ev('q', INPUT));
    vi.advanceTimersByTime(1000);
    expect(calls()).toEqual([]);
  });

  it('send Space, Enter, Z, L and a bare Ctrl to their actions', () => {
    const keys = createKeyHandlers();
    press(keys, ' ', BODY);
    expect(actions.answerPrompt).toHaveBeenCalledWith(7, { type: 'confirm', value: false });
    press(keys, 'Enter', BODY);
    expect(actions.passUntilResponse).toHaveBeenCalledTimes(1);
    press(keys, 'z', BODY);
    expect(actions.undo.mock.calls.length + actions.sendGameAction.mock.calls.length).toBe(1);
    press(keys, 'l', BODY);
    expect(actions.setSetting).toHaveBeenCalledWith('phaseStrip', !appStores.settings.getState().phaseStrip);
    press(keys, 'Control', BODY);
    expect(actions.setFullControl).toHaveBeenCalledWith({ fullControlLatched: true });
  });

  it('hold Full Control on Shift+Ctrl and drop it on blur', () => {
    const keys = createKeyHandlers();
    keys.keydown(ev('Control', BODY, { ctrlKey: true }));
    keys.keydown(ev('Shift', BODY, { ctrlKey: true, shiftKey: true }));
    expect(actions.setFullControl).toHaveBeenLastCalledWith({ fullControlHeld: true });
    keys.blur();
    expect(actions.setFullControl).toHaveBeenLastCalledWith({ fullControlHeld: false });
    keys.keyup(ev('Control', BODY));
    expect(actions.setFullControl).toHaveBeenCalledTimes(2);
  });

  it('drop a held Full Control when the release lands in a text field', () => {
    const keys = createKeyHandlers();
    keys.keydown(ev('Control', BODY, { ctrlKey: true }));
    keys.keydown(ev('Shift', BODY, { ctrlKey: true, shiftKey: true }));
    keys.keyup(ev('Shift', INPUT, { ctrlKey: true }));
    expect(actions.setFullControl).toHaveBeenLastCalledWith({ fullControlHeld: false });
  });

  it('Escape disarms Pass Until Response before anything else', () => {
    appStores.controls.setState({ passUntil: { stackIds: [] } });
    createKeyHandlers().keydown(ev('Escape', BODY));
    expect(actions.passUntilResponse).toHaveBeenCalledTimes(1);
    expect(actions.answerPrompt).not.toHaveBeenCalled();
  });
});
