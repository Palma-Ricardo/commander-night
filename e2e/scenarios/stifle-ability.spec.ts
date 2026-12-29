// scenarios/stifle-ability.yaml: an ability on the stack is picked as a target by a
// click on it. One Pyromancer pings AI 1 and the other AI 2; Stifle counters the first,
// so AI 1 keeps its life and AI 2, whose ability is left alone, does not.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import {
  answer, cards, castFromHand, click, expectCards, openScenario, passUntil, seat, waitForPrompt,
} from '../scenario';
import { boardAtRest, cardUnder, highlights, snapshot } from '../driver';

const PYRO = 'Prodigal Pyromancer';
const SHOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../artifacts/stack-ability-target.png');

test.use({ viewport: { width: 1600, height: 900 } });

test.beforeEach(async ({ page }) => {
  // Card art is not under test and Scryfall rate-limits: the cards show text frames.
  await page.route(url => url.hostname.endsWith('scryfall.com') || url.hostname.endsWith('scryfall.io'), route => route.abort());
});

const stackTab = (page: Page) => page.locator('[data-table="stack-tab"]');
const stackShown = (page: Page): Promise<boolean> => page.evaluate(() => window.__night!.scene().stackShown);
const abilities = async (page: Page): Promise<string[]> => (await cards(page, PYRO, { zone: 'stack' })).map(c => c.id);

/** The center of an object's one actor, lying still; fails if the pointer would not reach it. */
const pointOn = async (page: Page, id: string): Promise<{ x: number; y: number }> => {
  await boardAtRest(page);
  const found = (await page.evaluate(() => window.__night!.scene().actors)).filter(a => a.objectId === id);
  expect(found, `one actor for ${id}`).toHaveLength(1);
  const r = found[0]!.screen!;
  const at = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  expect(await cardUnder(page, at), 'the pointer reaches the card').toBe(id);
  return at;
};

/** Tap a Pyromancer at a player; the id its ability has on the stack. */
async function ping(page: Page, pyromancer: string, player: string): Promise<string> {
  const before = await abilities(page);
  const priority = await waitForPrompt(page, 'priority', p => p.playable[pyromancer] !== undefined);
  await click(page, pyromancer, priority.pending.promptId);
  const which = await waitForPrompt(page, 'chooseAbility');
  expect(which.pending.options).toHaveLength(1);
  await answer(page, { type: 'object', objectId: which.pending.options[0]!.id }, which.pending.promptId);
  const ask = await waitForPrompt(page, 'chooseTargets');
  await answer(page, { type: 'object', objectId: (await seat(page, player)).id }, ask.pending.promptId);
  await expectCards(page, PYRO, { zone: 'stack' }, before.length + 1);
  return (await abilities(page)).find(id => !before.includes(id))!;
}

/** Both abilities on the stack, then Stifle asking which. */
async function askWhich(
  page: Page, beforeStifle = async (): Promise<void> => {},
): Promise<{ atAi1: string; atAi2: string; pyromancer: string }> {
  const pyros = await cards(page, PYRO, { zone: 'battlefield', seat: 'Hero' });
  expect(pyros).toHaveLength(2);
  const atAi1 = await ping(page, pyros[0]!.id, 'AI 1');
  const atAi2 = await ping(page, pyros[1]!.id, 'AI 2');
  await beforeStifle();
  await castFromHand(page, 'Stifle');
  const ask = await waitForPrompt(page, 'chooseTargets');
  expect([...ask.pending.candidates].sort()).toEqual([atAi1, atAi2].sort());
  return { atAi1, atAi2, pyromancer: pyros[0]!.id };
}

async function clickAndResolve(page: Page, ability: string): Promise<void> {
  const at = await pointOn(page, ability);
  await page.mouse.click(at.x, at.y);
  await waitForPrompt(page, 'priority');
  await expectCards(page, 'Stifle', { zone: 'stack' }, 1);
  await passUntil(page, async () => (await seat(page, 'AI 2')).life === 39);
  await expectCards(page, PYRO, { zone: 'stack' }, 0);
  expect((await seat(page, 'AI 1')).life, 'the countered ability dealt nothing').toBe(40);
  await expectCards(page, 'Stifle', { zone: 'graveyard', seat: 'Hero' }, 1);
  expect((await snapshot(page))!.counters).toMatchObject({ divergences: 0, resyncs: 0 });
}

test('a click on an ability in the spread pile counters it', async ({ page }) => {
  await openScenario(page, 'stifle-ability');
  // With nothing left to do Auto Pass would let the abilities resolve.
  await page.evaluate(() => { window.__night!.setSetting('autoPass', false); });
  const { atAi1, atAi2, pyromancer } = await askWhich(page);

  await expect.poll(async () => (await highlights(page)).sort()).toEqual([atAi1, atAi2].sort());
  const one = await pointOn(page, atAi1);
  const two = await pointOn(page, atAi2);
  const width = await page.evaluate(id =>
    window.__night!.scene().actors.find(a => a.objectId === id)!.screen!.width, atAi1);
  expect(Math.abs(one.x - two.x), 'side by side, not overlapping').toBeGreaterThan(width);
  await page.screenshot({ path: SHOT });

  // Its preview says what its source is, but not that the source is tapped. The source
  // comes second: its panel opens over the ability and stays while the pointer is on it.
  const details = page.locator('.hover-details');
  const source = await pointOn(page, pyromancer);
  await page.mouse.move(one.x, one.y);
  await expect(details.locator('.detail-types')).toHaveText('Creature - Human Wizard');
  await expect(details.locator('.detail-status')).toHaveCount(0);
  await page.mouse.move(source.x, source.y);
  await expect(details.locator('.detail-status')).toHaveText('Tapped');

  await clickAndResolve(page, atAi1);
});

test('a hidden pile shows itself for the choice, and a click answers it', async ({ page }) => {
  await openScenario(page, 'stifle-ability');
  await page.evaluate(() => {
    window.__night!.setSetting('autoPass', false);
    window.__night!.setSetting('stackHidden', true);
  });
  const { atAi1, atAi2 } = await askWhich(page, async () => {
    await expect(stackTab(page)).toHaveText('Stack · 2 Show');
    expect(await stackShown(page)).toBe(false);
  });

  await expect.poll(() => stackShown(page)).toBe(true);
  await expect(stackTab(page)).toBeDisabled();
  await expect.poll(async () => (await highlights(page)).sort()).toEqual([atAi1, atAi2].sort());
  await clickAndResolve(page, atAi1);
  await expect(stackTab(page)).toHaveCount(0);
});
