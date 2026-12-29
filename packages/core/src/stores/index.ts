// Store set (design §4): every piece of mutable state has exactly one owning
// store, and only the protocol layer (net/) writes it. React components read via
// selectors and call actions; they never mutate stores.
//
// createStores() is a factory so tests, replay, and multi-client live checks can
// run isolated client stacks; the app's singletons live in src/app.ts.

import { createConnectionStore } from './connection';
import { createControlsStore } from './controls';
import { createGameStore } from './game';
import { createHandOrderStore } from './hand-order';
import { createLobbyStore } from './lobby';
import { createLogStore } from './log';
import { createNoticesStore } from './notices';
import { createPingsStore } from './pings';
import { createPromptStore } from './prompt';
import { createScenarioStore } from './scenario';
import { createSessionStore } from './session';
import { createSettingsStore } from './settings';
import { createSpotsStore } from './spots';
import type { KV } from './storage';

export type { ConnectionState, SocketStatus } from './connection';
export type { ControlsState } from './controls';
export type { GameStoreState, SyncCounters } from './game';
export type { HandOrderState } from './hand-order';
export type { LobbyStoreState } from './lobby';
export type { LogStoreState } from './log';
export type { Notice, NoticesState } from './notices';
export type { Ping, PingsState } from './pings';
export type { PromptStoreState } from './prompt';
export type { ScenarioState } from './scenario';
export type { ResumeAnchor, SessionState } from './session';
export type { SettingsState } from './settings';
export type { LastPlaced, Spot, SpotsState } from './spots';

export interface Stores {
  connection: ReturnType<typeof createConnectionStore>;
  session: ReturnType<typeof createSessionStore>;
  lobby: ReturnType<typeof createLobbyStore>;
  game: ReturnType<typeof createGameStore>;
  prompt: ReturnType<typeof createPromptStore>;
  log: ReturnType<typeof createLogStore>;
  pings: ReturnType<typeof createPingsStore>;
  spots: ReturnType<typeof createSpotsStore>;
  handOrder: ReturnType<typeof createHandOrderStore>;
  notices: ReturnType<typeof createNoticesStore>;
  settings: ReturnType<typeof createSettingsStore>;
  controls: ReturnType<typeof createControlsStore>;
  scenario: ReturnType<typeof createScenarioStore>;
}

export function createStores(kv: KV): Stores {
  return {
    connection: createConnectionStore(),
    session: createSessionStore(kv),
    lobby: createLobbyStore(),
    game: createGameStore(),
    prompt: createPromptStore(),
    log: createLogStore(),
    pings: createPingsStore(),
    spots: createSpotsStore(),
    handOrder: createHandOrderStore(),
    notices: createNoticesStore(),
    settings: createSettingsStore(kv),
    controls: createControlsStore(),
    scenario: createScenarioStore(),
  };
}
