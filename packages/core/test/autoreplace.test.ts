// The replacement-effect auto-answer. The wiring runs against the real
// answerPrompt over a scripted socket, so `inflight` behaves as it does live.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createActions, type Actions } from '../src/net/actions';
import type { CommandReply } from '../src/net/pending';
import type { SocketManager } from '../src/net/socket';
import type { AnswerValue, GameState, Prompt } from '../src/protocol/protocol';
import { isReplacementOrderAsk, wireAutoReplacement } from '../src/state/autoreplace';
import { createStores, type Stores } from '../src/stores';
import { emptyScratch } from '../src/stores/prompt';
import { memoryKV } from '../src/stores/storage';

type OptionPrompt = Extract<Prompt, { kind: 'chooseOption' }>;

const ask = (extra: Partial<OptionPrompt> = {}): Prompt => ({
  t: 'game.prompt', seq: 1, gameId: 'g1', promptId: 1, kind: 'chooseOption',
  message: 'Choose replacement effect to resolve first',
  options: [{ key: 'effect-a', text: 'Doubling Season' }, { key: 'effect-b', text: 'Hardened Scales' }],
  required: true, ...extra,
});

const state: GameState = {
  gameId: 'g1', status: 'active', rollbackTurnsAllowed: false,
  turn: { n: 1, activePlayerId: 'me', priorityPlayerId: 'me' },
  players: [], stack: [], me: { playerId: 'me', hand: [] },
};

let stores: Stores;
let actions: Actions;
let sent: { promptId: number; answer: AnswerValue }[];
let reply: () => Promise<CommandReply>;

/** What route does with a game.prompt. */
const present = (pending: Prompt): void => stores.prompt.setState({ pending, ...emptyScratch() });
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const FIRST = { promptId: 1, answer: { type: 'option', key: 'effect-a' } };

beforeEach(() => {
  const kv = memoryKV();
  stores = createStores(kv);
  sent = [];
  reply = () => new Promise(() => {});   // by default the reply never comes: stays inflight
  const manager: SocketManager = {
    connect() {}, disconnect() {}, resyncNow() {}, dispose() {},
    send(cmd) {
      if (cmd.t !== 'game.answer') return Promise.resolve({ t: 'ack', re: cmd.id });
      sent.push({ promptId: cmd.promptId, answer: cmd.answer });
      return reply();
    },
  };
  actions = createActions(stores, manager, kv);
  wireAutoReplacement(stores, (promptId, a) => void actions.answerPrompt(promptId, a));
  stores.game.setState({ state, syncMode: 'live' });
  stores.settings.setState({ autoReplacement: true });
});

describe('isReplacementOrderAsk', () => {
  it('matches XMage’s replacement-order message, with or without a folded subtitle', () => {
    expect(isReplacementOrderAsk(ask())).toBe(true);
    expect(isReplacementOrderAsk(ask({ message: 'Choose replacement effect to resolve first — x' }))).toBe(true);
    expect(isReplacementOrderAsk(ask({ message: 'Choose a color' }))).toBe(false);
  });
});

describe('wireAutoReplacement', () => {
  it('answers the first option’s key, synchronously and once', () => {
    present(ask());
    stores.settings.setState({ phaseStrip: true });
    expect(sent).toEqual([FIRST]);
  });

  it('does not answer again when a reconnect re-presents the ask it answered', () => {
    present(ask());
    present(ask({ seq: 2 }));
    expect(sent).toEqual([FIRST]);
  });

  it('ignores a chooseOption with any other message', () => {
    present(ask({ message: 'Choose a color' }));
    expect(sent).toEqual([]);
  });

  it('does nothing with no options', () => {
    present(ask({ options: [] }));
    expect(sent).toEqual([]);
  });

  it('does nothing with the setting off; turning it on answers the pending ask', () => {
    stores.settings.setState({ autoReplacement: false });
    present(ask());
    expect(sent).toEqual([]);
    stores.settings.setState({ autoReplacement: true });
    expect(sent).toEqual([FIRST]);
  });

  it('does nothing in Full Control; turning it off answers the pending ask', () => {
    actions.setFullControl({ fullControlLatched: true });
    present(ask());
    expect(sent).toEqual([]);
    actions.setFullControl({ fullControlLatched: false });
    expect(sent).toEqual([FIRST]);
  });

  it('does nothing while an answer is inflight, or after it for the same ask', () => {
    stores.prompt.setState({ pending: ask(), inflight: true });
    expect(sent).toEqual([]);
    stores.prompt.setState({ inflight: false });
    expect(sent).toEqual([]);
  });

  it('does not answer an ask a skip was sent against', () => {
    stores.settings.setState({ autoReplacement: false });
    present(ask());
    void actions.setSkip('endOfTurn');
    stores.settings.setState({ autoReplacement: true });
    expect(sent).toEqual([]);
  });

  it('waits for a live state', () => {
    stores.game.setState({ state: undefined });
    present(ask());
    expect(sent).toEqual([]);
    stores.game.setState({ state });
    expect(sent).toEqual([FIRST]);
  });

  it('does not resend an ask whose answer the bridge refused', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    reply = () => Promise.resolve({ t: 'error', code: 'UPSTREAM_ERROR', message: 'reconnecting' });
    present(ask());
    await settle();
    stores.settings.setState({ phaseStrip: true });
    await settle();
    expect(stores.prompt.getState().inflight).toBe(false);   // the player can still answer it
    expect(sent).toEqual([FIRST]);
    warn.mockRestore();
  });
});
