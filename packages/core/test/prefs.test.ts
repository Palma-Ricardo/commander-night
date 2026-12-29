// Seat preferences: what the seat should be told, and when it is sent.

import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createActions, type Actions } from '../src/net/actions';
import type { SocketManager } from '../src/net/socket';
import { decode } from '../src/protocol/codec';
import { STOP_STEPS, type ClientMsg, type GameState, type StateKeyframe } from '../src/protocol/protocol';
import { effectivePrefs, wirePrefsSync, type SeatPrefs } from '../src/state/prefs';
import { createStores, type Stores } from '../src/stores';
import { freshControls, isFullControl } from '../src/stores/controls';
import { DEFAULT_SETTINGS } from '../src/stores/settings';
import { KEYS, memoryKV, type KV } from '../src/stores/storage';

const decoded = decode(fs.readFileSync(
  fileURLToPath(new URL('../../../docs/protocol/samples/game.state.json', import.meta.url)), 'utf8'),
{ strict: true });
if (!decoded.ok || decoded.msg === null) throw new Error('sample did not decode');
const state: GameState = (decoded.msg as StateKeyframe).state;

let kv: KV;
let stores: Stores;
let sent: ClientMsg[];
let actions: Actions;
let prefs: SeatPrefs[];
let autoMana: boolean[];
let reply: () => Promise<void>;

beforeEach(() => {
  kv = memoryKV();
  stores = createStores(kv);
  sent = [];
  prefs = [];
  autoMana = [];
  reply = () => Promise.resolve();
  const manager: SocketManager = {
    connect() {}, disconnect() {}, resyncNow() {}, dispose() {},
    send(cmd) { sent.push(cmd); return Promise.resolve({ t: 'ack', re: cmd.id }); },
  };
  actions = createActions(stores, manager, kv);
});

const wire = (): (() => void) =>
  wirePrefsSync(stores, async p => { prefs.push(p); await reply(); }, enabled => autoMana.push(enabled));
const enterGame = (gameId = state.gameId): void =>
  stores.game.setState({ state: { ...state, gameId } });
const gameActions = () => sent.flatMap(m => m.t === 'game.action' ? [m.action] : []);

describe('effectivePrefs', () => {
  const idle = freshControls();

  it('uses the player stops normally', () =>
    expect(effectivePrefs(DEFAULT_SETTINGS, idle)).toEqual(
      { stops: { mine: ['PRE_MAIN', 'POST_MAIN'], theirs: [] }, autoOrderTriggers: true }));

  it('opens every step in Full Control', () => {
    for (const c of [{ ...idle, fullControlHeld: true }, { ...idle, fullControlLatched: true }]) {
      const p = effectivePrefs(DEFAULT_SETTINGS, c);
      expect(p.stops.mine).toEqual([...STOP_STEPS]);
      expect(p.stops.theirs).toEqual([...STOP_STEPS]);
      expect(p.autoOrderTriggers).toBe(false);
    }
  });

  it('emits stops in turn order', () => {
    const s = { ...DEFAULT_SETTINGS, stops: { mine: ['END_TURN', 'UPKEEP'], theirs: ['DRAW', 'UPKEEP'] } as const };
    expect(effectivePrefs({ ...DEFAULT_SETTINGS, stops: { mine: [...s.stops.mine], theirs: [...s.stops.theirs] } }, idle).stops)
      .toEqual({ mine: ['UPKEEP', 'END_TURN'], theirs: ['UPKEEP', 'DRAW'] });
  });
});

describe('wirePrefsSync', () => {
  it('sends once per game and on change only', () => {
    wire();
    expect(prefs).toHaveLength(0);
    enterGame();
    expect(prefs).toHaveLength(1);
    // unrelated churn
    enterGame();
    stores.settings.setState({ phaseStrip: true });
    stores.controls.setState({ tapQueue: ['a'] });
    expect(prefs).toHaveLength(1);
    actions.toggleStop('theirs', 'END_TURN');
    expect(prefs).toHaveLength(2);
    expect(prefs[1]!.stops.theirs).toEqual(['END_TURN']);
    actions.setFullControl({ fullControlLatched: true });
    expect(prefs).toHaveLength(3);
    actions.setFullControl({ fullControlHeld: true });   // already on
    expect(prefs).toHaveLength(3);
    actions.setFullControl({ fullControlHeld: false, fullControlLatched: false });
    expect(prefs).toHaveLength(4);
    expect(prefs[3]).toEqual(prefs[1]);
  });

  it('sends for a game already live when wired, and again for the next game', () => {
    enterGame('g1');
    wire();
    expect(prefs).toHaveLength(1);
    enterGame('g2');
    expect(prefs).toHaveLength(2);
    actions.leaveGame();
    expect(prefs).toHaveLength(2);
    enterGame('g2');
    expect(prefs).toHaveLength(3);
    expect(autoMana).toEqual([true, true, true]);
  });

  it('applies the persisted Auto Tap choice when the game starts', () => {
    actions.setSetting('autoTap', false);
    wire();
    enterGame();
    expect(autoMana).toEqual([false]);
    // the solver's switch is off before any ack can come back
    expect(stores.game.getState().autoMana).toBe(false);
  });

  it('sends refused preferences again at the next change or game event, then settles', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const settle = () => new Promise(resolve => setTimeout(resolve));
    wire();
    reply = () => Promise.reject(new Error('reconnecting'));
    enterGame();
    await settle();
    expect(prefs).toHaveLength(1);                          // not in a loop of its own
    reply = () => Promise.resolve();
    enterGame();                                            // same game, a new state
    await settle();
    expect(prefs).toEqual([prefs[0], prefs[0]]);
    enterGame();
    expect(prefs).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('a late refusal of older preferences does not resend newer ones', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let refuse = (): void => {};
    reply = () => new Promise((_, reject) => { refuse = () => reject(new Error('timeout')); });
    wire();
    enterGame();
    reply = () => Promise.resolve();
    actions.toggleStop('theirs', 'END_TURN');
    refuse();
    await new Promise(resolve => setTimeout(resolve));
    enterGame();
    expect(prefs).toHaveLength(2);
    warn.mockRestore();
  });

  it('stops sending after unsubscribe', () => {
    wire()();
    enterGame();
    actions.toggleStop('mine', 'UPKEEP');
    expect(prefs).toHaveLength(0);
  });
});

describe('settings actions', () => {
  it('setSetting persists the whole state', () => {
    actions.setSetting('autoPass', false);
    expect(stores.settings.getState().autoPass).toBe(false);
    expect(JSON.parse(kv.get(KEYS.settings)!)).toEqual({ v: 5, ...DEFAULT_SETTINGS, autoPass: false });
  });

  it('toggleStop adds in turn order, removes, and persists', () => {
    actions.toggleStop('mine', 'UPKEEP');
    expect(stores.settings.getState().stops.mine).toEqual(['UPKEEP', 'PRE_MAIN', 'POST_MAIN']);
    actions.toggleStop('mine', 'PRE_MAIN');
    expect(stores.settings.getState().stops).toEqual({ mine: ['UPKEEP', 'POST_MAIN'], theirs: [] });
    expect(JSON.parse(kv.get(KEYS.settings)!).stops).toEqual(stores.settings.getState().stops);
    expect(DEFAULT_SETTINGS.stops.mine).toEqual(['PRE_MAIN', 'POST_MAIN']);
  });

  it('setSetting autoTap reaches XMage only while a game is live', async () => {
    actions.setSetting('autoTap', false);
    expect(sent).toHaveLength(0);
    enterGame();
    actions.setSetting('autoTap', false);
    await Promise.resolve();
    expect(gameActions()).toEqual([{ kind: 'autoMana', enabled: false }]);
    await new Promise(resolve => setTimeout(resolve));
    expect(stores.game.getState().autoMana).toBe(false);
  });
});

describe('Full Control', () => {
  const arm = (): void => stores.controls.setState({ passUntil: { stackIds: [] }, tapQueue: ['a'] });

  it('turning it on drops Pass Until Response, the tap queue and a live skip', () => {
    stores.game.setState({ state: { ...state, me: { ...state.me, skip: 'endOfTurn' } } });
    arm();
    actions.setFullControl({ fullControlHeld: true });
    const c = stores.controls.getState();
    expect(isFullControl(c)).toBe(true);
    expect(c.passUntil).toBeUndefined();
    expect(c.tapQueue).toEqual([]);
    expect(gameActions()).toEqual([{ kind: 'skip', mode: 'cancel' }]);
    actions.setFullControl({ fullControlLatched: true });   // already on: nothing more to cancel
    expect(gameActions()).toHaveLength(1);
  });

  it('turning it off leaves state alone and sends nothing', () => {
    enterGame();
    stores.controls.setState({ fullControlLatched: true });
    arm();
    actions.setFullControl({ fullControlLatched: false });
    expect(stores.controls.getState().tapQueue).toEqual(['a']);
    expect(sent).toHaveLength(0);
  });

  it('is reset when the game is left', () => {
    arm();
    actions.setFullControl({ fullControlLatched: true });
    arm();
    actions.leaveGame();
    expect(stores.controls.getState()).toEqual(freshControls());
    expect(stores.controls.getState().passUntil).toBeUndefined();
  });
});
