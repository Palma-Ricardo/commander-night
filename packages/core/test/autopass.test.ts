// Auto Pass and Pass Until Response: the verdicts, the store wiring that acts on
// them, and the action that arms the latter. The wiring runs against the real
// answerPrompt over a scripted socket, so `inflight` behaves as it does live.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createActions, type Actions } from '../src/net/actions';
import type { CommandReply } from '../src/net/pending';
import type { SocketManager } from '../src/net/socket';
import type { AnswerValue, GameState, Prompt, StackItem, Step } from '../src/protocol/protocol';
import {
  autoPassVerdict, hasLegalAction, hasResponse, passUntilVerdict, wireAutoPass, type PassContext,
} from '../src/state/autopass';
import { createStores, type Stores } from '../src/stores';
import { freshControls, type ControlsState } from '../src/stores/controls';
import { emptyScratch } from '../src/stores/prompt';
import { DEFAULT_SETTINGS, type SettingsState } from '../src/stores/settings';
import { memoryKV } from '../src/stores/storage';

type PriorityPrompt = Extract<Prompt, { kind: 'priority' }>;
type Playable = PriorityPrompt['playable'];

const PASS: AnswerValue = { type: 'confirm', value: false };
const INSTANT: Playable = { bolt: [{ kind: 'cast', text: 'Cast Lightning Bolt' }] };

const priority = (playable: Playable = {}, extra: Partial<PriorityPrompt> = {}): Prompt => ({
  t: 'game.prompt', seq: 1, gameId: 'g1', promptId: 1, message: 'Play spells and abilities',
  kind: 'priority', playable, canPass: true, ...extra,
});
const confirm = (promptId: number): Prompt => ({
  t: 'game.prompt', seq: 1, gameId: 'g1', promptId, message: 'Pay life?', kind: 'confirm',
});
const combatAsk = (promptId = 1): Prompt =>
  priority({}, { promptId, combat: { role: 'attackers', candidates: ['bear'], declared: [] } });

const spell = (id: string, controllerId?: string): StackItem =>
  ({ id, kind: 'spell', text: [], ...(controllerId !== undefined ? { controllerId } : {}) });

interface Board { step?: Step; active?: string; stack?: StackItem[]; floating?: number }

/** An opponent's upkeep with an empty stack and pool, unless told otherwise. */
const board = ({ active = 'opp', stack = [], floating = 0, ...rest }: Board = {}): GameState => ({
  gameId: 'g1', status: 'active', rollbackTurnsAllowed: false,
  turn: { n: 3, step: 'step' in rest ? rest.step : 'UPKEEP', activePlayerId: active },
  players: ['me', 'opp'].map(id => ({
    id, name: id, human: true, life: 40,
    manaPool: { W: 0, U: 0, B: 0, R: 0, G: id === 'me' ? floating : 0, C: 0 },
    librarySize: 80, handSize: 0, battlefield: [], graveyard: [], exile: [], commandZone: [],
  })),
  stack, me: { playerId: 'me', hand: [] },
});

const ctx = (o: Board & { settings?: Partial<SettingsState>; controls?: Partial<ControlsState> } = {}): PassContext => {
  const { settings, controls, ...b } = o;
  return {
    state: board(b),
    settings: { ...DEFAULT_SETTINGS, ...settings },
    controls: { ...freshControls(), ...controls },
  };
};
const armed = (...stackIds: string[]) => ({ passUntil: { stackIds } });

describe('legal actions', () => {
  it('mana abilities alone are not a legal action', () =>
    expect(hasLegalAction(priority({ land1: [{ kind: 'mana', text: '{T}: Add {G}' }] }))).toBe(false));

  it('a land drop is a legal action but not a response', () => {
    const p = priority({ c1: [{ kind: 'play', text: 'Play Forest' }] });
    expect(hasLegalAction(p)).toBe(true);
    expect(hasResponse(p)).toBe(false);
  });

  it('spells and non-mana abilities are both, even next to a mana ability', () => {
    for (const kind of ['cast', 'ability'] as const) {
      const p = priority({ c1: [{ kind: 'mana', text: 'Add {G}' }, { kind, text: 'x' }] });
      expect(hasLegalAction(p)).toBe(true);
      expect(hasResponse(p)).toBe(true);
    }
  });
});

describe('autoPassVerdict', () => {
  it('passes an ask with nothing to do', () =>
    expect(autoPassVerdict(priority(), ctx())).toBe('pass'));

  it('rule 1: holds on anything but a plain priority ask', () => {
    expect(autoPassVerdict(confirm(1), ctx())).toBe('hold');
    expect(autoPassVerdict(combatAsk(), ctx())).toBe('hold');
  });

  it('rule 2: holds when switched off or in Full Control', () => {
    expect(autoPassVerdict(priority(), ctx({ settings: { autoPass: false } }))).toBe('hold');
    expect(autoPassVerdict(priority(), ctx({ controls: { fullControlLatched: true } }))).toBe('hold');
    expect(autoPassVerdict(priority(), ctx({ controls: { fullControlHeld: true } }))).toBe('hold');
  });

  it('rule 3: holds while taps are queued', () =>
    expect(autoPassVerdict(priority(), ctx({ controls: { tapQueue: ['land1'] } }))).toBe('hold'));

  it('rule 4: holds with a legal action', () =>
    expect(autoPassVerdict(priority(INSTANT), ctx())).toBe('hold'));

  it('rule 5: holds with floating mana even with nothing playable', () =>
    expect(autoPassVerdict(priority(), ctx({ floating: 1 }))).toBe('hold'));

  it('rule 5: holds when the seat is missing, so its pool is unknown', () => {
    const c = ctx();
    c.state.players = [];
    expect(autoPassVerdict(priority(), c)).toBe('hold');
  });

  it('rule 6: holds while there is no step', () =>
    expect(autoPassVerdict(priority(), ctx({ step: undefined }))).toBe('hold'));

  it('rule 7: holds at a stop on an empty stack, passes there when the stack is not empty', () => {
    const at = { step: 'PRE_MAIN', active: 'me' } as const;
    expect(autoPassVerdict(priority(), ctx(at))).toBe('hold');
    expect(autoPassVerdict(priority(), ctx({ ...at, stack: [spell('s1', 'me')] }))).toBe('pass');
  });

  it('rule 7: own and opponents\' stops apply to their own turns only', () => {
    const settings = { stops: { mine: ['PRE_MAIN' as const], theirs: ['END_TURN' as const] } };
    const at = (step: Step, active: string) => autoPassVerdict(priority(), ctx({ settings, step, active }));
    expect(at('PRE_MAIN', 'opp')).toBe('pass');
    expect(at('END_TURN', 'opp')).toBe('hold');
    expect(at('END_TURN', 'me')).toBe('pass');
  });

  it('passes an empty-handed ask in a combat step', () =>
    expect(autoPassVerdict(priority(), ctx({ step: 'DECLARE_ATTACKERS', active: 'me' }))).toBe('pass'));
});

describe('passUntilVerdict', () => {
  it('Pass Until Response passes my own upkeep with an instant in hand', () =>
    expect(passUntilVerdict(priority(INSTANT), ctx({ active: 'me', controls: armed() }))).toBe('pass'));

  it('rule 1: stops on anything but a plain priority ask', () => {
    expect(passUntilVerdict(confirm(1), ctx({ controls: armed() }))).toBe('stop');
    expect(passUntilVerdict(combatAsk(), ctx({ controls: armed() }))).toBe('stop');
  });

  it('rule 2: stops with floating mana', () =>
    expect(passUntilVerdict(priority(), ctx({ floating: 1, controls: armed() }))).toBe('stop'));

  it('rule 3: stops at a stop on an empty stack only', () => {
    const at = { step: 'POST_MAIN', active: 'me', controls: armed('s1') } as const;
    expect(passUntilVerdict(priority(), ctx(at))).toBe('stop');
    expect(passUntilVerdict(priority(), ctx({ ...at, stack: [spell('s1', 'opp')] }))).toBe('pass');
  });

  it('Pass Until Response stops for an opponent spell I can answer', () =>
    expect(passUntilVerdict(priority(INSTANT),
      ctx({ stack: [spell('s1', 'opp')], controls: armed() }))).toBe('stop'));

  it('counts a stack item with no controller as not mine', () =>
    expect(passUntilVerdict(priority(INSTANT), ctx({ stack: [spell('s1')], controls: armed() }))).toBe('stop'));

  it('Pass Until Response keeps passing an opponent spell I cannot answer', () => {
    const c = ctx({ stack: [spell('s1', 'opp')], controls: armed() });
    expect(passUntilVerdict(priority(), c)).toBe('pass');
    expect(passUntilVerdict(priority({ l: [{ kind: 'play', text: 'Play Forest' }] }), c)).toBe('pass');
  });

  it('passes an opponent spell that was already there when armed', () =>
    expect(passUntilVerdict(priority(INSTANT),
      ctx({ stack: [spell('s1', 'opp')], controls: armed('s1') }))).toBe('pass'));

  it('Pass Until Response ignores my own new stack objects', () =>
    expect(passUntilVerdict(priority(INSTANT),
      ctx({ stack: [spell('s1', 'me')], controls: armed() }))).toBe('pass'));
});

// ── wiring ───────────────────────────────────────────────────────────────────

let stores: Stores;
let actions: Actions;
let sent: { promptId: number; answer: AnswerValue }[];
let pendingAtAnswer: (number | undefined)[];
let reply: () => Promise<CommandReply>;
let unwire: () => void;

const show = (state: GameState): void => stores.game.setState({ state });
/** What route does with a game.prompt. */
const present = (pending: Prompt): void => stores.prompt.setState({ pending, ...emptyScratch() });
const sentIds = () => sent.map(s => s.promptId);
const passUntil = () => stores.controls.getState().passUntil;
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));

beforeEach(() => {
  const kv = memoryKV();
  stores = createStores(kv);
  sent = [];
  pendingAtAnswer = [];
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
  unwire = wireAutoPass(stores, (promptId, a) => {
    pendingAtAnswer.push(stores.prompt.getState().pending?.promptId);
    void actions.answerPrompt(promptId, a);
  });
  show(board());
});

describe('wireAutoPass — Auto Pass', () => {
  it('answers a dead ask with the pass, synchronously and once', () => {
    present(priority({}, { promptId: 7 }));
    expect(sent).toEqual([{ promptId: 7, answer: PASS }]);
  });

  it('leaves an ask with a legal action alone', () => {
    present(priority(INSTANT));
    expect(sent).toEqual([]);
  });

  it('drops a verdict when the prompt moved on', () => {
    present(priority({}, { promptId: 1 }));
    stores.prompt.setState({ selected: ['x'] });            // scratch churn
    present(priority({}, { promptId: 2 }));                 // supersedes 1 mid-flight
    stores.settings.setState({ phaseStrip: true });
    stores.prompt.setState({ pending: undefined, ...emptyScratch() });
    stores.settings.setState({ phaseStrip: false });        // nothing pending
    present(priority(INSTANT, { promptId: 3 }));
    present(priority({}, { promptId: 4 }));
    expect(sentIds()).toEqual([1, 2, 4]);
    expect(pendingAtAnswer).toEqual([1, 2, 4]);
  });

  it('answers the current ask when an earlier subscriber replaced it mid-notification', () => {
    unwire();
    let swapped = false;
    stores.prompt.subscribe(() => {
      if (swapped) return;
      swapped = true;
      present(priority({}, { promptId: 2 }));
    });
    unwire = wireAutoPass(stores, (id, a) => void actions.answerPrompt(id, a));
    present(priority({}, { promptId: 1 }));
    expect(sentIds()).toEqual([2]);
  });

  it('never answers while inflight', () => {
    stores.prompt.setState({ pending: priority(), ...emptyScratch(), inflight: true });
    stores.settings.setState({ phaseStrip: true });
    stores.controls.setState({ tapQueue: [] });
    show(board({ step: 'DRAW' }));
    expect(sent).toEqual([]);
  });

  it('does not retry an ask whose answer the bridge refused', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    reply = () => Promise.resolve({ t: 'error', code: 'UPSTREAM_ERROR', message: 'reconnecting' });
    present(priority());
    await settle();
    stores.settings.setState({ phaseStrip: true });
    await settle();
    expect(stores.prompt.getState().inflight).toBe(false);   // the player can still answer it
    expect(sentIds()).toEqual([1]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('does not answer again when a reconnect re-presents the ask it answered', () => {
    present(priority({}, { promptId: 7 }));
    present(priority({}, { promptId: 7, seq: 2 }));
    stores.settings.setState({ phaseStrip: true });
    expect(sentIds()).toEqual([7]);
  });

  it('turning Full Control on leaves the pending ask unanswered; turning it off re-evaluates it', () => {
    show(board({ step: 'PRE_MAIN', active: 'me' }));
    present(priority());                                     // held by the stop
    actions.setFullControl({ fullControlLatched: true });
    stores.settings.setState({ stops: { mine: [], theirs: [] } });
    expect(sent).toEqual([]);
    actions.setFullControl({ fullControlLatched: false });
    expect(sentIds()).toEqual([1]);
  });

  it('turning Full Control off still holds an ask with a legal action', () => {
    actions.setFullControl({ fullControlHeld: true });
    present(priority(INSTANT));
    actions.setFullControl({ fullControlHeld: false });
    expect(sent).toEqual([]);
  });

  it('turning Auto Pass on answers the pending ask', () => {
    stores.settings.setState({ autoPass: false });
    present(priority());
    expect(sent).toEqual([]);
    stores.settings.setState({ autoPass: true });
    expect(sentIds()).toEqual([1]);
  });

  it('waits for a current state before judging an ask', () => {
    stores.game.setState({ syncMode: 'awaitingKeyframe' });
    present(priority());
    expect(sent).toEqual([]);
    stores.game.setState({ state: board(), syncMode: 'live' });
    expect(sentIds()).toEqual([1]);
  });

  it('a state change alone never answers an ask already held', () => {
    show(board({ step: 'PRE_MAIN', active: 'me' }));
    present(priority());                                     // held by the stop
    show(board({ step: 'UPKEEP', active: 'me' }));           // e.g. a rollback, ask not yet replaced
    expect(sent).toEqual([]);
  });

  it('stops answering once unwired', () => {
    unwire();
    present(priority());
    stores.settings.setState({ phaseStrip: true });
    expect(sent).toEqual([]);
  });
});

describe('Pass Until Response', () => {
  it('passes the pending ask and arms with the current stack, even at a stop', () => {
    show(board({ step: 'PRE_MAIN', active: 'me' }));
    present(priority(INSTANT));
    actions.passUntilResponse();
    expect(sent).toEqual([{ promptId: 1, answer: PASS }]);
    expect(passUntil()).toEqual({ stackIds: [] });

    show(board({ stack: [spell('s1', 'opp')] }));
    actions.passUntilResponse();                             // off again, with nothing pending to pass
    present(priority(INSTANT, { promptId: 2 }));
    actions.passUntilResponse();
    expect(passUntil()).toEqual({ stackIds: ['s1'] });
  });

  it('keeps passing until an opponent spell I can answer, then asks me', () => {
    present(priority(INSTANT));
    actions.passUntilResponse();
    show(board({ step: 'DRAW' }));
    present(priority(INSTANT, { promptId: 2 }));
    show(board({ stack: [spell('s1', 'opp')] }));
    present(priority({}, { promptId: 3 }));                  // cannot answer it
    expect(sentIds()).toEqual([1, 2, 3]);
    expect(passUntil()).toBeDefined();

    present(priority(INSTANT, { promptId: 4 }));
    expect(sentIds()).toEqual([1, 2, 3]);
    expect(passUntil()).toBeUndefined();
  });

  it('works with Auto Pass switched off', () => {
    stores.settings.setState({ autoPass: false });
    present(priority());
    actions.passUntilResponse();
    present(priority({}, { promptId: 2 }));
    expect(sentIds()).toEqual([1, 2]);
  });

  it('ends at a stop and leaves that ask to the player', () => {
    present(priority(INSTANT));
    actions.passUntilResponse();
    show(board({ step: 'PRE_MAIN', active: 'me' }));
    present(priority(INSTANT, { promptId: 2 }));
    expect(sentIds()).toEqual([1]);
    expect(passUntil()).toBeUndefined();
  });

  it('a non-priority prompt disarms Pass Until Response', () => {
    for (const p of [confirm(2), combatAsk(2)]) {
      stores.controls.setState(armed());
      present(p);
      expect(passUntil()).toBeUndefined();
    }
    expect(sent).toEqual([]);
  });

  it('a non-priority prompt disarms it even when something else answered first', () => {
    stores.controls.setState(armed());
    stores.prompt.setState({ pending: confirm(2), ...emptyScratch(), inflight: true });
    expect(passUntil()).toBeUndefined();
  });

  it('toggles off while waiting on other players, and does not pass', () => {
    present(priority(INSTANT));
    actions.passUntilResponse();
    stores.prompt.setState({ pending: undefined, ...emptyScratch() });
    actions.passUntilResponse();
    expect(passUntil()).toBeUndefined();
    present(priority(INSTANT, { promptId: 2 }));
    expect(sentIds()).toEqual([1]);
  });

  it('does nothing without a plain priority ask, while inflight, or in Full Control', () => {
    actions.passUntilResponse();
    present(combatAsk());
    actions.passUntilResponse();
    stores.prompt.setState({ pending: priority(INSTANT), ...emptyScratch(), inflight: true });
    actions.passUntilResponse();
    actions.setFullControl({ fullControlLatched: true });
    present(priority(INSTANT, { promptId: 3 }));
    actions.passUntilResponse();
    expect(sent).toEqual([]);
    expect(passUntil()).toBeUndefined();
  });

  it('ends when the player passes an ask themselves', () => {
    present(priority(INSTANT));
    actions.passUntilResponse();
    stores.game.setState({ syncMode: 'awaitingKeyframe' });
    present(priority(INSTANT, { promptId: 2 }));
    void actions.answerPrompt(2, PASS);
    expect(passUntil()).toBeUndefined();
    stores.game.setState({ syncMode: 'live' });
    present(priority(INSTANT, { promptId: 3 }));
    expect(sentIds()).toEqual([1, 2]);
  });

  it('turning Full Control on ends it', () => {
    present(priority(INSTANT));
    actions.passUntilResponse();
    actions.setFullControl({ fullControlLatched: true });
    present(priority(INSTANT, { promptId: 2 }));
    expect(sentIds()).toEqual([1]);
    expect(passUntil()).toBeUndefined();
  });

  it('disarms instead of retrying when its pass is refused', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    reply = () => Promise.resolve({ t: 'error', code: 'UPSTREAM_ERROR', message: 'reconnecting' });
    present(priority(INSTANT));
    actions.passUntilResponse();
    await settle();
    expect(sentIds()).toEqual([1]);
    expect(passUntil()).toBeUndefined();
    warn.mockRestore();
  });
});

// A skip makes XMage drop the ask it is waiting on, but that ask stays pending here
// until the next one. An answer to it would park and land on the seat's next ask.
describe('an ask a skip was sent against', () => {
  const skip = (): void => void actions.setSkip('endOfTurn');

  it('is not passed when Full Control is unlatched after Pass Turn', () => {
    actions.setFullControl({ fullControlLatched: true });
    present(priority());
    skip();
    actions.setFullControl({ fullControlLatched: false });
    expect(sent).toEqual([]);
  });

  it('is not passed when a stop is cleared, or the strip toggled, after Pass Turn', () => {
    show(board({ step: 'PRE_MAIN', active: 'me' }));
    present(priority());                                     // held by the stop
    skip();
    show(board({ step: 'END_TURN', active: 'me' }));
    actions.toggleStop('mine', 'UPKEEP');
    actions.setSetting('phaseStrip', true);
    show(board({ step: 'PRE_MAIN', active: 'me' }));
    actions.toggleStop('mine', 'PRE_MAIN');
    expect(sent).toEqual([]);
  });

  it('is not judged late, when the state it was waiting for arrives', () => {
    stores.game.setState({ syncMode: 'awaitingKeyframe' });
    present(priority());
    skip();
    stores.game.setState({ state: board(), syncMode: 'live' });
    expect(sent).toEqual([]);
  });

  it('is not answered by Enter, which does not arm either', () => {
    present(priority(INSTANT));
    skip();
    actions.passUntilResponse();
    expect(sent).toEqual([]);
    expect(passUntil()).toBeUndefined();
  });

  it('ends a Pass Until Response that was still waiting to answer it', () => {
    stores.game.setState({ syncMode: 'awaitingKeyframe' });
    stores.controls.setState(armed());
    present(priority());
    skip();
    stores.game.setState({ state: board(), syncMode: 'live' });
    expect(sent).toEqual([]);
    expect(passUntil()).toBeUndefined();
  });

  it('can still be passed by hand: "resolve stack" on an empty stack drops nothing', () => {
    show(board({ step: 'PRE_MAIN', active: 'me' }));
    present(priority());
    void actions.setSkip('stack');
    void actions.answerPrompt(1, PASS);
    expect(sentIds()).toEqual([1]);
  });

  it('does not stop the next ask from being passed', () => {
    actions.setFullControl({ fullControlLatched: true });
    present(priority());
    skip();
    actions.setFullControl({ fullControlLatched: false });
    present(priority({}, { promptId: 2 }));
    expect(sentIds()).toEqual([2]);
  });

  it('is unaffected by canceling a skip', () => {
    actions.setFullControl({ fullControlLatched: true });
    present(priority());
    void actions.setSkip('cancel');
    actions.setFullControl({ fullControlLatched: false });
    expect(sentIds()).toEqual([1]);
  });
});
