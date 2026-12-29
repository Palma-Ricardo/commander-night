// UI-facing command functions (design §4): components call these, never stores.
// Per-command errors surface through the returned promise and render in place
// (deck diagnostics, join failures — design §11); lobby membership itself
// renders from lobby.state events, never from these calls.

import { parseDeckIdentities } from '../images/deck';
import type { ScryfallResolver } from '../images/scryfall';
import {
  chatSend, defaultContext, gameAction, gameAnswer, gameResync, tablePing, tableMove, tableTidy,
  lobbyCreate, lobbyDeck, lobbyJoin, lobbyReady, lobbyStart,
} from '../protocol/commands';
import { STOP_STEPS, type AnswerValue, type GameActionValue, type Id, type PingTarget, type Prompt, type StopStep } from '../protocol/protocol';
import { isPlainPriority } from '../state/autopass';
import { promptControls } from '../state/prompt-controls';
import { floatAllSources, quickTapSources } from '../state/quicktap';
import type { Stores } from '../stores';
import { freshControls, isFullControl, type ControlsState } from '../stores/controls';
import { freshGame } from '../stores/game';
import { dismissNotice as dismissNoticeIn, pushNotice } from '../stores/notices';
import { persistSettings, type SettingsState } from '../stores/settings';
import { emptyScratch, isSkippedAsk, promptKey } from '../stores/prompt';
import { noScenario } from '../stores/scenario';
import { KEYS, type KV } from '../stores/storage';
import type { CommandReply } from './pending';
import type { SocketManager } from './socket';

export class CommandError extends Error {
  constructor(public readonly code: string, message: string) {
    super(message);
  }
}

function unwrap(reply: CommandReply): void {
  if (reply.t === 'error') throw new CommandError(reply.code, reply.message);
}

export type Actions = ReturnType<typeof createActions>;

export interface ActionsOpts {
  /** C5 image warm-up: deck identities are queued here on submit (design §9).
   *  Optional so headless tests and the replay tier need no resolver. */
  scryfall?: Pick<ScryfallResolver, 'resolve'>;
}

export function createActions(
  stores: Stores,
  manager: SocketManager,
  kv: KV,
  opts: ActionsOpts = {},
) {
  const ctx = defaultContext();

  function requireName(): string {
    const name = stores.session.getState().name.trim();
    if (!name) throw new CommandError('LOBBY_STATE', 'pick a display name first');
    return name;
  }

  /** The lobby code arrives via the lobby.state broadcast after create (§5). */
  function waitForLobbyCode(previous: string | undefined, timeoutMs = 5000): Promise<string> {
    const current = stores.lobby.getState().state?.code;
    if (current !== undefined && current !== previous) return Promise.resolve(current);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        unsub();
        reject(new Error('lobby created but no lobby.state arrived'));
      }, timeoutMs);
      const unsub = stores.lobby.subscribe(s => {
        const code = s.state?.code;
        if (code !== undefined && code !== previous) {
          clearTimeout(timer);
          unsub();
          resolve(code);
        }
      });
    });
  }

  // Design §7: every UI binding passes the promptId it rendered with; a click
  // that lands after a supersede is dropped here (and would be fenced
  // server-side as PROMPT_STALE anyway — swallowed silently either way).
  // Submitting sets `inflight`; it stays set until game.promptDone or the
  // superseding prompt clears it in route — only an error that leaves the same
  // prompt pending (INVALID_ANSWER, timeout) re-enables the dock here.
  async function answerPrompt(promptId: number, answer: AnswerValue): Promise<void> {
    const { pending, inflight } = stores.prompt.getState();
    const gameId = stores.game.getState().state?.gameId;
    if (pending === undefined || pending.promptId !== promptId || inflight || gameId === undefined) return;
    stores.prompt.setState({
      inflight: true,
      lastAnswer: answer,   // the §5.6 rescind detector tells a server rescind from our own Cancel
      // the acted-on object gets the spinner badge (§7)
      ...(answer.type === 'object' ? { actedOn: answer.objectId } : {}),
    });

    const clearInflightIfStillPending = () => {
      if (stores.prompt.getState().pending?.promptId === promptId) {
        stores.prompt.setState({ inflight: false });
      }
    };
    try {
      const reply = await manager.send(gameAnswer(ctx, { gameId, promptId, answer }));
      if (reply.t === 'error') {
        if (reply.code !== 'PROMPT_STALE') console.warn('[answer]', reply.code, reply.message);
        clearInflightIfStillPending();
      }
    } catch (e) {
      console.warn('[answer]', e);
      clearInflightIfStillPending();
    }
  }

  /** §9 game.action sender (no prompt required). State-reflected effects
   *  (me.skip) render from the server echo, never from the call. A skip marks
   *  the pending ask, before it goes out, as one XMage is about to drop. */
  async function sendGameAction(action: GameActionValue): Promise<void> {
    const gameId = stores.game.getState().state?.gameId;
    if (gameId === undefined) return;
    const { pending } = stores.prompt.getState();
    if (action.kind === 'skip' && action.mode !== 'cancel' && pending !== undefined) {
      stores.prompt.setState({ skippedAsk: promptKey(pending) });
    }
    unwrap(await manager.send(gameAction(ctx, { gameId, action })));
  }

  /** autoMana has no state echo (§9) — the game store holds the
   *  ack-confirmed last value instead (server default ON). */
  async function setAutoMana(enabled: boolean): Promise<void> {
    await sendGameAction({ kind: 'autoMana', enabled });
    stores.game.setState({ autoMana: enabled });
  }

  /** Change one setting and persist the lot. Auto Tap also reaches a live game. */
  function setSetting<K extends keyof SettingsState>(key: K, value: SettingsState[K]): void {
    stores.settings.setState({ [key]: value } as Pick<SettingsState, K>);
    persistSettings(kv, stores.settings.getState());
    if (key === 'autoTap') {
      void setAutoMana(value as boolean).catch(e => console.warn('[autoMana]', e));
    }
  }

  /** Queue mana taps against the pending priority ask, if there is one to answer. */
  function queueTaps(sources: (p: Prompt) => Id[]): void {
    const prompt = stores.prompt.getState();
    const { pending, inflight } = prompt;
    if (pending === undefined || !isPlainPriority(pending) || inflight || isSkippedAsk(prompt)) return;
    stores.controls.setState({ tapQueue: sources(pending) });
  }

  /** chooseTargets scratch: toggle a candidate in/out, capped at `max`.
   *  Local (also reachable via the returned actions) so pointTarget composes it. */
  function toggleTarget(promptId: number, id: Id): void {
    const { pending, inflight, selected } = stores.prompt.getState();
    if (pending?.kind !== 'chooseTargets' || pending.promptId !== promptId || inflight) return;
    if (!pending.candidates.includes(id)) return;
    if (selected.includes(id)) {
      stores.prompt.setState({ selected: selected.filter(s => s !== id) });
    } else if (selected.length < pending.max) {
      stores.prompt.setState({ selected: [...selected, id] });
    }
  }

  /** lobby.create seats nobody (the host learns the code from lobby.state,
   *  then takes a seat like everyone else) — so create chains into join. */
  async function createLobbyFlow(lobbyName?: string): Promise<string> {
    const name = requireName();
    const before = stores.lobby.getState().state?.code;
    unwrap(await manager.send(lobbyCreate(ctx, lobbyName !== undefined ? { name: lobbyName } : {})));
    const code = await waitForLobbyCode(before);
    unwrap(await manager.send(lobbyJoin(ctx, { code, displayName: name })));
    return code;
  }

  /** Scenario harness (protocol §5 "Scenario lobbies"): ask the bridge for a game
   *  on a scripted board. A scenario lobby has no deck or ready phase — the host's
   *  join starts it — so this is create + join and nothing else. The bridge then
   *  sends nothing until scenario.ready, which route() records. A refusal (not
   *  enabled, unknown name, a bad file, no test-mode server) lands in the scenario
   *  store so the shell can say why, rather than leaving a blank setup screen. */
  async function startScenarioFlow(scenario: string): Promise<void> {
    stores.scenario.setState({ name: scenario, ready: false, problems: [], error: undefined });
    // a scenario session needs no sign-in step; the name only labels the hero seat
    const displayName = stores.session.getState().name.trim() || 'Hero';
    try {
      const before = stores.lobby.getState().state?.code;
      unwrap(await manager.send(lobbyCreate(ctx, { scenario })));
      const code = await waitForLobbyCode(before);
      unwrap(await manager.send(lobbyJoin(ctx, { code, displayName })));
    } catch (e) {
      stores.scenario.setState({ error: e instanceof Error ? e.message : String(e) });
    }
  }

  /** The `?scenario=<name>` deep link: a page opened that way always starts that
   *  scenario afresh, so a stored resume anchor (the previous load's game) is
   *  dropped before the first hello, and the scenario starts on the first `ready`
   *  only — a reconnect later resumes the running game like any other. Call
   *  before manager.connect(). */
  function openScenarioOnConnect(scenario: string): void {
    stores.session.setState({ resume: undefined });
    kv.remove(KEYS.resume);
    stores.scenario.setState({ name: scenario, ready: false, problems: [], error: undefined });
    let started = false;
    const start = (status: string): void => {
      if (started || status !== 'ready') return;
      started = true;
      unsub();
      void startScenarioFlow(scenario);
    };
    const unsub = stores.connection.subscribe(s => start(s.status));
    start(stores.connection.getState().status);
  }

  /** Submit the deck, then warm the image cache from its identities (C5,
   *  design §9): ~90 unique printings at pile priority during lobby idle, so
   *  the first turns are not a slideshow on a cold cache. Fire-and-forget —
   *  the resolver queues internally and a warm failure is cosmetic. */
  async function submitDeckFlow(): Promise<void> {
    const content = stores.session.getState().deckText;
    // 'auto' always: the bridge sniffs .dck / .moxfield / .mtgo and echoes what
    // it concluded in lobby.state's deck.format (protocol §5), so a misdetection
    // is visible in the seat row before anyone readies.
    unwrap(await manager.send(lobbyDeck(ctx, { format: 'auto', content })));
    if (opts.scryfall !== undefined && content.trim() !== '') {
      // Warm-up is strictly optional (design §9): the server already acked the deck,
      // so a throw from resolve() must never look like a submit failure (it's cosmetic).
      try {
        for (const card of parseDeckIdentities(content)) opts.scryfall.resolve(card, 2);
      } catch {
        // swallow — cache warm is a best-effort optimization, never a contract
      }
    }
  }

  /** Reset the game-scoped stores. keepLobby: the rematch flows have already
   *  landed a fresh lobby.state in the store — dropping it would blank the
   *  screen the user is walking into. */
  function resetGameStores(opts: { keepLobby: boolean }): void {
    stores.game.setState(freshGame());
    stores.log.setState({ entries: [], unreadChat: 0 });
    stores.pings.setState({ pings: [], count: 0 });
    stores.spots.setState({ spots: {}, gameId: undefined, lastPlaced: undefined });
    stores.handOrder.setState({ order: [] });
    stores.controls.setState(freshControls());
    stores.prompt.setState({ pending: undefined, ...emptyScratch(), intent: undefined, lastAnswer: undefined, skippedAsk: undefined });
    if (!opts.keepLobby) stores.lobby.setState({ state: undefined });
    if (!opts.keepLobby) stores.scenario.setState(noScenario());
    // walking away deliberately — a later hello must not resume this game
    stores.session.setState({ resume: undefined });
    kv.remove(KEYS.resume);
  }

  return {
    answerPrompt,
    sendGameAction,
    startScenario: startScenarioFlow,
    openScenarioOnConnect,

    /** Keep my hand in this order for the rest of the game. Local: nothing is sent. */
    reorderHand(order: Id[]): void {
      stores.handOrder.setState({ order });
    },

    /** Skip menu (§7): the active toggle renders from me.skip — the server
     *  clears skips on its own, and skip:'stack' on an empty stack is a
     *  server no-op; state is the only truth. */
    async setSkip(mode: 'stack'|'endOfTurn'|'nextMain'|'myNextTurn'|'endStepBeforeMyTurn'|'cancel'): Promise<void> {
      await sendGameAction({ kind: 'skip', mode });
    },

    setAutoMana,
    setSetting,

    /** Add or remove one priority stop, on own or opponents' turns. */
    toggleStop(turn: 'mine' | 'theirs', step: StopStep): void {
      const { stops } = stores.settings.getState();
      const had = stops[turn].includes(step);
      const next = STOP_STEPS.filter(s => s === step ? !had : stops[turn].includes(s));
      setSetting('stops', { ...stops, [turn]: next });
    },

    /** Latch or hold Full Control. Turning it on drops whatever was passing or
     *  tapping on the player's behalf, including a server-side skip. */
    setFullControl(patch: Partial<Pick<ControlsState, 'fullControlLatched' | 'fullControlHeld'>>): void {
      const before = stores.controls.getState();
      const turnedOn = !isFullControl(before) && isFullControl({ ...before, ...patch });
      stores.controls.setState({
        ...patch,
        ...(turnedOn ? { passUntil: undefined, tapQueue: [] } : {}),
      });
      if (turnedOn && stores.game.getState().state?.me.skip !== undefined) {
        void sendGameAction({ kind: 'skip', mode: 'cancel' }).catch(e => console.warn('[skip]', e));
      }
    },

    /** Pass the pending priority ask and keep passing until an opponent does
     *  something the player can respond to (state/autopass.ts). While that is
     *  running, stop it instead. */
    passUntilResponse(): void {
      if (stores.controls.getState().passUntil !== undefined) {
        stores.controls.setState({ passUntil: undefined });
        return;
      }
      const prompt = stores.prompt.getState();
      const { pass } = promptControls(prompt);
      const { state } = stores.game.getState();
      if (prompt.pending === undefined || pass?.enabled !== true || state === undefined) return;
      if (isFullControl(stores.controls.getState()) || isSkippedAsk(prompt)) return;
      // Answer first: armed with the ask still open, the wiring would judge it
      // too, and a stop here would disarm what the player just asked for.
      void answerPrompt(prompt.pending.promptId, pass.answer);
      stores.controls.setState({ passUntil: { stackIds: state.stack.map(item => item.id) } });
    },

    /** Tap every source that needs no choice, one per priority ask
     *  (state/quicktap.ts sends them). */
    floatAllMana(): void {
      const { state } = stores.game.getState();
      if (state !== undefined) queueTaps(p => floatAllSources(state, p));
    },

    /** Tap the sources the player picked, the same way. */
    quickTap(picked: Id[]): void {
      queueTaps(p => quickTapSources(p, picked));
    },

    /** Gated by GameState.rollbackTurnsAllowed (§6) — the UI hides this
     *  entirely when false (any AI-filled table). */
    async requestRollback(turns: number): Promise<void> {
      await sendGameAction({ kind: 'requestRollback', turns });
    },

    async resetTriggerOrder(): Promise<void> {
      await sendGameAction({ kind: 'triggerOrder', mode: 'reset' });
    },

    setDisplayName(name: string): void {
      stores.session.setState({ name });
      kv.set(KEYS.name, name);
    },

    setDeckText(text: string): void {
      stores.session.setState({ deckText: text });
      kv.set(KEYS.deck, text);
    },

    createLobby: createLobbyFlow,

    async joinLobby(code: string): Promise<void> {
      const name = requireName();
      unwrap(await manager.send(lobbyJoin(ctx, { code: code.trim().toUpperCase(), displayName: name })));
    },

    /** Submit the session's deck text. Resolves on ack — the parse verdict
     *  (valid/cards/commander/problems) arrives on the next lobby.state. */
    submitDeck: submitDeckFlow,

    async setReady(ready: boolean): Promise<void> {
      unwrap(await manager.send(lobbyReady(ctx, { ready })));
    },

    async startGame(fillAI: boolean): Promise<void> {
      unwrap(await manager.send(lobbyStart(ctx, fillAI ? { fillAI } : {})));
    },

    toggleTarget,

    /** A pointer-to-target release landed on `targetId` (prompts-on-the-table
     *  §4.2/§4.3). If a matching chooseTargets is already pending, this IS the
     *  target click (one-click answer for a single pick, scratch toggle for a
     *  multi); otherwise the id is buffered as the pending intent, consumed or
     *  dropped by the next prompt to arrive (state/intent.ts). */
    pointTarget(targetId: Id): void {
      const { pending, inflight } = stores.prompt.getState();
      if (pending?.kind === 'chooseTargets' && !inflight && pending.candidates.includes(targetId)) {
        if (pending.max === 1) void answerPrompt(pending.promptId, { type: 'object', objectId: targetId });
        else toggleTarget(pending.promptId, targetId);
        return;
      }
      stores.prompt.setState({ intent: { targetId } });
    },

    /** payMana source click: one round trip; records the no-progress probe (§7). */
    async clickManaSource(promptId: number, sourceId: Id): Promise<void> {
      const { pending, inflight } = stores.prompt.getState();
      if (pending?.kind !== 'payMana' || pending.promptId !== promptId || inflight) return;
      stores.prompt.setState({ manaProbe: { sourceId, remaining: pending.remaining } });
      await answerPrompt(promptId, { type: 'object', objectId: sourceId });
    },

    /** Concede (§9, no prompt required). The UI gates this behind type-to-confirm. */
    async concede(): Promise<void> {
      await sendGameAction({ kind: 'concede' });
    },

    /** Walk away from a (usually finished) game back to home. Pure local
     *  reset — the session and socket stay up. */
    leaveGame(): void {
      resetGameStores({ keepLobby: false });
    },

    /** Chat input (§8): posts chat.send, renders only the game.log echo.
     *  Client-enforced ≤500 chars after trim (protocol §10). */
    async sendChat(text: string): Promise<void> {
      const gameId = stores.game.getState().state?.gameId;
      const trimmed = text.trim();
      if (gameId === undefined || trimmed === '') return;
      unwrap(await manager.send(chatSend(ctx, { gameId, text: trimmed.slice(0, 500) })));
    },

    /** Ping a card or a table point: posts table.ping, renders only the
     *  table.pinged echo (protocol §10.1; over the rate limit there is none). */
    async ping(target: PingTarget): Promise<void> {
      const gameId = stores.game.getState().state?.gameId;
      if (gameId === undefined) return;
      unwrap(await manager.send(tablePing(ctx, { gameId, target })));
    },

    /** Move one of my battlefield cards (protocol §10.2): posts table.move; the
     *  card's spot changes only through the table.placed echo. `final` is false
     *  while the drag is still going. */
    async moveCard(card: Id, u: number, v: number, final: boolean): Promise<void> {
      const gameId = stores.game.getState().state?.gameId;
      if (gameId === undefined) return;
      unwrap(await manager.send(tableMove(ctx, { gameId, card, u, v, final })));
    },

    /** Lay my cards out on the default grid again (§10.2); echo-only too. */
    async tidy(): Promise<void> {
      const gameId = stores.game.getState().state?.gameId;
      if (gameId === undefined) return;
      unwrap(await manager.send(tableTidy(ctx, { gameId })));
    },

    /** The chat tab is watching — clear the unread badge (§8). */
    markChatRead(): void {
      if (stores.log.getState().unreadChat !== 0) stores.log.setState({ unreadChat: 0 });
    },

    dismissNotice(id: number): void {
      dismissNoticeIn(stores.notices, id);
    },

    /** Home's "Return to game" (§10): with a live anchor and a ready session,
     *  a resync lands the keyframe that re-opens the game screen; otherwise
     *  reconnect (hello carries the anchor). A dead game drops the anchor so
     *  the affordance doesn't dangle. */
    async returnToGame(): Promise<void> {
      const gameId = stores.session.getState().resume?.gameId;
      if (gameId === undefined) return;
      if (stores.connection.getState().status !== 'ready') {
        manager.connect();
        return;
      }
      try {
        unwrap(await manager.send(gameResync(ctx, { gameId })));
      } catch (e) {
        stores.session.setState({ resume: undefined });
        kv.remove(KEYS.resume);
        throw e;
      }
    },

    /** Rematch, host side (§10 — pure client convention, zero protocol
     *  surface): create + join a fresh lobby, post "Rematch → CODE" into the
     *  still-open game chat, then land in the new lobby with the persisted
     *  deck re-submitted. */
    async rematch(): Promise<string> {
      const gameId = stores.game.getState().state?.gameId;
      const code = await createLobbyFlow();
      if (gameId !== undefined) {
        // Best-effort — past teardown grace the chat is gone but the lobby is
        // not. A failure must be visible, not swallowed: nobody else learns the
        // code, so the host has to read it out. (The silent version cost a
        // 1.8 h live run on 2026-07-18.)
        const announced = await manager
          .send(chatSend(ctx, { gameId, text: `Rematch → ${code}` }))
          .then(r => r.t === 'ack')
          .catch(() => false);
        if (!announced) {
          pushNotice(stores.notices, 'error',
            `Couldn't post the rematch invite to chat — share the code yourself: ${code}`);
        }
      }
      resetGameStores({ keepLobby: true });
      await submitDeckFlow().catch(() => {});   // deck problems re-render in the lobby
      return code;
    },

    /** Rematch, guest side (§10): from the pattern-matched chat line when one
     *  arrived, otherwise from the code typed into the banner (post-game chat
     *  does not relay on 1.4.60 — see RematchControls). */
    async joinRematch(code: string): Promise<void> {
      const name = requireName();
      const before = stores.lobby.getState().state?.code;
      unwrap(await manager.send(lobbyJoin(ctx, { code: code.trim().toUpperCase(), displayName: name })));
      await waitForLobbyCode(before);
      resetGameStores({ keepLobby: true });
      await submitDeckFlow().catch(() => {});
    },

    /** Debug toggle (§6/§12); takes effect on the next connect's hello. */
    toggleKeyframesMode(): void {
      setSetting('keyframesMode', !stores.settings.getState().keyframesMode);
    },
  };
}
