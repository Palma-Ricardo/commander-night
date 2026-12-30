// The live browser tier (design §12). Assumes XMage + the bridge are already
// running, plus the table client's server:
//
//   cd table && npm run dev              → NIGHT_CLIENT=table          (default)
//   cd table && npm run preview:harness  → NIGHT_CLIENT=table-preview
//
// From the repo root: `npm run e2e:table` (etc.) — see e2e/package.json.
import { defineConfig } from '@playwright/test';
import { BASE_URL, RENDERER, TARGET, WEBGL2 } from './target';

export default defineConfig({
  testDir: '.',
  // Scenario specs (scenarios/ and parity/, `npm run e2e:scenarios`) need XMage in test mode,
  // which the shuffled-game specs' stack does not have: they run only when asked for.
  // The free camera is on the 3D table only, so its spec is not part of a 2D run at all.
  testIgnore: [
    ...(process.env['NIGHT_SCENARIOS'] === '1' ? [] : ['scenarios/**', 'parity/**']),
    ...(RENDERER === '3d' ? [] : ['scenarios/free-camera.spec.ts']),
  ],
  timeout: 240_000,
  workers: 1,
  reporter: [['list']],
  use: { baseURL: BASE_URL, ...(RENDERER === '3d' && { launchOptions: { args: WEBGL2 } }) },
  metadata: { target: TARGET },
});
