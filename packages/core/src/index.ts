// @night/core — the view-independent client engine (table-client design §11): the
// table client composes its runtime from these pieces and only adds the *rendering*
// of the resolved state.

// Protocol wire types + codec + command builders
export * from './protocol/protocol';
export { decode, encode } from './protocol/codec';
export { defaultContext, hello, gameResync } from './protocol/commands';
export type { CommandContext } from './protocol/commands';

// Stores (design §4): factories + state types
export { createStores } from './stores';
export type {
  Stores,
  ConnectionState,
  ControlsState,
  SocketStatus,
  GameStoreState,
  SyncCounters,
  HandOrderState,
  LobbyStoreState,
  LogStoreState,
  Notice,
  NoticesState,
  Ping,
  PingsState,
  PromptStoreState,
  ResumeAnchor,
  SessionState,
  SettingsState,
  LastPlaced,
  Spot,
  SpotsState,
} from './stores';
export { freshGame } from './stores/game';
export { createPingsStore } from './stores/pings';
export { createSpotsStore } from './stores/spots';
export { createHandOrderStore } from './stores/hand-order';
export { freshControls, isFullControl } from './stores/controls';
export { DEFAULT_SETTINGS } from './stores/settings';
export { browserKV, memoryKV, KEYS } from './stores/storage';
export type { KV } from './stores/storage';

// Net: socket FSM + action builders
export { createSocketManager } from './net/socket';
export type { SocketManager, SocketManagerOpts } from './net/socket';
export { createActions } from './net/actions';

// State application (keyframe / patch)
export { applyKeyframe, applyStatePatch } from './state/apply';

// Your hand's own order
export { moveInOrder, orderHand } from './state/hand-order';

// Seat colors (§6.3)
export { SEAT_COLORS, seatColor, seatColorNumber } from './state/seat-colors';

// What the card details panel says about an object
export { cardDetails } from './state/card-details';
export type { DetailLine } from './state/card-details';
export { counterNote } from './state/counter-notes';

// Sound cues for a batch of game events
export { soundCues } from './state/sound-cues';
export type { SoundCue } from './state/sound-cues';

// Seat preferences (priority stops, trigger auto-order)
export { effectivePrefs, wirePrefsSync } from './state/prefs';
export type { SeatPrefs } from './state/prefs';

// Ordering triggered abilities for a seat that asked for it
export { wireAutoTriggerOrder } from './state/autotrigger';

// Image resolution (shared Scryfall layer, §11)
export { createScryfallResolver } from './images/scryfall';
export type { ScryfallResolver, CardIdentity } from './images/scryfall';
export { parseDeckIdentities } from './images/deck';

// Dev/replay infrastructure
export { Recorder } from './dev/recorder';
export type { TraceEntry, TraceDirection } from './dev/recorder';

// Deep-link (invite) helpers
export { parseJoinHash, inviteUrl } from './deeplink';

// Semantic test harness (§12) — the shared `window.__night` contract
export { createCoreHarness, installHarness, sceneFromState } from './harness';
export type { NightHarness, NightSnapshot, NightScene, SceneActor, SceneArrow, ScenePlacard } from './harness';
