// The document key listeners, driven without a DOM: which events reach the
// actions, and which a focused text field keeps to itself.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const actions = vi.hoisted(() => ({
  answerPrompt: vi.fn(async () => {}),
  sendGameAction: vi.fn(async () => {}),
  passUntilResponse: vi.fn(),
  setSetting: vi.fn(),
  setFullControl: vi.fn(),
  floatAllMana: vi.fn(),
  quickTap: vi.fn(),
  ping: vi.fn(async () => {}),
}));

vi.mock('../src/app', async () => {
  const { createStores } = await import('@night/core/stores');
  const { memoryKV } = await import('@night/core/stores/storage');
  return { appStores: createStores(memoryKV()), appActions: actions };
});

import type { PingTarget } from '@night/core';
import { appStores } from '../src/app';
import { chatStore } from '../src/chrome/chat-store';
import { attachShortcuts, createKeyHandlers } from '../src/chrome/shortcuts';
import { demoKeyframe } from '../src/fixtures/keyframe';
import { setActiveScene, type TableScene } from '../src/scene/TableScene';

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
  chatStore.setState(chatStore.getInitialState());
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

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); setActiveScene(null); });

describe('key handlers', () => {
  it('leave every key alone while a text field has focus', () => {
    vi.useFakeTimers();
    const keys = createKeyHandlers();
    for (const key of [' ', 'Enter', 'z', 'l', 'q', 'Control']) press(keys, key, INPUT);
    keys.keydown(ev('q', INPUT));
    vi.advanceTimersByTime(1000);
    expect(calls()).toEqual([]);
  });

  it('send Space, Enter, L and a bare Ctrl to their actions, and Z at priority to none', () => {
    const keys = createKeyHandlers();
    press(keys, ' ', BODY);
    expect(actions.answerPrompt).toHaveBeenCalledWith(7, { type: 'confirm', value: false });
    press(keys, 'Enter', BODY);
    expect(actions.passUntilResponse).toHaveBeenCalledTimes(1);
    press(keys, 'z', BODY);
    expect(actions.sendGameAction).not.toHaveBeenCalled();
    press(keys, 'l', BODY);
    expect(actions.setSetting).toHaveBeenCalledWith('phaseStrip', !appStores.settings.getState().phaseStrip);
    press(keys, 'Control', BODY);
    expect(actions.setFullControl).toHaveBeenCalledWith({ fullControlLatched: true });
  });

  it('answer a payment with one cancel on Z, and send no game action', () => {
    appStores.prompt.setState({
      pending: {
        t: 'game.prompt', seq: 1, gameId: demoKeyframe.state.gameId, promptId: 7, message: 'm',
        kind: 'payMana', remaining: '{1}', canCancel: true,
      },
    });
    press(createKeyHandlers(), 'z', BODY);
    expect(actions.answerPrompt.mock.calls).toEqual([[7, { type: 'cancel' }]]);
    expect(actions.sendGameAction).not.toHaveBeenCalled();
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

  const ctrlShift = { ctrlKey: true, shiftKey: true };

  it('play Space, Enter and L, keeping them from the browser, while Full Control is held', () => {
    appStores.controls.setState({ fullControlHeld: true });
    const keys = createKeyHandlers();
    const [space, enter, l] = [' ', 'Enter', 'L'].map(key => ev(key, BODY, ctrlShift));
    for (const e of [space!, enter!, l!]) keys.keydown(e);
    expect(actions.answerPrompt).toHaveBeenCalledWith(7, { type: 'confirm', value: false });
    expect(actions.passUntilResponse).toHaveBeenCalledTimes(1);   // not the Shift+Enter skip
    expect(actions.sendGameAction).not.toHaveBeenCalled();
    expect(actions.setSetting).toHaveBeenCalledTimes(1);
    for (const e of [space!, enter!, l!]) expect(e.preventDefault).toHaveBeenCalled();
  });

  it('drop Ctrl+Space when Full Control is not held', () => {
    createKeyHandlers().keydown(ev(' ', BODY, { ctrlKey: true }));
    expect(calls()).toEqual([]);
  });

  const stubScene = (picked: string[] = []) => {
    const scene = {
      focusSeat: vi.fn(), showTable: vi.fn(), scrollHandBy: vi.fn(),
      beginQuickTapSelect: vi.fn(), endQuickTapSelect: vi.fn(() => picked),
      pingTargetAtPointer: vi.fn((): PingTarget | undefined => ({ card: 'c1' })),
      lookKey: vi.fn((_code: string, _down: boolean) => false), releaseLookKeys: vi.fn(),
      leaveFreeCamera: vi.fn(() => false), releaseCamera: vi.fn(), cancelCardMove: vi.fn(() => false),
    };
    setActiveScene(scene as unknown as TableScene);
    return scene;
  };

  it('play the camera keys by position, so Shift+Ctrl does not change them', () => {
    const scene = stubScene();
    const keys = createKeyHandlers();
    keys.keydown(ev('2', BODY, { code: 'Digit2' }));
    keys.keydown(ev('`', BODY, { code: 'Backquote' }));
    appStores.controls.setState({ fullControlHeld: true });
    keys.keydown(ev('$', BODY, { ...ctrlShift, code: 'Digit4' }));
    keys.keydown(ev('~', BODY, { ...ctrlShift, code: 'Backquote' }));
    keys.keydown(ev(')', BODY, { ...ctrlShift, code: 'Digit0' }));
    expect(scene.focusSeat.mock.calls).toEqual([[1], [3]]);
    expect(scene.showTable).toHaveBeenCalledTimes(3);
  });

  it('play the camera keys from the numpad, but not its arrows', () => {
    const scene = stubScene();
    const keys = createKeyHandlers();
    keys.keydown(ev('3', BODY, { code: 'Numpad3' }));
    keys.keydown(ev('0', BODY, { code: 'Numpad0' }));
    keys.keydown(ev('ArrowLeft', BODY, { code: 'Numpad4' }));   // NumLock off: seeks the hand
    expect(scene.focusSeat.mock.calls).toEqual([[2]]);
    expect(scene.showTable).toHaveBeenCalledTimes(1);
    expect(scene.scrollHandBy.mock.calls).toEqual([[-1]]);
  });

  it.each([['on its own', 'q', {}, false], ['while Full Control is held', 'Q', ctrlShift, true]] as const)(
    'float all mana on a double tap of Q and quick tap on a hold, %s', (_, key, mods, held) => {
      vi.useFakeTimers();
      appStores.controls.setState({ fullControlHeld: held });
      const scene = stubScene(['land1', 'land2']);
      const keys = createKeyHandlers();
      for (let i = 0; i < 2; i++) { keys.keydown(ev(key, BODY, mods)); keys.keyup(ev(key, BODY, mods)); }
      expect(actions.floatAllMana).toHaveBeenCalledTimes(1);
      expect(scene.beginQuickTapSelect).not.toHaveBeenCalled();

      keys.keydown(ev(key, BODY, mods));
      vi.advanceTimersByTime(300);
      expect(scene.beginQuickTapSelect).toHaveBeenCalledTimes(1);
      expect(actions.quickTap).not.toHaveBeenCalled();
      keys.keyup(ev(key, BODY, mods));
      expect(actions.quickTap.mock.calls).toEqual([[['land1', 'land2']]]);
    });

  it('give the look its keys ahead of every shortcut, but not a text field’s', () => {
    // An ask that A once answered: declare every attacker.
    appStores.prompt.setState({
      pending: {
        t: 'game.prompt', seq: 1, gameId: demoKeyframe.state.gameId, promptId: 7, message: 'm',
        kind: 'priority', playable: {}, canPass: true,
        combat: { role: 'attackers', candidates: ['x'], declared: [], special: 'All attack' },
      } as never,
    });
    const scene = stubScene();
    const keys = createKeyHandlers();
    const a = (target = BODY) => ev('a', target, { code: 'KeyA' });
    scene.lookKey.mockReturnValue(true);
    const taken = a();
    keys.keydown(taken);
    keys.keyup(a());
    keys.keyup(a(INPUT));
    expect(taken.preventDefault).toHaveBeenCalled();
    expect(calls()).toEqual([]);
    expect(scene.lookKey.mock.calls).toEqual([['KeyA', true], ['KeyA', false], ['KeyA', false]]);
    keys.keydown(a(INPUT));
    expect(scene.lookKey).toHaveBeenCalledTimes(3);

    scene.lookKey.mockReturnValue(false);
    keys.keydown(a());
    expect(calls(), 'A no longer attacks with everything').toEqual([]);
  });

  it.each([
    ['a focused text field', INPUT, {}, false],
    ['Ctrl', BODY, { ctrlKey: true }, false],
    ['Alt', BODY, { altKey: true }, false],
    ['Meta', BODY, { metaKey: true }, false],
    ['Shift', BODY, { shiftKey: true }, true],
    ['a repeat', BODY, { repeat: true }, true],
  ] as const)('with %s: whether W reaches the camera', (_, target, more, taken) => {
    const scene = stubScene();
    scene.lookKey.mockReturnValue(true);
    const w = ev('w', target, { code: 'KeyW', ...more });
    createKeyHandlers().keydown(w);
    expect(scene.lookKey).toHaveBeenCalledTimes(taken ? 1 : 0);
    expect(w.preventDefault).toHaveBeenCalledTimes(taken ? 1 : 0);
  });

  it('move the camera while Full Control is held, and not where there is no game', () => {
    const scene = stubScene();
    const keys = createKeyHandlers();
    appStores.controls.setState({ fullControlHeld: true });
    keys.keydown(ev('W', BODY, { ...ctrlShift, code: 'KeyW' }));
    expect(scene.lookKey).toHaveBeenCalledTimes(1);
    appStores.controls.setState({ fullControlHeld: false });
    appStores.game.setState({ state: undefined });
    keys.keydown(ev('w', BODY, { code: 'KeyW' }));
    expect(scene.lookKey).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Ctrl goes down', (keys: ReturnType<typeof createKeyHandlers>) => keys.keydown(ev('Control', BODY, { ctrlKey: true }))],
    ['Alt goes down', (keys: ReturnType<typeof createKeyHandlers>) => keys.keydown(ev('Alt', BODY, { altKey: true }))],
    ['a text field takes the focus', (keys: ReturnType<typeof createKeyHandlers>) => keys.focusin({ target: INPUT })],
    ['the window loses the focus', (keys: ReturnType<typeof createKeyHandlers>) => keys.blur()],
  ])('let go of the camera’s keys when %s', (_, act) => {
    const scene = stubScene();
    const keys = createKeyHandlers();
    keys.keydown(ev('w', BODY, { code: 'KeyW' }));
    keys.focusin({ target: BODY });
    expect(scene.releaseLookKeys).not.toHaveBeenCalled();
    act(keys);
    expect(scene.releaseLookKeys).toHaveBeenCalled();
  });

  it('undo a card move on Escape before anything else, once', () => {
    const cancelCardMove = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const { releaseCamera } = Object.assign(stubScene(), { cancelCardMove });
    appStores.prompt.setState({ pending: undefined });
    const keys = createKeyHandlers();
    keys.keydown(ev('Escape', BODY));
    expect(releaseCamera).not.toHaveBeenCalled();
    keys.keydown(ev('Escape', BODY));
    expect(releaseCamera).toHaveBeenCalledTimes(1);
  });

  it('leave the free camera on Escape and do nothing else, then cancel a payment at the next', () => {
    const pending = {
      t: 'game.prompt', seq: 1, gameId: demoKeyframe.state.gameId, promptId: 7, message: 'm',
      kind: 'payMana', remaining: '{1}', canCancel: true,
    } as const;
    appStores.prompt.setState({ pending });
    const scene = stubScene();
    scene.leaveFreeCamera.mockReturnValueOnce(true);
    const keys = createKeyHandlers();
    const [first, repeat] = [ev('Escape', BODY), ev('Escape', BODY, { repeat: true })];
    keys.keydown(first);
    keys.keydown(repeat);   // still down: it does not go on to cancel
    expect(first.preventDefault).toHaveBeenCalled();
    expect(calls()).toEqual([]);
    expect(scene.cancelCardMove).not.toHaveBeenCalled();
    expect(appStores.prompt.getState().pending).toBe(pending);
    keys.keydown(ev('Escape', BODY));
    expect(actions.answerPrompt.mock.calls).toEqual([[7, { type: 'cancel' }]]);
  });

  it('leave the free camera on Escape before an armed Pass Until Response', () => {
    appStores.controls.setState({ passUntil: { stackIds: [] } });
    stubScene().leaveFreeCamera.mockReturnValueOnce(true);
    const keys = createKeyHandlers();
    keys.keydown(ev('Escape', BODY));
    expect(calls()).toEqual([]);
    keys.keydown(ev('Escape', BODY));
    expect(actions.passUntilResponse).toHaveBeenCalledTimes(1);
  });

  it('ping what is under the pointer on Tab, once per press, keeping it from the browser', () => {
    stubScene();
    const keys = createKeyHandlers();
    const [tab, repeat] = [ev('Tab', BODY), ev('Tab', BODY, { repeat: true })];
    keys.keydown(tab);
    keys.keydown(repeat);
    expect(actions.ping.mock.calls).toEqual([[{ card: 'c1' }]]);
    for (const e of [tab, repeat]) expect(e.preventDefault).toHaveBeenCalled();
  });

  it('keep Tab from the browser but send nothing with no target under the pointer', () => {
    stubScene().pingTargetAtPointer.mockReturnValue(undefined);
    const tab = ev('Tab', BODY);
    createKeyHandlers().keydown(tab);
    expect(actions.ping).not.toHaveBeenCalled();
    expect(tab.preventDefault).toHaveBeenCalled();
  });

  it('leave Tab to a focused text field', () => {
    stubScene();
    const tab = ev('Tab', INPUT);
    createKeyHandlers().keydown(tab);
    expect(actions.ping).not.toHaveBeenCalled();
    expect(tab.preventDefault).not.toHaveBeenCalled();
  });

  it('ping on Tab after the game is over', () => {
    stubScene();
    appStores.game.setState({
      over: {
        t: 'game.over', seq: 2, gameId: demoKeyframe.state.gameId, winnerPlayerIds: [], reason: 'r', finalState: true,
      },
    });
    createKeyHandlers().keydown(ev('Tab', BODY));
    expect(actions.ping).toHaveBeenCalledTimes(1);
  });

  it('toggle chat on T, once per press, keeping the letter out of the input it focuses', () => {
    const keys = createKeyHandlers();
    const [t, repeat] = [ev('t', BODY), ev('t', BODY, { repeat: true })];
    keys.keydown(t);
    keys.keydown(repeat);
    expect(chatStore.getState().open).toBe(true);
    for (const e of [t, repeat]) expect(e.preventDefault).toHaveBeenCalled();
    keys.keydown(ev('t', BODY));
    expect(chatStore.getState().open).toBe(false);
  });

  it('leave T to a focused text field', () => {
    const t = ev('t', INPUT);
    createKeyHandlers().keydown(t);
    expect(chatStore.getState().open).toBe(false);
    expect(t.preventDefault).not.toHaveBeenCalled();
  });

  it('toggle chat on T after the game is over', () => {
    appStores.game.setState({
      over: {
        t: 'game.over', seq: 2, gameId: demoKeyframe.state.gameId, winnerPlayerIds: [], reason: 'r', finalState: true,
      },
    });
    createKeyHandlers().keydown(ev('t', BODY));
    expect(chatStore.getState().open).toBe(true);
  });

  it.each([
    // key, modifiers, Full Control held, ours
    ['Tab', { altKey: true }, false, false],
    ['Tab', { metaKey: true }, false, false],
    ['Tab', { ctrlKey: true }, false, false],
    ['Tab', ctrlShift, true, true],
    ['t', { altKey: true }, false, false],
    ['t', { metaKey: true }, false, false],
    ['t', { ctrlKey: true }, false, false],
    ['T', { shiftKey: true }, false, false],
    ['T', {}, false, true],   // Caps Lock
    ['T', ctrlShift, true, true],
  ] as const)('%s with %o, Full Control held %s: ours is %s', (key, mods, held, ours) => {
    stubScene();
    appStores.controls.setState({ fullControlHeld: held });
    const e = ev(key, BODY, mods);
    createKeyHandlers().keydown(e);
    expect(actions.ping).toHaveBeenCalledTimes(ours && key === 'Tab' ? 1 : 0);
    expect(chatStore.getState().open).toBe(ours && key !== 'Tab');
    expect(e.preventDefault).toHaveBeenCalledTimes(ours ? 1 : 0);
  });

  it('close the chat when the overlay goes, so the next game starts with its keys live', () => {
    const target = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
    vi.stubGlobal('document', target);
    vi.stubGlobal('window', target);
    const detach = attachShortcuts();
    chatStore.setState({ open: true });
    detach();
    expect(chatStore.getState().open).toBe(false);
  });

  it('leave Ctrl+Q alone when Full Control is not held', () => {
    vi.useFakeTimers();
    const scene = stubScene();
    createKeyHandlers().keydown(ev('q', BODY, { ctrlKey: true }));
    vi.advanceTimersByTime(300);
    expect(scene.beginQuickTapSelect).not.toHaveBeenCalled();
  });

  it('drop a Quick Tap selection untapped on blur', () => {
    vi.useFakeTimers();
    const scene = stubScene(['land1']);
    const keys = createKeyHandlers();
    keys.keydown(ev('q', BODY));
    vi.advanceTimersByTime(300);
    keys.blur();
    expect(scene.endQuickTapSelect).toHaveBeenCalledTimes(1);
    expect(actions.quickTap).not.toHaveBeenCalled();
  });

  it('ignore a text field while Full Control is held', () => {
    appStores.controls.setState({ fullControlHeld: true });
    createKeyHandlers().keydown(ev(' ', INPUT, ctrlShift));
    expect(actions.answerPrompt).not.toHaveBeenCalled();
  });

  it('do not latch after Ctrl+click or Ctrl+wheel', () => {
    const keys = createKeyHandlers();
    keys.keydown(ev('Control', BODY, { ctrlKey: true }));
    keys.pointer({ ctrlKey: true });
    keys.keyup(ev('Control', BODY));
    expect(actions.setFullControl).not.toHaveBeenCalled();
  });

  it.each(['Escape', 'Enter'])('%s disarms Pass Until Response, with or without an ask pending', key => {
    appStores.controls.setState({ passUntil: { stackIds: [] } });
    const keys = createKeyHandlers();
    keys.keydown(ev(key, BODY));
    appStores.prompt.setState({ pending: undefined });
    keys.keydown(ev(key, BODY));
    expect(actions.passUntilResponse).toHaveBeenCalledTimes(2);
    expect(actions.answerPrompt).not.toHaveBeenCalled();
  });

  it.each([
    ['a key', (keys: ReturnType<typeof createKeyHandlers>) => keys.keyup(ev('x', BODY))],
    ['a click', (keys: ReturnType<typeof createKeyHandlers>) => keys.pointer({ ctrlKey: false })],
  ])('drop a held Full Control whose release was lost, at %s with Ctrl up', (_, event) => {
    const keys = createKeyHandlers();
    keys.keydown(ev('Control', BODY, { ctrlKey: true }));
    keys.keydown(ev('Shift', BODY, ctrlShift));
    keys.pointer({ ctrlKey: true });
    expect(actions.setFullControl).toHaveBeenCalledTimes(1);
    event(keys);
    expect(actions.setFullControl).toHaveBeenLastCalledWith({ fullControlHeld: false });
    keys.keydown(ev('Control', BODY, { ctrlKey: true }));   // and the next hold works
    keys.keydown(ev('Shift', BODY, ctrlShift));
    expect(actions.setFullControl).toHaveBeenLastCalledWith({ fullControlHeld: true });
  });
});
