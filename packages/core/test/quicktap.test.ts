// Quick Tap and Float All Mana: which sources they pick, and the queue that feeds
// the taps to XMage one priority ask at a time. The queue runs against the real
// answerPrompt over a scripted socket, so `inflight` behaves as it does live.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createActions, type Actions } from '../src/net/actions';
import type { CommandReply } from '../src/net/pending';
import type { SocketManager } from '../src/net/socket';
import type { AnswerValue, CommandObject, GameState, Permanent, Player, Prompt } from '../src/protocol/protocol';
import { wireAutoPass } from '../src/state/autopass';
import { floatAllSources, pendingTaps, quickTapSources, wireTapQueue } from '../src/state/quicktap';
import { createStores, type Stores } from '../src/stores';
import { emptyScratch } from '../src/stores/prompt';
import { memoryKV } from '../src/stores/storage';

type PriorityPrompt = Extract<Prompt, { kind: 'priority' }>;
type Playable = PriorityPrompt['playable'];

const perm = (id: string, over: Partial<Permanent> = {}): Permanent => ({
  id, name: id, set: 'xln', number: '1', manaValue: 0, types: ['LAND'], subtypes: [], supertypes: [],
  colors: [], text: [], controllerId: 'me', tapped: false, ...over,
});
const forest = perm('forest', { subtypes: ['Forest'] });
const island = perm('island', { subtypes: ['Island'] });
const swamp = perm('swamp', { subtypes: ['Swamp'] });
const solRing = perm('sol', { types: ['ARTIFACT'], text: ['{T}: Add {C}{C}.'] });
const tundra = perm('tundra', { subtypes: ['Plains', 'Island'] });
const tower = perm('tower', { text: ["{T}: Add one mana of any color in your commander's color identity."] });

const seat = (id: string): Player => ({
  id, name: id, human: true, life: 40, manaPool: { W: 0, U: 0, B: 0, R: 0, G: 0, C: 0 },
  librarySize: 80, handSize: 0, battlefield: [], graveyard: [], exile: [], commandZone: [],
});
const board = (mine: Permanent[], theirs: Permanent[] = [], commandZone: CommandObject[] = []): GameState => ({
  gameId: 'g1', status: 'active', rollbackTurnsAllowed: false,
  turn: { n: 3, step: 'UPKEEP', activePlayerId: 'opp' },
  players: [
    { ...seat('opp'), battlefield: theirs },
    { ...seat('me'), battlefield: mine, commandZone },
  ],
  stack: [], me: { playerId: 'me', hand: [] },
});

const mana = (...ids: string[]): Playable =>
  Object.fromEntries(ids.map(id => [id, [{ kind: 'mana' as const, text: '{T}: Add mana' }]]));
const priority = (playable: Playable, extra: Partial<PriorityPrompt> = {}): Prompt => ({
  t: 'game.prompt', seq: 1, gameId: 'g1', promptId: 1, message: 'Play spells and abilities',
  kind: 'priority', playable, canPass: true, ...extra,
});
const confirm = (promptId: number): Prompt => ({
  t: 'game.prompt', seq: 1, gameId: 'g1', promptId, message: 'Mana will be lost', kind: 'confirm',
});
const combat: PriorityPrompt['combat'] = { role: 'attackers', candidates: [], declared: [] };

describe('floatAllSources', () => {
  it('returns basics and single-color rocks in board order', () =>
    expect(floatAllSources(board([solRing, island, forest]), priority(mana('forest', 'island', 'sol'))))
      .toEqual(['sol', 'island', 'forest']));

  it('skips a tapped land', () =>
    expect(floatAllSources(board([{ ...forest, tapped: true }, island]), priority(mana('forest', 'island'))))
      .toEqual(['island']));

  it('skips a dual land', () =>
    expect(floatAllSources(board([tundra, forest]), priority(mana('tundra', 'forest')))).toEqual(['forest']));

  it("skips an opponent's land", () =>
    expect(floatAllSources(board([forest], [{ ...island, controllerId: 'opp' }]), priority(mana('forest', 'island'))))
      .toEqual(['forest']));

  it('skips a source the ask does not list', () =>
    expect(floatAllSources(board([forest, island]), priority(mana('island')))).toEqual(['island']));

  it('skips a source with a second ability to choose between', () => {
    const playable: Playable = { ...mana('island'), forest: [...mana('x').x!, { kind: 'ability', text: '{1}: Animate' }] };
    expect(floatAllSources(board([forest, island]), priority(playable))).toEqual(['island']);
  });

  it('reads Command Tower through the commander: one color is no choice, two are', () => {
    const commander = (colors: CommandObject['colors']): CommandObject => ({ ...perm('cmdr'), kind: 'commander', colors });
    const p = priority(mana('tower'));
    expect(floatAllSources(board([tower], [], [commander(['G'])]), p)).toEqual(['tower']);
    expect(floatAllSources(board([tower], [], [commander(['G', 'U'])]), p)).toEqual([]);
  });

  it('is empty on anything but a plain priority ask', () => {
    expect(floatAllSources(board([forest]), confirm(1))).toEqual([]);
    expect(floatAllSources(board([forest]), priority(mana('forest'), { combat }))).toEqual([]);
  });
});

describe('quickTapSources', () => {
  it('keeps the listed mana sources, once each, in the order picked', () => {
    const p = priority({ ...mana('tundra', 'forest'), bear: [{ kind: 'ability', text: '{T}: Fight' }] });
    expect(quickTapSources(p, ['tundra', 'bear', 'island', 'forest', 'tundra'])).toEqual(['tundra', 'forest']);
  });

  it('is empty on anything but a plain priority ask', () => {
    expect(quickTapSources(confirm(1), ['forest'])).toEqual([]);
    expect(quickTapSources(priority(mana('forest'), { combat }), ['forest'])).toEqual([]);
  });
});

// ── the queue ────────────────────────────────────────────────────────────────

let stores: Stores;
let actions: Actions;
let sent: { promptId: number; answer: AnswerValue }[];
let reply: () => Promise<CommandReply>;

const present = (pending: Prompt): void => stores.prompt.setState({ pending, ...emptyScratch() });
/** The board once these sources are tapped. */
const showTapped = (...ids: string[]): void => stores.game.setState({
  state: board([forest, island, swamp].map(p => ({ ...p, tapped: ids.includes(p.id) }))),
});
const promptDone = (): void => stores.prompt.setState({ pending: undefined, ...emptyScratch() });
const tap = (promptId: number, objectId: string) => ({ promptId, answer: { type: 'object', objectId } });
const queue = () => stores.controls.getState().tapQueue;
const pending = () => pendingTaps(stores.controls.getState());
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const all = mana('forest', 'island', 'swamp');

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
  stores.game.setState({ state: board([forest, island, swamp]) });
});

const answer = (promptId: number, a: AnswerValue): void => void actions.answerPrompt(promptId, a);

describe('wireTapQueue', () => {
  beforeEach(() => { wireTapQueue(stores, answer); });

  it('sends one tap per priority ask and waits for the next ask', () => {
    present(priority(all));
    actions.floatAllMana();
    stores.settings.setState({ phaseStrip: true });
    stores.prompt.setState({ selected: ['x'] });           // scratch churn on the same ask
    expect(sent).toEqual([tap(1, 'forest')]);
    promptDone();
    showTapped('forest');
    expect(sent).toHaveLength(1);
    present(priority(mana('island', 'swamp'), { promptId: 2 }));
    expect(sent).toEqual([tap(1, 'forest'), tap(2, 'island')]);
    showTapped('forest', 'island');
    present(priority(mana('swamp'), { promptId: 3 }));
    present(priority({}, { promptId: 4 }));
    expect(sent).toEqual([tap(1, 'forest'), tap(2, 'island'), tap(3, 'swamp')]);
    expect(pending()).toEqual([]);
  });

  it('taps what Quick Tap picked', () => {
    present(priority(all));
    actions.quickTap(['swamp', 'bear']);
    expect(sent).toEqual([tap(1, 'swamp')]);
    expect(queue()).toEqual([]);
  });

  it('reports a tap as pending until the ask after it', () => {
    present(priority(all));
    actions.quickTap(['swamp', 'forest']);
    expect(pending()).toEqual(['swamp', 'forest']);
    promptDone();
    expect(pending()).toEqual(['swamp', 'forest']);
    showTapped('swamp');
    present(priority(mana('forest'), { promptId: 2 }));
    expect(pending()).toEqual(['forest']);
    present(priority({}, { promptId: 3 }));
    expect(pending()).toEqual([]);
  });

  it('stops the queue when a queued source is no longer tappable', () => {
    present(priority(all));
    actions.floatAllMana();
    showTapped('forest');
    present(priority(mana('swamp'), { promptId: 2 }));     // island is next, but gone
    present(priority(all, { promptId: 3 }));
    expect(sent).toEqual([tap(1, 'forest')]);
    expect(pending()).toEqual([]);
  });

  it('stops the queue when the engine ignored the last tap', () => {
    present(priority(all));
    actions.floatAllMana();
    promptDone();
    present(priority(all, { promptId: 2 }));               // forest still untapped, still listed
    expect(sent).toEqual([tap(1, 'forest')]);
    expect(pending()).toEqual([]);
    present(priority(all, { promptId: 3 }));
    expect(sent).toHaveLength(1);
  });

  it('counts a source that left the battlefield as tapped', () => {
    present(priority(all));
    actions.floatAllMana();
    stores.game.setState({ state: board([island, swamp]) });
    present(priority(mana('island', 'swamp'), { promptId: 2 }));
    expect(sent).toEqual([tap(1, 'forest'), tap(2, 'island')]);
  });

  it.each([
    ['tapped: goes on', ['forest'], [tap(1, 'forest'), tap(2, 'island')]],
    ['untapped: stops', [], [tap(1, 'forest')]],
  ])('waits for a current state before judging the last tap (%s)', (_, tapped, expected) => {
    present(priority(all));
    actions.floatAllMana();
    stores.game.setState({ syncMode: 'awaitingKeyframe' });
    present(priority(mana('island', 'swamp'), { promptId: 2 }));
    expect(sent).toEqual([tap(1, 'forest')]);
    expect(queue()).toEqual(['island', 'swamp']);
    stores.game.setState({
      state: board([{ ...forest, tapped: tapped.length > 0 }, island, swamp]), syncMode: 'live',
    });
    expect(sent).toEqual(expected);
    expect(queue()).toEqual(tapped.length > 0 ? ['swamp'] : []);
  });

  it('stops when the player answers an ask themselves during a resync', () => {
    present(priority(all));
    actions.floatAllMana();
    showTapped('forest');
    stores.game.setState({ syncMode: 'awaitingKeyframe' });
    present(priority(mana('island', 'swamp'), { promptId: 2 }));
    answer(2, { type: 'confirm', value: false });
    expect(pending()).toEqual([]);
    stores.game.setState({ syncMode: 'live' });
    present(priority(mana('island', 'swamp'), { promptId: 3 }));
    expect(sent).toEqual([tap(1, 'forest'), { promptId: 2, answer: { type: 'confirm', value: false } }]);
  });

  it('does not tap again when a reconnect re-presents the ask it answered', () => {
    present(priority(all));
    actions.floatAllMana();
    present(priority(all, { seq: 2 }));
    expect(sent).toEqual([tap(1, 'forest')]);
  });

  it.each([
    ['confirm', confirm(2)],
    ['combat declaration', priority({}, { promptId: 2, combat })],
  ])('stops the queue on a non-priority prompt: %s', (_, other) => {
    present(priority(all));
    actions.floatAllMana();
    present(other);
    present(priority(all, { promptId: 3 }));
    expect(sent).toEqual([tap(1, 'forest')]);
    expect(pending()).toEqual([]);
  });

  it('stops the queue on a non-priority prompt even when something else answered it first', () => {
    present(priority(all));
    actions.floatAllMana();
    stores.prompt.setState({ pending: confirm(2), ...emptyScratch(), inflight: true });
    expect(queue()).toEqual([]);
  });

  it('does not resend a refused tap, and drops the rest', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    reply = () => Promise.resolve({ t: 'error', code: 'UPSTREAM_ERROR', message: 'reconnecting' });
    present(priority(all));
    actions.floatAllMana();
    await settle();
    stores.prompt.setState({ selected: [] });
    await settle();
    expect(sent).toEqual([tap(1, 'forest')]);
    expect(stores.prompt.getState().inflight).toBe(false);   // the player can still answer it
    expect(pending()).toEqual([]);
    present(priority(all, { promptId: 2 }));
    expect(sent).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('works in Full Control, and turning Full Control on stops it', () => {
    actions.setFullControl({ fullControlLatched: true });
    present(priority(all));
    actions.floatAllMana();
    expect(sent).toEqual([tap(1, 'forest')]);
    actions.setFullControl({ fullControlLatched: false });
    actions.setFullControl({ fullControlLatched: true });
    showTapped('forest');
    present(priority(mana('island', 'swamp'), { promptId: 2 }));
    expect(sent).toHaveLength(1);
  });
});

describe('floatAllMana and quickTap', () => {
  it('do nothing unless an unanswered plain priority ask is pending', () => {
    const attempt = () => { actions.floatAllMana(); actions.quickTap(['forest']); };
    attempt();
    present(confirm(1));
    attempt();
    present(priority(all, { combat }));
    attempt();
    stores.prompt.setState({ pending: priority(all), ...emptyScratch(), inflight: true });
    attempt();
    expect(queue()).toEqual([]);
  });
});

describe('an ask a skip was sent against', () => {
  beforeEach(() => { wireTapQueue(stores, answer); });

  it('gets no tap from Float All Mana or Quick Tap, now or at the next ask', () => {
    present(priority(all));
    void actions.setSkip('endOfTurn');
    actions.floatAllMana();
    actions.quickTap(['forest']);
    expect(queue()).toEqual([]);
    present(priority(all, { promptId: 2 }));
    expect(sent).toEqual([]);
  });

  it('drops a queue that was still waiting to answer it', () => {
    present(priority(all));
    actions.floatAllMana();
    showTapped('forest');
    stores.game.setState({ syncMode: 'awaitingKeyframe' });
    present(priority(mana('island', 'swamp'), { promptId: 2 }));
    void actions.setSkip('endOfTurn');
    stores.game.setState({ syncMode: 'live' });
    expect(sent).toEqual([tap(1, 'forest')]);
    expect(pending()).toEqual([]);
  });
});

describe('the tap queue next to Auto Pass', () => {
  // With the queue emptied by its last tap, and no mana in the pool yet, Auto Pass
  // would pass the very ask the tap is answering.
  it.each([
    ['before', [wireTapQueue, wireAutoPass]],
    ['after', [wireAutoPass, wireTapQueue]],
  ] as const)('never lets it pass the ask a tap answers, wired %s it', (_, wires) => {
    stores.settings.setState({ autoPass: false });
    for (const wire of wires) wire(stores, answer);
    present(priority(mana('forest')));
    stores.controls.setState({ fullControlHeld: true });
    stores.settings.setState({ autoPass: true });
    stores.controls.setState({ fullControlHeld: false, tapQueue: ['forest'] });
    expect(sent).toEqual([tap(1, 'forest')]);
  });
});
