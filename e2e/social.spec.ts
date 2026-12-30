// The social layer (docs/plans/2026-12-28-expanded-client-design.md §6.2) with two
// real browsers in one game: a Tab ping reaches both seats, the bridge's rate limit
// swallows part of a burst, and a chat line raises the unread badge until T opens
// the panel.
//
// Nobody answers a prompt, so the game stands still at its opening asks and the
// table under the pointer is the same from one step to the next.
//
// Each run leaves its game stranded on one of XMage's 10 game threads, as
// two-browser does: restart the stack after about ten such runs on one server.

import { expect, test, type Page } from '@playwright/test';
import type { NightHarness } from '@night/core/harness';
import { createLobby, joinViaLink, openHome, repoFile, sendChat, startGame, submitDeckAndReady } from './chrome';
import { attachConsole, snapshot, waitForBoard } from './driver';

const DECK_A = repoFile('bridge/src/test/resources/decks/upgrades_unleashed.dck');
const DECK_B = repoFile('bridge/decks/coverage_bgu.dck');

const BURST = 4;          // the bridge's bucket (PingLimiter)
const TABS = 8;

const pings = (page: Page): Promise<ReturnType<NightHarness['pings']>> =>
  page.evaluate(() => window.__night!.pings());

const playerId = async (page: Page, name: string): Promise<string> =>
  (await page.evaluate(() => window.__night!.seats())).find(s => s.name === name)!.id;

/** Rest the mouse on bare felt: canvas on top, no card there. In the whole-table
 *  view, whose middle is felt whoever is the active player. */
async function hoverFelt(page: Page): Promise<void> {
  await page.keyboard.press('0');
  await expect.poll(() => page.evaluate(async () => {
    const before = window.__night!.scene();
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
    const { animating, camera } = window.__night!.scene();
    // `animating` is the cards only, so see for ourselves that the camera is at rest
    return camera?.view === 'table' && !animating && JSON.stringify(camera) === JSON.stringify(before.camera);
  })).toBe(true);
  const spot = await page.evaluate(() => {
    const cards = window.__night!.scene().actors.flatMap(a => [a.screen ?? [], a.world ?? []].flat());
    for (let y = innerHeight * 0.3; y < innerHeight * 0.6; y += 10) {
      for (let x = innerWidth * 0.3; x < innerWidth * 0.5; x += 10) {
        const clear = cards.every(r =>
          x < r.left - 10 || x > r.left + r.width + 10 || y < r.top - 10 || y > r.top + r.height + 10);
        if (clear && document.elementFromPoint(x, y)?.tagName === 'CANVAS') return { x, y };
      }
    }
    return null;
  });
  expect(spot, 'some bare felt to point at').not.toBeNull();
  await page.mouse.move(spot!.x, spot!.y);
}

test('two browsers: pings reach both seats, bursts are limited, chat raises the badge', async ({ browser }) => {
  test.setTimeout(5 * 60_000);
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();
  const errorsA = attachConsole(pageA, 'social/A');
  const errorsB = attachConsole(pageB, 'social/B');
  let sentByB = 0;
  pageB.on('websocket', ws => ws.on('framesent', f => {
    if (f.payload.toString().includes('"table.ping"')) sentByB++;
  }));

  await openHome(pageA, 'Ricardo');
  const code = await createLobby(pageA);
  await joinViaLink(pageB, code, 'Marta');
  await submitDeckAndReady(pageA, DECK_A);
  await submitDeckAndReady(pageB, DECK_B);
  await expect(pageA.locator('.seat-ready')).toHaveCount(2, { timeout: 15_000 });
  await startGame(pageA);
  await waitForBoard(pageA, 120_000);
  await waitForBoard(pageB, 30_000);
  // XMage is now waiting for one of us, and nothing moves until it is answered.
  await expect.poll(async () =>
    (await snapshot(pageA))!.promptId !== null || (await snapshot(pageB))!.promptId !== null,
  { timeout: 60_000 }).toBe(true);

  // ── one ping, both stores ──────────────────────────────────────────────────
  const idA = await playerId(pageA, 'Ricardo');
  const idB = await playerId(pageA, 'Marta');
  // Ping colors go by seat order, so the two clients must hold the same one.
  const order = (page: Page) => page.evaluate(() => window.__night!.seats().map(s => s.id));
  expect(await order(pageB)).toEqual(await order(pageA));
  await hoverFelt(pageA);
  await pageA.keyboard.press('Tab');
  await expect.poll(() => pings(pageB)).toHaveLength(1);
  await expect.poll(() => pings(pageA)).toHaveLength(1);
  const [ping] = await pings(pageB);
  expect(ping).toEqual({
    n: 1, playerId: idA,
    target: { seat: expect.any(String), u: expect.any(Number), v: expect.any(Number) },
  });
  expect(await pings(pageA)).toEqual([ping]);

  // ── a burst, from the seat whose bucket is still full ──────────────────────
  // All in one tick, so far less than the 3 s that would earn the other four.
  await hoverFelt(pageB);
  await pageB.evaluate(n => {
    for (let i = 0; i < n; i++) document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  }, TABS);
  await expect.poll(async () => (await pings(pageA)).length).toBeGreaterThanOrEqual(1 + BURST);

  // ── chat: the badge while hidden, then T ───────────────────────────────────
  const unread = pageA.locator('[data-table="chat-toggle"] .chat-unread');
  await expect(unread).toHaveCount(0);
  await sendChat(pageB, 'hello from B');
  await expect(unread).toHaveText('1', { timeout: 15_000 });
  await pageA.keyboard.press('t');
  await expect(pageA.locator('.log-chat', { hasText: 'hello from B' })).toBeVisible();
  await expect(unread).toHaveCount(0);
  await expect(pageA.locator('.chat-input input')).toHaveValue('');   // the T opened it, and typed nothing

  // The chat line went out after the burst and came back through XMage, so the
  // burst has settled: the same pings at both seats, and not all of them.
  expect(sentByB).toBe(TABS);
  const settled = await pings(pageA);
  console.log(`[social] ${settled.length - 1} of ${TABS} pings relayed`);
  expect(settled.length - 1).toBeLessThan(TABS);
  expect(settled.slice(1).every(p => p.playerId === idB)).toBe(true);
  await expect.poll(() => pings(pageB)).toEqual(settled);

  expect(errorsA).toEqual([]);
  expect(errorsB).toEqual([]);
  await ctxA.close();
  await ctxB.close();
});
