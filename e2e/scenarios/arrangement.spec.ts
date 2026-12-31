// Card arrangement (docs/plans/2026-12-28-expanded-client-design.md §6.3, protocol
// §10.2) against the real bridge: scenarios/arrangement.yaml. The hero has three
// Forests, two Grizzly Bears, Rancor and Giant Growth, on their second turn, and three
// more permanents that put Sol Ring in the fifth spell cell.
//
// Cards are dragged with the real mouse; the lines around the drags use the scenario
// helpers.

import { expect, test, type Page } from '@playwright/test';
import type { SceneActor } from '@night/core/harness';
import { defaultCell, snap, spotOf, type Cell } from '@night/core/state/grid';
import { gapRect, MIDDLE, TILE_H, TILE_W } from '../../table/src/layout/world';
import { MOVE_LIFT } from '../../table/src/tuning';
import {
  answer, card, cards, castFromHand, click, openScenario, passUntil, seat, waitForPrompt,
} from '../scenario';
import { boardAtRest, dragActor, nextFrames, promptView, recordMoves, snapshot, spots, waitForBoard } from '../driver';

const STEP_MS = 20_000;
const MINE = { zone: 'battlefield', seat: 'Hero' } as const;

/** The spots of the default cells (protocol §10.2). */
const spotOfCell = ({ i, j }: Cell) => spotOf(i, j);
const spellCell = (index: number) => spotOfCell(defaultCell(index, false));
const landCell = (index: number) => spotOfCell(defaultCell(index, true));

test.beforeEach(async ({ page }) => {
  // Card art is not under test and Scryfall rate-limits: the cards show text frames.
  await page.route(url => url.hostname.endsWith('scryfall.com') || url.hostname.endsWith('scryfall.io'), route => route.abort());
});

const actors = (page: Page): Promise<SceneActor[]> => page.evaluate(() => window.__night!.scene().actors);

const actorOf = async (page: Page, id: string): Promise<SceneActor> => {
  const found = (await actors(page)).filter(a => a.objectId === id);
  expect(found, `one actor for ${id}`).toHaveLength(1);
  return found[0]!;
};

const ids = async (page: Page, name: string): Promise<string[]> =>
  (await cards(page, name, MINE)).map(c => c.id);

/** The spots my cards of this name lie at, left to right. */
const cells = async (page: Page, name: string) => {
  const all = await spots(page);
  return (await ids(page, name)).map(id => ({ u: all[id]!.u, v: all[id]!.v })).sort((a, b) => a.u - b.u);
};

/** What the battlefield looks like: each card's place on the felt and on the screen. */
const battlefield = async (page: Page) =>
  Object.fromEntries((await actors(page)).filter(a => a.zone === 'battlefield')
    .map(a => [a.objectId!, { x: a.x, y: a.y, screen: a.screen }]));

test('a card goes where it is dragged, its Aura with it; a reload keeps the table; Tidy resets it', async ({ page }) => {
  const { moves } = recordMoves(page);
  await openScenario(page, 'arrangement');
  const bears = await ids(page, 'Grizzly Bears');
  const forests = await ids(page, 'Forest');

  // ── every card on its own, in the default cells ────────────────────────────
  await boardAtRest(page);
  const places = await Promise.all([...forests, ...bears].map(id => actorOf(page, id)));
  expect(new Set(places.map(a => `${Math.round(a.x)},${Math.round(a.y)}`)).size, 'five places on the felt').toBe(5);
  expect(await cells(page, 'Forest')).toEqual([0, 1, 2].map(landCell));
  expect(await cells(page, 'Grizzly Bears')).toEqual([0, 1].map(spellCell));

  // ── an Aura on a Bear ──────────────────────────────────────────────────────
  const [bear] = bears;
  await castFromHand(page, 'Rancor');
  const target = await waitForPrompt(page, 'chooseTargets');
  await answer(page, { type: 'object', objectId: bear! }, target.pending.promptId);
  await passUntil(page, async () => (await cards(page, 'Rancor', MINE)).length === 1);
  const rancor = (await card(page, 'Rancor', MINE)).id;
  await waitForPrompt(page, 'priority');
  await boardAtRest(page);

  // ── the drag ───────────────────────────────────────────────────────────────
  const start = await spots(page);
  const bearFrom = await actorOf(page, bear!);
  const rancorFrom = await actorOf(page, rancor);
  expect([bearFrom.height, rancorFrom.height]).toEqual([0, 0]);
  await dragActor(page, bear!, { x: 260, y: 40 }, { drop: false });
  await nextFrames(page);
  const bearHeld = await actorOf(page, bear!);
  expect(bearHeld.height, 'held above the felt').toBe(MOVE_LIFT);
  expect((await actorOf(page, rancor)).height, 'its Aura with it').toBe(MOVE_LIFT);
  await page.mouse.up();

  await expect.poll(() => moves.filter(m => m.final).length, { timeout: STEP_MS }).toBe(1);
  const drop = moves.at(-1)!;
  expect(drop).toMatchObject({ card: bear, final: true });
  await expect.poll(async () => (await spots(page))[bear!], { timeout: STEP_MS })
    .toEqual({ seat: start[bear!]!.seat, u: drop.u, v: drop.v });
  expect(drop.u).not.toBe(start[bear!]!.u);
  expect(drop.v).not.toBe(start[bear!]!.v);
  await boardAtRest(page);
  const bearTo = await actorOf(page, bear!);
  const rancorTo = await actorOf(page, rancor);
  expect([bearTo.height, rancorTo.height], 'back on the felt').toEqual([0, 0]);
  // It lies on the grid point nearest to where it was held: within half a tile.
  expect(snap(drop.u, drop.v)).toEqual({ u: drop.u, v: drop.v });
  expect(Math.abs(bearTo.x - bearHeld.x)).toBeLessThanOrEqual(TILE_W / 2 + 1e-6);
  expect(Math.abs(bearTo.y - bearHeld.y)).toBeLessThanOrEqual(TILE_H / 2 + 1e-6);
  expect(rancorTo.x - bearTo.x).toBeCloseTo(rancorFrom.x - bearFrom.x, 3);
  expect(rancorTo.y - bearTo.y).toBeCloseTo(rancorFrom.y - bearFrom.y, 3);
  const moved = await spots(page);
  expect({ ...moved, [bear!]: start[bear!] }, 'nothing else moved').toEqual(start);

  // ── the reload ─────────────────────────────────────────────────────────────
  // With `?scenario` in the address a load starts the scenario afresh; without it, it
  // resumes the game as any other page does.
  const { gameId, promptId } = (await snapshot(page))!;
  const shown = await battlefield(page);
  await page.evaluate(() => { history.replaceState(null, '', '/'); });
  await page.reload();
  await waitForBoard(page, STEP_MS);
  await expect.poll(async () => (await snapshot(page))!.promptId, { timeout: STEP_MS }).toBe(promptId);
  expect((await snapshot(page))!.gameId).toBe(gameId);
  expect(await spots(page)).toEqual(moved);
  await boardAtRest(page);
  expect(await battlefield(page)).toEqual(shown);

  // ── Tidy ───────────────────────────────────────────────────────────────────
  await page.getByTestId('table-menu').getByRole('button').click();
  await page.locator('[data-table="tidy"]').click();
  await expect.poll(() => cells(page, 'Grizzly Bears'), { timeout: STEP_MS }).toEqual([0, 1].map(spellCell));
  expect(await cells(page, 'Forest')).toEqual([0, 1, 2].map(landCell));
});

test('no card moves while a target is asked for; the hand can be put in order', async ({ page }) => {
  const { moves, frames } = recordMoves(page);
  await openScenario(page, 'arrangement');
  const [bear] = await ids(page, 'Grizzly Bears');
  const start = await spots(page);

  // ── the hand ───────────────────────────────────────────────────────────────
  const hand = async (): Promise<string[]> => (await actors(page))
    .filter(a => a.zone === 'hand' && a.faceUp).sort((a, b) => a.x - b.x).map(a => a.objectId!);
  await boardAtRest(page);
  const before = await hand();
  expect(before.length).toBeGreaterThanOrEqual(4);
  const left = await actorOf(page, before[1]!);
  const right = await actorOf(page, before[3]!);
  const { promptId } = (await snapshot(page))!;
  const answers = () => frames.filter(f => f.includes('"game.answer"')).length;
  const answered = answers();
  await dragActor(page, before[1]!, { x: right.x - left.x, y: 0 });
  await expect.poll(hand, { timeout: STEP_MS })
    .toEqual([before[0], before[2], before[3], before[1], ...before.slice(4)]);
  // nothing was cast
  expect(answers()).toBe(answered);
  expect(await snapshot(page)).toMatchObject({ promptId, promptKind: 'priority', inflight: false });
  for (const name of ['Rancor', 'Giant Growth']) expect(await cards(page, name, { zone: 'hand' })).toHaveLength(1);

  // ── the target prompt ──────────────────────────────────────────────────────
  await castFromHand(page, 'Giant Growth');
  const ask = await waitForPrompt(page, 'chooseTargets');
  await boardAtRest(page);
  const lies = await actorOf(page, bear!);
  const by = { x: 260, y: 40 };
  await dragActor(page, bear!, by);
  await boardAtRest(page);
  expect(await actorOf(page, bear!)).toMatchObject({ x: lies.x, y: lies.y });
  expect((await promptView(page))!.pending.promptId, 'the drag answered nothing').toBe(ask.pending.promptId);

  // A move would have gone out ahead of this answer, so the count is final after it.
  await answer(page, { type: 'object', objectId: bear! }, ask.pending.promptId);
  await passUntil(page, async () => (await cards(page, 'Giant Growth', { zone: 'graveyard' })).length === 1);
  expect(moves).toEqual([]);
  expect(await spots(page)).toEqual(start);

  // The very same drag moves the Bear now: the prompt was all that stood in its way.
  await waitForPrompt(page, 'priority');
  await dragActor(page, bear!, by);
  await expect.poll(() => moves.filter(m => m.final).map(m => m.card), { timeout: STEP_MS }).toEqual([bear]);
});

test('a card that was moved comes back to its spot after combat', async ({ page }) => {
  const { moves } = recordMoves(page);
  await openScenario(page, 'arrangement');
  const [bear] = await ids(page, 'Grizzly Bears');
  await waitForPrompt(page, 'priority');
  await dragActor(page, bear!, { x: 260, y: 40 });
  await expect.poll(async () => {
    const drop = moves.find(m => m.final);
    const spot = (await spots(page))[bear!]!;
    return drop !== undefined && spot.u === drop.u && spot.v === drop.v;
  }, { timeout: STEP_MS }).toBe(true);
  await boardAtRest(page);
  const home = await actorOf(page, bear!);
  const table = await spots(page);

  await passUntil(page, async () => (await snapshot(page))!.combatRole === 'attackers');
  const declare = await waitForPrompt(page, 'priority', p => p.combat?.role === 'attackers');
  await click(page, bear!, declare.pending.promptId);
  const defender = await waitForPrompt(page, 'chooseTargets');
  await answer(page, { type: 'object', objectId: (await seat(page, 'AI 1')).id }, defender.pending.promptId);
  const declared = await waitForPrompt(page, 'priority', p => p.combat?.declared.includes(bear!) ?? false);
  await boardAtRest(page);
  const { y } = await actorOf(page, bear!);
  const gap = gapRect();
  expect(home.y, 'its spot is on my board').toBeGreaterThan(gap.y + gap.h);
  expect(y > MIDDLE.y && y < gap.y + gap.h, 'an attacker steps out into my half of the gap').toBe(true);
  await answer(page, { type: 'confirm', value: true }, declared.pending.promptId);

  // the Bear leaves the gap when combat ends, not when its damage is dealt
  await passUntil(page, async () => (await page.locator('.ribbon').textContent())!.includes('Second main'));
  expect((await seat(page, 'AI 1')).life, 'the Bear dealt its damage').toBe(38);
  await expect.poll(async () => {
    const { x, y } = await actorOf(page, bear!);
    return { x, y };
  }, { timeout: STEP_MS }).toEqual({ x: home.x, y: home.y });
  expect(await spots(page)).toEqual(table);
});

// Opponents' face-down hands once had hit areas far from where they are drawn: at this
// size, one lay over the middle of the fifth spell cell and took the press.
test.describe('at 1600x900', () => {
  test.use({ viewport: { width: 1600, height: 900 } });

  test('a card in the fifth spell cell can be dragged by its center', async ({ page }) => {
    const { moves } = recordMoves(page);
    await openScenario(page, 'arrangement');
    const [ring] = await ids(page, 'Sol Ring');
    expect((await spots(page))[ring!]).toMatchObject(spellCell(4));
    await waitForPrompt(page, 'priority');
    await dragActor(page, ring!, { x: 60, y: 170 });
    await expect.poll(() => moves.filter(m => m.final).map(m => m.card), { timeout: STEP_MS }).toEqual([ring]);
    const { u, v } = moves.at(-1)!;
    await expect.poll(async () => (await spots(page))[ring!], { timeout: STEP_MS }).toMatchObject({ u, v });
  });
});
