// Where the specs point: the table client's dev server, or its built bundle.
//
// From the repo root:
//   npm run e2e:table              →  the dev server                              (5273)
//   npm run e2e:table:preview      →  the built harness bundle behind `vite preview` (4273)
//
// NIGHT_BASE_URL overrides everything (a deployed host, a different port).
// NIGHT_RENDERER=3d runs the same specs against the 3D table (`?renderer=3d`).

import { fileURLToPath } from 'node:url';

export type Target = 'table' | 'table-preview';

const DEFAULT_URL: Record<Target, string> = {
  table: 'http://localhost:5273',
  'table-preview': 'http://localhost:4273',
};

export const TARGET = (process.env['NIGHT_CLIENT'] ?? 'table') as Target;

if (DEFAULT_URL[TARGET] === undefined) {
  throw new Error(`NIGHT_CLIENT must be one of ${Object.keys(DEFAULT_URL).join(', ')} — got ${TARGET}`);
}

export const BASE_URL = process.env['NIGHT_BASE_URL'] ?? DEFAULT_URL[TARGET];

/** Which table the specs run against. The pages ask for it in `useRenderer` (driver.ts). */
export const RENDERER = process.env['NIGHT_RENDERER'] ?? '2d';

if (RENDERER !== '2d' && RENDERER !== '3d') {
  throw new Error(`NIGHT_RENDERER must be 2d or 3d — got ${RENDERER}`);
}

/** The 3D table needs WebGL 2: Chromium's flags for it, as in table/scripts/shoot.mjs. */
export const WEBGL2 = [
  '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl',
];

/** Screenshot directory. Resolved from this file, not the cwd — the same specs are
 *  launched from the repo root (`npm run e2e:table`) and from `e2e/` (the workspace
 *  script), and a relative path quietly produced `e2e/e2e/artifacts/` from the latter. */
export const SHOTS = process.env['NIGHT_SHOT_DIR']
  ?? fileURLToPath(new URL('./artifacts/table', import.meta.url));
