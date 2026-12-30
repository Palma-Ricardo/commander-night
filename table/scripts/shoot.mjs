#!/usr/bin/env node
// Table-client screenshot harness — a permanent dev fixture (design T4 is
// "reviewed at the table, not by assertion", and the dev browser can't take the
// inspector extension, so this is how we look at the felt). It renders the live
// Pixi table headless via Playwright over swiftshader WebGL and writes PNGs.
//
//   npm run shoot                                  # ?demo table, 1600x900 → shots/table-1600x900.png
//   npm run shoot -- --size 2560x1440,1280x720     # several viewports at once
//   npm run shoot -- --out shots/artbox.png --label artbox
//   npm run shoot -- --url http://localhost:5273/?demo
//   npm run shoot -- --scenario creature-type-choice   # a scripted live board (needs `npm run scenario:up`)
//   npm run shoot -- --renderer 3d                 # the 3D table (or 2d, the default)
//   npm run shoot -- --renderer 3d --pose 1258,1400,2300,0,-45   # ...seen from x,y,z, turned
//                                                  # by yaw,pitch in degrees (camera/pose.ts)
//
// If nothing is already serving the URL's port, a vite dev server is started for
// the shot and torn down after; if a dev server is already up, it is reused. The
// script waits until the harness scene has real actors before shooting, then a
// short settle for textures/animation and until the board is at rest (nothing moves and
// the 3D table's text is sharp), and prints actor count + camera framing. It fails when
// the board does not come to rest.

import { chromium } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const TABLE_ROOT = resolve(HERE, '..');

function parseArgs(argv) {
  const a = { url: 'http://localhost:5273/?demo', out: null, sizes: ['1600x900'], label: '', settle: 1200, waitActors: true, seat: null, scenario: null, renderer: null, pose: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1];
    if (k === '--url') { a.url = v; i++; }
    else if (k === '--out') { a.out = v; i++; }
    else if (k === '--size') { a.sizes = v.split(',').map(s => s.trim()).filter(Boolean); i++; }
    else if (k === '--label') { a.label = v; i++; }
    else if (k === '--settle') { a.settle = Number(v); i++; }
    else if (k === '--seat') { a.seat = Number(v); i++; }   // focus a seat (0=you..3) before shooting
    else if (k === '--scenario') { a.scenario = v; i++; }   // scenarios/<name>.yaml, via the live stack
    else if (k === '--renderer') { a.renderer = v; i++; }   // 2d (what the page does anyway) or 3d
    else if (k === '--pose') { a.pose = v.split(',').map(Number); i++; }   // x,y,z,yaw,pitch; 3d only
    else if (k === '--no-wait') { a.waitActors = false; }
    else if (k === '--help' || k === '-h') { a.help = true; }
  }
  return a;
}

const args = parseArgs(process.argv.slice(2));
if (args.scenario) {
  // The scenario harness (docs/plans/2026-12-12-scenario-harness.md): the board is
  // built live by the bridge, so the wait is on scenario.ready, not on actors.
  args.url = `http://localhost:5273/?scenario=${encodeURIComponent(args.scenario)}`;
  args.label ||= args.scenario;
}
if (args.renderer !== null) {
  if (!['2d', '3d'].includes(args.renderer)) { console.error(`[shoot] --renderer is 2d or 3d, not ${args.renderer}`); process.exit(1); }
  // Appended by hand: URL.searchParams would rewrite a bare `?demo` as `?demo=`.
  if (args.renderer === '3d') args.url += `${args.url.includes('?') ? '&' : '?'}renderer=3d`;
}
if (args.pose !== null && (args.renderer !== '3d' || args.pose.length !== 5 || !args.pose.every(Number.isFinite))) {
  console.error('[shoot] --pose is x,y,z,yaw,pitch (table units and degrees), with --renderer 3d');
  process.exit(1);
}
if (args.help) {
  console.log('usage: npm run shoot -- [--url U] [--size WxH[,WxH...]] [--out path.png] [--label name] [--settle ms] [--no-wait] [--scenario name] [--renderer 2d|3d] [--pose x,y,z,yaw,pitch]');
  process.exit(0);
}

// Slow frames, without a GPU, make the text take longer.
const REST_MS = 30_000;
/** Polls in a row, 50 ms apart, that have to find the board quiet and unchanged: card
 *  art that arrives stirs it for a moment. */
const REST_POLLS = 10;

/** As e2e/driver.ts's boardAtRest. Asks again and again from here: `waitForFunction` takes
 *  the promise of an async predicate for a yes. */
async function atRest(page) {
  const deadline = Date.now() + REST_MS;
  let quiet = 0, before = null, busy = '';
  while (quiet < REST_POLLS) {
    if (Date.now() > deadline) {
      sawError = true;
      console.error(`[shoot]   the board did not come to rest in ${REST_MS / 1000} s (${busy}): this shot is not to be trusted`);
      return;
    }
    const now = await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      const { actors, camera, animating } = globalThis.__night.scene();
      return {
        animating, moving: actors.filter(a => a.animating).map(a => a.key),
        look: JSON.stringify([camera, actors.map(a => [a.key, a.x, a.y, a.screen])]),
      };
    });
    const same = now.look === before;
    if (now.animating || !same) {
      busy = [
        now.animating && `scene().animating, ${now.moving.length > 0 ? `cards ${now.moving.join(', ')}` : 'no card: the director or the 3D text'}`,
        !same && 'the camera or the cards moved',
      ].filter(Boolean).join('; ');
    }
    quiet = now.animating || !same ? 0 : quiet + 1;
    before = now.look;
    await page.waitForTimeout(50);
  }
}

const originOf = u => { const x = new URL(u); return `${x.protocol}//${x.host}`; };

async function reachable(u) {
  try { const r = await fetch(originOf(u), { method: 'GET' }); return r.status < 500; }
  catch { return false; }
}

// ── ensure something is serving the URL ──────────────────────────────────────
let viteServer = null;
if (await reachable(args.url)) {
  console.log(`[shoot] reusing server at ${originOf(args.url)}`);
} else {
  const { createServer } = await import('vite');
  viteServer = await createServer({ root: TABLE_ROOT, configFile: resolve(TABLE_ROOT, 'vite.config.ts'), logLevel: 'warn' });
  await viteServer.listen();
  const port = viteServer.config.server.port ?? 5273;
  const u = new URL(args.url);
  u.host = `localhost:${port}`;
  args.url = u.toString();
  console.log(`[shoot] started dev server on :${port}`);
}

// ── render ───────────────────────────────────────────────────────────────────
const browser = await chromium.launch({
  headless: true,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--no-sandbox'],
});

await mkdir(resolve(TABLE_ROOT, 'shots'), { recursive: true });

function outPath(size) {
  if (args.out && args.sizes.length === 1) return resolve(TABLE_ROOT, args.out);
  const stem = (args.out ? args.out.replace(/\.png$/i, '') : `shots/${args.label || 'table'}`);
  return resolve(TABLE_ROOT, `${stem}-${size}.png`);
}

// Expected noise on the offline demo: ws-to-a-missing-bridge, and the Scryfall
// resolver's ladder-walk (a card whose set/number 404s falls through to the next
// lookup URL — a normal miss, not a render fault). Real art faults show visually.
const isNoise = t => /websocket|ws:\/\/|\/ws\b|econnrefused|failed to connect|failed to load resource|status of (404|429)|\[scryfall\]/i.test(t);

let sawError = false;
for (const size of args.sizes) {
  const [w, h] = size.split('x').map(Number);
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  const errs = [];
  page.on('console', m => { if (m.type() === 'error' && !isNoise(m.text())) errs.push(m.text()); });
  page.on('pageerror', e => { if (!isNoise(e.message)) errs.push('pageerror: ' + e.message); });

  await page.goto(args.url, { waitUntil: 'domcontentloaded' });
  if (args.scenario) {
    // ready + a painted board; a refusal (no test-mode XMage, unknown name) ends the run
    const state = await page.waitForFunction(() => {
      const s = globalThis.__night?.snapshot?.().scenario;
      if (s?.error) return { error: s.error };
      const painted = (globalThis.__night?.scene?.().actors?.length ?? 0) > 0;
      return s?.ready && painted ? { problems: s.problems } : false;
    }, null, { timeout: 60000 }).then(h => h.jsonValue()).catch(() => ({ error: 'not ready after 60 s — is the stack up? (npm run scenario:up)' }));
    if (state.error) {
      console.error(`[shoot] scenario ${args.scenario}: ${state.error}`);
      await browser.close();
      if (viteServer) await viteServer.close();
      process.exit(1);
    }
    if (state.problems.length) { sawError = true; console.warn(`[shoot]   scenario problems:\n   - ${state.problems.join('\n   - ')}`); }
  } else if (args.waitActors) {
    await page.waitForFunction(() => (globalThis.__night?.scene?.().actors?.length ?? 0) > 0, null, { timeout: 20000 })
      .catch(() => console.warn('[shoot] timed out waiting for actors — shooting anyway'));
  }
  await page.waitForTimeout(args.settle);

  // Optionally drive the camera to a seat (the 1–4 shortcut → scene.focusSeat),
  // so seat framings can be reviewed headless. Demo is a single static keyframe,
  // so follow never fires on its own — this is the only way to see a seat view.
  if (args.seat !== null && args.seat >= 0 && args.seat <= 3) {
    await page.keyboard.press(`Digit${args.seat + 1}`);   // the shortcuts go by the physical key
  }

  try {
    if (args.pose !== null) {
      await page.evaluate(([x, y, z, yaw, pitch]) => {
        const rad = Math.PI / 180;
        globalThis.__night.scene().setPose({ eye: { x, y, z }, yaw: yaw * rad, pitch: pitch * rad, fovY: 50 * rad });
      }, args.pose);
    }
    if (args.waitActors) await atRest(page);
  } catch (err) {
    // No scene on the page, say. The shot and the page's own errors tell more.
    sawError = true;
    console.error(`[shoot]   could not aim the camera or wait for rest, shooting anyway: ${err.message.split('\n')[0]}`);
  }

  const info = await page.evaluate(() => {
    const s = globalThis.__night?.scene?.();
    return { actors: s?.actors?.length ?? 0, renderer: globalThis.__night?.renderer, camera: s?.camera ?? null, animating: s?.animating ?? null };
  });
  const p = outPath(size);
  await page.screenshot({ path: p });
  console.log(`[shoot] ${size}  actors=${info.actors}  camera=${info.camera ? JSON.stringify(info.camera) : '-'}  animating=${info.animating}  → ${p}`);
  if (args.renderer !== null && info.renderer !== args.renderer) { sawError = true; console.warn(`[shoot]   asked for the ${args.renderer} table, got ${info.renderer}`); }
  if (errs.length) { sawError = true; console.warn(`[shoot]   page errors:\n   - ${errs.slice(0, 8).join('\n   - ')}`); }
  await page.close();
}

await browser.close();
if (viteServer) await viteServer.close();
process.exit(sawError ? 1 : 0);
