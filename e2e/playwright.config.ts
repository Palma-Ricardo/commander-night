// The live browser tier (design §12). Assumes XMage + the bridge are already
// running, plus the table client's server:
//
//   cd table && npm run dev              → NIGHT_CLIENT=table          (default)
//   cd table && npm run preview:harness  → NIGHT_CLIENT=table-preview
//
// From the repo root: `npm run e2e:table` (etc.) — see e2e/package.json.
import { defineConfig } from '@playwright/test';
import { BASE_URL, TARGET } from './target';

export default defineConfig({
  testDir: '.',
  // Scenario specs (scenarios/, `npm run e2e:scenarios`) need XMage in test mode,
  // which the shuffled-game specs' stack does not have: they run only when asked for.
  testIgnore: process.env['NIGHT_SCENARIOS'] === '1' ? [] : ['scenarios/**'],
  timeout: 240_000,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: BASE_URL },
  metadata: { target: TARGET },
});
