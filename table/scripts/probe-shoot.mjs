#!/usr/bin/env node
// TEMPORARY (E4a task 1): drives the 3D test table (src/render/world3d/probe.ts) in
// headless Chromium. Shoots it to e2e/artifacts/e4a-probe-*.png, checks that a click
// on a pile picks its top card, and reports frame times. Exits 1 on a failed check.
//
//   node scripts/probe-shoot.mjs          # software WebGL, as `npm run shoot`
//   node scripts/probe-shoot.mjs --gpu    # this machine's GPU, for real frame times
//
// Like shoot.mjs, it uses a dev server already on :5273 or starts its own.

import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TABLE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(TABLE_ROOT, '../e2e/artifacts');
const ORIGIN = 'http://localhost:5273';
const GPU = process.argv.includes('--gpu');
const PREFIX = GPU ? 'e4a-probe-gpu' : 'e4a-probe';

let vite;
if (!await fetch(ORIGIN).then(r => r.ok, () => false)) {
  const { createServer } = await import('vite');
  vite = await createServer({ root: TABLE_ROOT, configFile: resolve(TABLE_ROOT, 'vite.config.ts'), logLevel: 'warn', server: { strictPort: true } });
  await vite.listen();
}

const browser = await chromium.launch(GPU
  ? { headless: true, channel: 'chromium', args: ['--use-angle=gl', '--enable-gpu', '--ignore-gpu-blocklist'] }
  : { headless: true, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--no-sandbox'] });

let failed = 0;
const check = (name, actual, expected) => {
  const ok = actual === expected;
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${actual}${ok ? '' : ` (expected ${expected})`}`);
};

try {
  await mkdir(OUT, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 });
  const errors = [];
  // The offline demo's own noise: no bridge to talk to, no gesture yet for the sound.
  // A failed load is noise only for the bridge's endpoint: a lost chunk or asset is not.
  const noise = m => /websocket|\/ws\b|not connected|AudioContext/i.test(m.text()) || /\/ws$/.test(m.location().url);
  page.on('console', m => {
    if (['error', 'warning'].includes(m.type()) && !noise(m)) errors.push(`${m.text()} ${m.location().url}`);
  });
  page.on('pageerror', e => errors.push(e.message));

  await page.goto(`${ORIGIN}/?renderer=3d&probe=1&demo`, { waitUntil: 'domcontentloaded' });
  // Two windows of frames, so shader compiling has left the readout.
  await page.waitForFunction(() => globalThis.__probe?.frameTimes().seen >= 240, null, { timeout: 120_000 });

  const { gpu, times } = await page.evaluate(() => ({ gpu: globalThis.__probe.gpu(), times: globalThis.__probe.frameTimes() }));
  console.log(`gpu: ${gpu}`);
  console.log(`frame: avg ${times.avg.toFixed(1)} ms, worst ${times.worst.toFixed(1)} ms (last 120)`);
  const shot = name => page.screenshot({ path: resolve(OUT, `${PREFIX}-${name}.png`) });
  await shot('table');

  const pick = async (key, dx = 0, dz = 0) => {
    const at = await page.evaluate(([k, x, z]) => globalThis.__probe.screenOf(k, x, z), [key, dx, dz]);
    await page.mouse.click(at.x, at.y);
    return page.evaluate(() => globalThis.__probe.picked);
  };
  // The bottom token's center lies under all thirty.
  check('30 stacked tokens', await pick('token-0'), 'token-29');
  await shot('tokens');
  // fan-0 .. fan-2 step right and toward the camera: fan-1's center is under all three.
  check('fan, where all three overlap', await pick('fan-1'), 'fan-2');
  await shot('fan');
  check('fan, middle card uncovered', await pick('fan-1', -0.4, -0.5), 'fan-1');
  check('fan, bottom card uncovered', await pick('fan-0', -0.5, 0), 'fan-0');
  check('60-card deck', await pick('deck-59'), 'deck-59');
  check('a far seat\'s card', await pick('seat2-10'), 'seat2-10');
  await shot('far-card');

  check('page errors', errors.length, 0);
  for (const e of errors.slice(0, 8)) console.log(`     ${e}`);
} finally {
  await browser.close();
  await vite?.close();
}
process.exit(failed === 0 ? 0 : 1);
