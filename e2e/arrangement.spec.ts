// Card arrangement (docs/plans/2026-12-28-expanded-client-design.md §6.3) with two
// real browsers in one game: where seat A drags its card is where seat B sees it, B
// cannot move it, and it is still there for both after a reload.
//
// Both play a deck of nothing but Forests, so whatever is drawn A's first turn puts
// one land on the table, and then the game stands still with priority on A.
//
// Each run leaves its game stranded on one of XMage's 10 game threads, as
// two-browser does: restart the stack after about ten such runs on one server.

import { expect, test, type Page } from '@playwright/test';
import { cellOf } from '@night/core/state/grid';
import { createLobby, joinViaLink, openHome, sendChat, startGame, submitDeckAndReady } from './chrome';
import {
  askOnEveryTurn, attachConsole, boardAtRest, dragActor, driveGame, recordMoves, snapshot, spots, waitForBoard,
} from './driver';

const DECK = `NAME:Forests
99 [NEO:301] Forest
SB: 1 [NEC:1] Chishiro, the Shattered Blade
`;

const STEP_MS = 20_000;

const forestsOf = (page: Page, name: string): Promise<string[]> => page.evaluate(seat =>
  (window.__night?.cards() ?? []).filter(c => c.name === 'Forest' && c.zone === 'battlefield' && c.seat === seat)
    .map(c => c.id), name);

/** Whether a card lies in a seat's quarter of the felt, as this page lays the table out.
 *  By the table's own geometry, which no play can change. */
const onMatOf = (page: Page, seat: string, cardId: string): Promise<boolean> =>
  page.evaluate(async ([name, id]) => {
    interface Seat { player: { name: string }; quadrant: { x: number; y: number; w: number; h: number } }
    const loaded = (path: string) => performance.getEntriesByType('resource').map(e => e.name)
      .find(url => new URL(url).pathname === path)!;   // as outlastHoverRest does
    const { latestState } = (await import(/* @vite-ignore */ loaded('/src/scene/TableScene.ts'))).getActiveScene();
    const seats = (await import(/* @vite-ignore */ loaded('/src/layout/world.ts'))).seatLayouts(latestState) as Seat[];
    const q = seats.find(s => s.player.name === name)!.quadrant;
    const { x, y } = window.__night!.scene().actors.find(a => a.objectId === id)!;
    return x > q.x && x < q.x + q.w && y > q.y && y < q.y + q.h;
  }, [seat, cardId] as const);

const whereIs = (page: Page, id: string): Promise<{ x: number; y: number }> => page.evaluate(i => {
  const { x, y } = window.__night!.scene().actors.find(a => a.objectId === i)!;
  return { x, y };
}, id);

test('two browsers: a dragged card lies in the same place for both, and only its owner moves it', async ({ browser }) => {
  test.setTimeout(8 * 60_000);
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();
  attachConsole(pageA, 'arrange/A');
  attachConsole(pageB, 'arrange/B');
  const { moves: movesA } = recordMoves(pageA);
  const { moves: movesB, frames: framesB } = recordMoves(pageB);

  await openHome(pageA, 'Ricardo');
  const code = await createLobby(pageA);
  await joinViaLink(pageB, code, 'Marta');
  await submitDeckAndReady(pageA, DECK);
  await submitDeckAndReady(pageB, DECK);
  await expect(pageA.locator('.seat-ready')).toHaveCount(2, { timeout: 15_000 });
  await startGame(pageA);
  await waitForBoard(pageA, 120_000);
  await waitForBoard(pageB, 30_000);
  await askOnEveryTurn(pageA);
  await askOnEveryTurn(pageB);

  // ── until A has a land ─────────────────────────────────────────────────────
  const deadlineAt = Date.now() + 5 * 60_000;
  // Asked before every answer, so A's driver stops with the ask that follows the land.
  let placed = false;
  const aHasLand = async (): Promise<boolean> => placed ||= (await forestsOf(pageA, 'Ricardo')).length > 0;
  const [a] = await Promise.all([
    driveGame(pageA, { label: 'arrange/A', deadlineAt, goalCombat: 1, stopWhen: aHasLand }),
    driveGame(pageB, { label: 'arrange/B', deadlineAt, goalCombat: 0, stopWhen: () => placed }),
  ]);
  expect(a.stopped, 'A played a land').toBe(true);
  await expect.poll(async () => {
    const s = (await snapshot(pageA))!;
    return `${s.promptKind}${s.inflight ? ' (answer in flight)' : ''}`;
  }, { timeout: STEP_MS }).toBe('priority');
  const [card] = await forestsOf(pageA, 'Ricardo');
  await expect.poll(() => forestsOf(pageB, 'Ricardo'), { timeout: STEP_MS }).toEqual([card]);
  expect((await spots(pageB))[card!]).toEqual((await spots(pageA))[card!]);

  // ── A moves it ─────────────────────────────────────────────────────────────
  for (const page of [pageA, pageB]) await page.keyboard.press('0');   // the whole table
  const start = await spots(pageA);
  await dragActor(pageA, card!, { x: 90, y: -30 });
  await expect.poll(() => movesA.filter(m => m.final).length, { timeout: STEP_MS }).toBe(1);
  const drop = movesA.at(-1)!;
  const there = { seat: start[card!]!.seat, u: drop.u, v: drop.v };
  const [from, to] = [start[card!]!, there].map(s => cellOf(s.u, s.v));
  expect(Math.min(Math.abs(to!.i - from!.i), Math.abs(to!.j - from!.j)), 'tiles crossed, both ways').toBeGreaterThan(1);
  await expect.poll(async () => (await spots(pageA))[card!], { timeout: STEP_MS }).toEqual(there);
  await expect.poll(async () => (await spots(pageB))[card!], { timeout: STEP_MS }).toEqual(there);
  await boardAtRest(pageB);
  expect(await onMatOf(pageB, 'Ricardo', card!)).toBe(true);
  expect(await onMatOf(pageB, 'Marta', card!)).toBe(false);

  // ── B cannot ───────────────────────────────────────────────────────────────
  // B is asked nothing, and dragActor checks that the press reaches the card, so only its
  // being A's stands in the way.
  expect((await snapshot(pageB))!.promptId).toBeNull();
  const seenByB = await whereIs(pageB, card!);
  await dragActor(pageB, card!, { x: 60, y: 20 });
  await boardAtRest(pageB);
  expect(await whereIs(pageB, card!)).toEqual(seenByB);
  // A move would have gone out ahead of this line, so the count is final once it is back.
  await sendChat(pageB, 'hands off');
  await expect(pageB.locator('.log-chat', { hasText: 'hands off' })).toBeVisible({ timeout: 15_000 });
  expect(framesB.some(f => f.includes('hands off')), 'the recorder sees what B sends').toBe(true);
  expect(movesB).toEqual([]);
  expect((await spots(pageA))[card!]).toEqual(there);
  expect((await spots(pageB))[card!]).toEqual(there);

  // ── a reload changes nothing ───────────────────────────────────────────────
  for (const page of [pageA, pageB]) {
    const table = await spots(page);
    const at = await whereIs(page, card!);
    await page.reload();
    await waitForBoard(page, 60_000);
    await expect.poll(() => forestsOf(page, 'Ricardo'), { timeout: STEP_MS }).toEqual([card]);
    expect(await spots(page)).toEqual(table);
    await boardAtRest(page);
    expect(await whereIs(page, card!)).toEqual(at);
  }

  await ctxA.close();
  await ctxB.close();
});
