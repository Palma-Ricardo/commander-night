// The trigger-order auto-answer. The wiring runs against the real answerPrompt
// over a scripted socket, so `inflight` behaves as it does live.

import { beforeEach, describe, expect, it } from 'vitest';
import { createActions, type Actions } from '../src/net/actions';
import type { SocketManager } from '../src/net/socket';
import type { AnswerValue, GameState, Prompt } from '../src/protocol/protocol';
import { wireAutoTriggerOrder } from '../src/state/autotrigger';
import { createStores, type Stores } from '../src/stores';
import { emptyScratch } from '../src/stores/prompt';
import { memoryKV } from '../src/stores/storage';

type TargetPrompt = Extract<Prompt, { kind: 'chooseTargets' }>;

const ask = (extra: Partial<TargetPrompt> = {}): Prompt => ({
  t: 'game.prompt', seq: 1, gameId: 'g1', promptId: 1, kind: 'chooseTargets',
  message: 'Pick triggered ability (goes to the stack first)',
  candidates: ['ability-a', 'ability-b'], min: 1, max: 1, required: true, ...extra,
});

const state: GameState = {
  gameId: 'g1', status: 'active', rollbackTurnsAllowed: false,
  turn: { n: 1, activePlayerId: 'me', priorityPlayerId: 'me' },
  players: [], stack: [], me: { playerId: 'me', hand: [] },
};

let stores: Stores;
let actions: Actions;
let sent: { promptId: number; answer: AnswerValue }[];

/** What route does with a game.prompt. */
const present = (pending: Prompt): void => stores.prompt.setState({ pending, ...emptyScratch() });
const first = (promptId: number) => ({ promptId, answer: { type: 'object', objectId: 'ability-a' } });

beforeEach(() => {
  const kv = memoryKV();
  stores = createStores(kv);
  sent = [];
  const manager: SocketManager = {
    connect() {}, disconnect() {}, resyncNow() {}, dispose() {},
    send(cmd) {
      if (cmd.t !== 'game.answer') return Promise.resolve({ t: 'ack', re: cmd.id });
      sent.push({ promptId: cmd.promptId, answer: cmd.answer });
      return new Promise(() => {});   // the reply never comes: stays inflight
    },
  };
  actions = createActions(stores, manager, kv);
  wireAutoTriggerOrder(stores, (promptId, a) => void actions.answerPrompt(promptId, a));
  stores.game.setState({ state, syncMode: 'live' });
  stores.settings.setState({ autoOrderTriggers: true });
});

describe('wireAutoTriggerOrder', () => {
  it('answers the first candidate, synchronously and once', () => {
    present(ask());
    stores.settings.setState({ phaseStrip: true });
    expect(sent).toEqual([first(1)]);
  });

  it('answers the next ask too', () => {
    present(ask());
    present(ask({ seq: 2, promptId: 2 }));
    expect(sent).toEqual([first(1), first(2)]);
  });

  it('does not answer again when a reconnect re-presents the ask it answered', () => {
    present(ask());
    present(ask({ seq: 2 }));
    expect(sent).toEqual([first(1)]);
  });

  it('ignores a chooseTargets with any other message', () => {
    present(ask({ message: 'Select a target' }));
    expect(sent).toEqual([]);
  });

  it('leaves an ask with no candidates', () => {
    present(ask({ candidates: [] }));
    expect(sent).toEqual([]);
  });

  it('does nothing with the setting off; turning it on answers the pending ask', () => {
    stores.settings.setState({ autoOrderTriggers: false });
    present(ask());
    expect(sent).toEqual([]);
    stores.settings.setState({ autoOrderTriggers: true });
    expect(sent).toEqual([first(1)]);
  });

  it('does nothing in Full Control; turning it off answers the pending ask', () => {
    actions.setFullControl({ fullControlLatched: true });
    present(ask());
    expect(sent).toEqual([]);
    actions.setFullControl({ fullControlLatched: false });
    expect(sent).toEqual([first(1)]);
  });

  it('does nothing while an answer is inflight, or after it for the same ask', () => {
    stores.prompt.setState({ pending: ask(), inflight: true });
    expect(sent).toEqual([]);
    stores.prompt.setState({ inflight: false });
    expect(sent).toEqual([]);
  });

  it('does not answer an ask a skip was sent against', () => {
    stores.settings.setState({ autoOrderTriggers: false });
    present(ask());
    void actions.setSkip('endOfTurn');
    stores.settings.setState({ autoOrderTriggers: true });
    expect(sent).toEqual([]);
  });

  it('waits for a live state', () => {
    stores.game.setState({ syncMode: 'awaitingKeyframe' });
    present(ask());
    expect(sent).toEqual([]);
    stores.game.setState({ syncMode: 'live' });
    expect(sent).toEqual([first(1)]);
  });
});
