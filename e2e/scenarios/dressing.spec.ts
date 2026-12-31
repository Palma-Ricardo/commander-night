// The table dressing (docs/plans/2026-12-28-expanded-client-design.md §6.3, E3b)
// against the real rules server: scenarios/dressing.yaml. The hero is on their second
// turn with a Hill Giant that can attack, a Clockwork Beetle with two +1/+1 counters,
// and two Opts and a Counterspell in hand with four Islands to pay for all three.
//
// The pointer, the presses on a placard and the clicks on the stack are the real
// mouse; the lines around them use the scenario helpers.

import { expect, test, type Page } from '@playwright/test';
import type { SceneActor } from '@night/core/harness';
import {
  answer, card, cards, castFromHand, click, expectCards, openScenario, passUntil, seat, waitForPrompt,
} from '../scenario';
import { boardAtRest, cardUnder, outlastHoverRest, placardPoint, snapshot, waitForBoard } from '../driver';

const STEP_MS = 20_000;
const MINE = { zone: 'battlefield', seat: 'Hero' } as const;

test.use({ viewport: { width: 1600, height: 900 } });

test.beforeEach(async ({ page }) => {
  // Card art is not under test and Scryfall rate-limits: the cards show text frames.
  await page.route(url => url.hostname.endsWith('scryfall.com') || url.hostname.endsWith('scryfall.io'), route => route.abort());
});

/** What each placard says, by seat name. */
const placards = (page: Page): Promise<Record<string, { life: number; chips: string[] }>> =>
  page.evaluate(() => {
    const names = new Map(window.__night!.seats().map(s => [s.id, s.name]));
    return Object.fromEntries(window.__night!.scene().placards
      .map(p => [names.get(p.playerId)!, { life: p.life, chips: p.chips }]));
  });

const untouched = { life: 40, chips: [] };

/** The one actor of an object, wherever it is drawn. */
const actorOf = async (page: Page, id: string): Promise<SceneActor> => {
  const found = (await page.evaluate(() => window.__night!.scene().actors)).filter(a => a.objectId === id);
  expect(found, `one actor for ${id}`).toHaveLength(1);
  return found[0]!;
};

/** Where to put the pointer for a card that lies still; fails if it would not reach it. */
const pointOn = async (page: Page, id: string): Promise<{ x: number; y: number }> => {
  await boardAtRest(page);
  const r = (await actorOf(page, id)).screen!;
  const at = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  expect(await cardUnder(page, at), 'the pointer reaches the card').toBe(id);
  return at;
};

/** Bare felt with neither a card, in either drawing of it, nor the open preview over it. */
const bareFelt = async (page: Page): Promise<{ x: number; y: number }> => {
  const panel = (await preview(page).boundingBox())!;
  const drawn = (await page.evaluate(() => window.__night!.scene().actors)).flatMap(a => [a.screen ?? [], a.world ?? []].flat());
  for (let y = 100; y < 700; y += 50) {
    for (let x = 100; x < 1500; x += 50) {
      const onPanel = x >= panel.x && x <= panel.x + panel.width && y >= panel.y && y <= panel.y + panel.height;
      const onCard = drawn.some(r => x >= r.left && x <= r.left + r.width && y >= r.top && y <= r.top + r.height);
      const over = await page.evaluate(([px, py]) => document.elementFromPoint(px, py)?.tagName, [x, y] as const);
      if (!onPanel && !onCard && over === 'CANVAS' && await cardUnder(page, { x, y }) === null) return { x, y };
    }
  }
  throw new Error('no bare felt on screen');
};

const preview = (page: Page) => page.locator('.hover-preview');
const details = (page: Page) => page.locator('.hover-details');
const stackTab = (page: Page) => page.locator('[data-table="stack-tab"]');
const stackShown = (page: Page): Promise<boolean> => page.evaluate(() => window.__night!.scene().stackShown);

test('placards show each life; one is attacked by a click on it and counts the damage', async ({ page }) => {
  await openScenario(page, 'dressing');
  await expect.poll(() => placards(page), { timeout: STEP_MS })
    .toEqual({ Hero: untouched, 'AI 1': untouched, 'AI 2': untouched, 'AI 3': untouched });

  const giant = await card(page, 'Hill Giant', MINE);
  await passUntil(page, async () => (await snapshot(page))!.combatRole === 'attackers');
  const declare = await waitForPrompt(page, 'priority', p => p.combat?.role === 'attackers');
  await click(page, giant.id, declare.pending.promptId);
  const defender = await waitForPrompt(page, 'chooseTargets');
  const ai1 = await seat(page, 'AI 1');
  expect(defender.pending.candidates).toContain(ai1.id);

  await boardAtRest(page);
  const at = await placardPoint(page, ai1.id);
  await page.mouse.click(at.x, at.y);

  const declared = await waitForPrompt(page, 'priority', p => p.combat?.declared.includes(giant.id) ?? false);
  await expect.poll(() => placards(page), { timeout: STEP_MS, message: 'the damage on its way' })
    .toEqual({ Hero: untouched, 'AI 1': { life: 40, chips: ['⚔ 3'] }, 'AI 2': untouched, 'AI 3': untouched });
  await answer(page, { type: 'confirm', value: true }, declared.pending.promptId);

  await passUntil(page, async () => (await seat(page, 'AI 1')).life === 37);
  await expect.poll(() => placards(page), { timeout: STEP_MS, message: 'dealt, and no longer on its way' })
    .toEqual({ Hero: untouched, 'AI 1': { life: 37, chips: [] }, 'AI 2': untouched, 'AI 3': untouched });
});

test('a rest on a card opens its details, leaving closes them, and Alt needs no rest', async ({ page }) => {
  await openScenario(page, 'dressing');
  const beetle = (await card(page, 'Clockwork Beetle', MINE)).id;
  const giant = (await card(page, 'Hill Giant', MINE)).id;
  const onBeetle = await pointOn(page, beetle);
  const onGiant = await pointOn(page, giant);

  // ── the rest ───────────────────────────────────────────────────────────────
  await expect(preview(page)).toHaveCount(0);
  await page.mouse.move(onBeetle.x, onBeetle.y);
  await expect(details(page).locator('.detail-counter')).toHaveText(['+1/+1 ×2']);
  await expect(details(page).locator('.detail-stats')).toHaveText('2/2');
  await expect(preview(page)).toContainText('Clockwork Beetle');

  // ── and away ───────────────────────────────────────────────────────────────
  const away = await bareFelt(page);
  await page.mouse.move(away.x, away.y);
  await expect(preview(page)).toHaveCount(0);
  await expect(details(page)).toHaveCount(0);

  // ── Alt ────────────────────────────────────────────────────────────────────
  // The press spends this card's rest, so from here on only Alt can open its preview.
  await page.mouse.click(onGiant.x, onGiant.y);
  await outlastHoverRest(page);
  await expect(preview(page)).toHaveCount(0);
  await page.keyboard.down('Alt');
  await expect(preview(page)).toContainText('Hill Giant');
  await expect(details(page).locator('.detail-stats')).toHaveText('3/3');
  await page.keyboard.up('Alt');
  await expect(preview(page)).toHaveCount(0);
});

test('a click on the pip of a card with counters opens the sheet, which lists them', async ({ page }) => {
  await openScenario(page, 'dressing');
  const beetle = (await card(page, 'Clockwork Beetle', MINE)).id;
  await pointOn(page, beetle);   // it lies still, and nothing covers it
  const { left, top, width, height } = (await actorOf(page, beetle)).screen!;
  // The pip is 26 of the 200 texture px that the card is wide, against its right border:
  // PIP_DIAMETER + 2 * PIP_RING of `pipRect` in table/src/render/card-chrome.ts, and the width
  // of its art box in textures.ts. The specs bundle nothing, so they cannot import them.
  const pip = { x: left + width * (1 - 13 / 200), y: top + height / 2 };
  const sheet = page.locator('[data-testid="inspect-sheet"]');
  const promptId = (await snapshot(page))!.promptId;

  await expect(sheet).toHaveCount(0);
  await page.mouse.move(pip.x, pip.y);
  await expect.poll(() => page.evaluate(() => document.querySelector('canvas')!.style.cursor)).toBe('pointer');
  await page.mouse.click(pip.x, pip.y);
  await expect(sheet.locator('.inspect-name')).toHaveText('Clockwork Beetle');
  await expect(sheet.locator('.inspect-counter')).toHaveText(['2 × +1/+1It gets +1/+1 for each.']);
  expect((await snapshot(page))!.promptId, 'nothing was answered').toBe(promptId);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
});

test('the stack hides behind its tab, stays hidden over a reload, and shows itself for a target', async ({ page }) => {
  await openScenario(page, 'dressing');
  // With every Island tapped Auto Pass would let the spells resolve.
  await page.evaluate(() => { window.__night!.setSetting('autoPass', false); });
  await expect(stackTab(page)).toHaveCount(0);
  // A spell has an id of its own while it is on the stack; its card keeps this one.
  const optCard = (await card(page, 'Opt', { zone: 'hand' })).id;
  await castFromHand(page, 'Opt');
  const cast = await waitForPrompt(page, 'priority');
  const opt = (await card(page, 'Opt', { zone: 'stack' })).id;

  // ── hidden ─────────────────────────────────────────────────────────────────
  await expect(stackTab(page)).toHaveText('Stack · 1 Hide');
  await expect(stackTab(page)).toHaveAttribute('aria-pressed', 'true');
  expect(await stackShown(page)).toBe(true);
  await pointOn(page, opt);
  await stackTab(page).click();
  await expect(stackTab(page)).toHaveText('Stack · 1 Show');
  await expect(stackTab(page)).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => stackShown(page)).toBe(false);
  await boardAtRest(page);
  expect((await actorOf(page, opt)).screen!.left, 'the pile waits off screen').toBeGreaterThanOrEqual(1600);

  // ── the reload ─────────────────────────────────────────────────────────────
  // With `?scenario` in the address a load starts the scenario afresh; without it, it
  // resumes the game as any other page does.
  await page.evaluate(() => { history.replaceState(null, '', '/'); });
  await page.reload();
  await waitForBoard(page, STEP_MS);
  await expect.poll(async () => (await snapshot(page))!.promptId, { timeout: STEP_MS }).toBe(cast.pending.promptId);
  await expect(stackTab(page)).toHaveText('Stack · 1 Show');
  await expect.poll(() => stackShown(page)).toBe(false);

  // ── a prompt that wants the pile ───────────────────────────────────────────
  // A second Opt to choose from: XMage picks a spell's only possible target by itself.
  await castFromHand(page, 'Opt');
  await expectCards(page, 'Opt', { zone: 'stack' }, 2);
  await expect(stackTab(page)).toHaveText('Stack · 2 Show');
  expect(await stackShown(page)).toBe(false);
  await castFromHand(page, 'Counterspell');
  const ask = await waitForPrompt(page, 'chooseTargets');
  expect([...ask.pending.candidates].sort())
    .toEqual((await cards(page, 'Opt', { zone: 'stack' })).map(c => c.id).sort());
  await expect.poll(() => stackShown(page)).toBe(true);
  await expect(stackTab(page)).toHaveAttribute('aria-pressed', 'true');
  await expect(stackTab(page)).toBeDisabled();
  const at = await pointOn(page, opt);
  await page.mouse.click(at.x, at.y);

  // All three are on the stack and nothing asks for one: tucked away again.
  await waitForPrompt(page, 'priority');
  await expectCards(page, 'Counterspell', { zone: 'stack' }, 1);
  await expect(stackTab(page)).toHaveText('Stack · 3 Show');
  await expect(stackTab(page)).toBeEnabled();
  await expect.poll(() => stackShown(page)).toBe(false);

  // It was the Opt that was clicked.
  await passUntil(page, async () => (await cards(page, 'Opt', { zone: 'graveyard' })).some(c => c.id === optCard), 1);
  await expect(stackTab(page)).toHaveText('Stack · 1 Show');
});
