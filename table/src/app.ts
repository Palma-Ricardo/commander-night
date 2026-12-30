// Composition root for the table client: the @night/core stack (design §11) — one set
// of stores, socket manager, actions, image resolver — plus the Pixi renderer and a
// harness scene() that reads the live table's actors.

import { recorder } from '@night/core/dev/recorder';
import { parseScenarioQuery } from '@night/core/deeplink';
import { createCoreHarness, installHarness, sceneFromState } from '@night/core/harness';
import { createScryfallResolver } from '@night/core/images/scryfall';
import { createActions } from '@night/core/net/actions';
import { createSocketManager } from '@night/core/net/socket';
import { applyKeyframe } from '@night/core/state/apply';
import { wireAutoManaSolver } from '@night/core/state/automana';
import { wireAutoPass } from '@night/core/state/autopass';
import { wireAutoReplacement } from '@night/core/state/autoreplace';
import { wireAutoTriggerOrder } from '@night/core/state/autotrigger';
import { wirePrefsSync } from '@night/core/state/prefs';
import { wireTapQueue } from '@night/core/state/quicktap';
import { wireIntentBuffer } from '@night/core/state/intent';
import { wireNoLegalChoiceDetector, wireRescindDetector } from '@night/core/state/rescind';
import { createStores } from '@night/core/stores';
import { browserKV } from '@night/core/stores/storage';
import { demoKeyframe } from './fixtures/keyframe';
import { runJuiceDemo, seedAimDemo } from './fixtures/juice-demo';
import { startStore } from './chrome/start-store';
import { preload3d } from './render/world3d/load';
import { getActiveScene } from './scene/TableScene';

function bridgeUrl(): string {
  const configured = import.meta.env.VITE_BRIDGE_WS as string | undefined;
  if (configured) return configured;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  return `${proto}://${location.host}/ws`;
}

/** Dev, or a build explicitly flagged for the harness (`--mode harness`, which the
 *  deploy path never sets). Gates the `window.__night` handle and the §6
 *  keyframe-verify probe — the built-bundle tier exists to probe the real bundle's
 *  patch/keyframe conformance, and tying the probe to `DEV` alone left it off in
 *  exactly that tier (T5, 2026-07-24). */
const HARNESS = import.meta.env.DEV || import.meta.env.VITE_NIGHT_HARNESS === '1';

// The 3D table's chunks, asked for as early as can be; the scene awaits the same promise.
void preload3d();

export const appKV = browserKV();
export const appStores = createStores(appKV);
export const appManager = createSocketManager({
  stores: appStores,
  kv: appKV,
  recorder,
  url: bridgeUrl(),
  strictDecode: import.meta.env.DEV,
  devVerify: HARNESS,
});
export const appScryfall = createScryfallResolver({ kv: appKV });
export const appActions = createActions(appStores, appManager, appKV, { scryfall: appScryfall });

// Prompts-on-the-table T8 wiring: the §4.3 pending-intent consumer (a drag
// release recorded ahead of its follow-up ask answers it on arrival) and the
// §5.6b silent-cast-rescind detector (XMage 1.4.60 gives zero feedback when a
// post-announce step kills a cast — the client says so instead).
wireIntentBuffer(appStores.prompt, (pid, a) => void appActions.answerPrompt(pid, a));
wireRescindDetector(appStores);
wireNoLegalChoiceDetector(appStores);
// T10 §6: the auto-mana solver answers residual payMana asks while the toggle
// is on (the server's own auto-payment already ate the unambiguous ones).
// Source clicks go through clickManaSource so the no-progress probe sees them.
wireAutoManaSolver(appStores, {
  answerPrompt: (pid, a) => void appActions.answerPrompt(pid, a),
  clickManaSource: (pid, id) => void appActions.clickManaSource(pid, id),
});
// Turn controls: keep XMage told of this seat's stops and trigger ordering, and
// answer the asks the player's settings cover (replacement order, trigger
// order, Auto Pass, Pass Until Response).
wirePrefsSync(
  appStores,
  prefs => appActions.sendGameAction({ kind: 'prefs', ...prefs }),
  enabled => void appActions.setAutoMana(enabled).catch(err => console.warn('[autoMana]', err)),
);
wireAutoReplacement(appStores, (pid, a) => void appActions.answerPrompt(pid, a));
wireAutoTriggerOrder(appStores, (pid, a) => void appActions.answerPrompt(pid, a));
// Quick Tap and Float All Mana send their queued taps one priority ask at a time.
wireTapQueue(appStores, (pid, a) => void appActions.answerPrompt(pid, a));
wireAutoPass(appStores, (pid, a) => void appActions.answerPrompt(pid, a));

/** T0: seed the demo keyframe so there is a table to render with no bridge
 *  running (design §13 exit). A live keyframe from the bridge overwrites it. */
export function seedDemo(): void {
  applyKeyframe(demoKeyframe, { stores: appStores, requestResync: () => {}, devVerify: false });
}

export function bootApp(): void {
  // T3: the client is interactive — dial the bridge and start at Home. `?demo` still seeds the offline demo table (visual
  // dev + the headless boot smoke); a live keyframe overwrites it, and if no
  // bridge answers the demo simply stays on screen.
  if (typeof location !== 'undefined' && location.search.includes('demo')) {
    seedDemo();
    // `?demo=juice`: play the scripted §9 animation reel over the seeded table
    // (dev-only review loop — see fixtures/juice-demo.ts). A short delay lets the
    // first paint settle before the first beat animates.
    if (location.search.includes('juice')) setTimeout(() => runJuiceDemo(appStores), 900);
    // `?demo=aim`: park a targeting ask over the seeded table so the §7 affordance
    // glow has a review loop of its own (Issues.txt #2).
    if (location.search.includes('aim')) setTimeout(() => seedAimDemo(appStores), 600);
  }
  // `?scenario=<name>`: land on a scripted board (the scenario harness). The
  // bridge refuses unless it runs with scenarios enabled against a test-mode
  // XMage, so the link is inert anywhere else.
  const scenario = typeof location !== 'undefined' ? parseScenarioQuery(location.search) : null;
  if (scenario !== null) appActions.openScenarioOnConnect(scenario);
  appManager.connect();
}

// Semantic harness (§12). scene()
// reads the live Pixi actors; before the first frame it falls back to the
// state-derived scene so the handle is never empty.
if (HARNESS && typeof window !== 'undefined') {
  installHarness(
    window,
    createCoreHarness(appStores, appActions),
    {
      scene: () => getActiveScene()?.scene() ?? sceneFromState(appStores.game.getState().state),
      // §13's no-dead-end invariant over a canvas board: the ringed actors, read
      // from the live scene. Before the first layout there are no rings yet.
      highlights: () => getActiveScene()?.highlights() ?? [],
      get table() {
        if (startStore.getState().failed !== undefined) return 'failed';
        return getActiveScene() === null ? 'loading' : 'ready';
      },
    },
  );
}
