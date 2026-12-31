// scenarios/big-board.yaml — two mats of 20 permanents and 12 lands on the hero's second turn.
// The whole-table view shows every one of them, before the hero attacks the player straight
// across and with the attackers in the gap. Seats are dealt at random, so AI 1's mat may be
// any of the other three.

import { expect, test, type Page } from '@playwright/test';
import type { SceneActor } from '@night/core/harness';
import { handBandHeight } from '../../table/src/layout/screen';
import { gapRect, MIDDLE } from '../../table/src/layout/world';
import { answer, cards, click, openScenario, passUntil, seat, waitForPrompt } from '../scenario';
import { boardAtRest, snapshot } from '../driver';

const VIEW = { width: 1600, height: 900 };
const ATTACKERS = 4;
const ON_A_MAT = 20 + 12;

test.use({ viewport: VIEW });

test.beforeEach(async ({ page }) => {
  // Card art is not under test and Scryfall rate-limits: the cards show text frames.
  await page.route(url => url.hostname.endsWith('scryfall.com') || url.hostname.endsWith('scryfall.io'), route => route.abort());
});

/** The permanents, each of them whole on the screen: in the window, over the row of the hand
 *  and left of the log. */
async function allOnScreen(page: Page): Promise<SceneActor[]> {
  await boardAtRest(page);
  const { actors, view, right } = await page.evaluate(() => {
    const { actors, camera } = window.__night!.scene();
    return { actors, view: camera!.view, right: document.querySelector('.log-panel')!.getBoundingClientRect().left };
  });
  expect(view).toBe('table');
  const permanents = actors.filter(a => a.zone === 'battlefield');
  expect(permanents).toHaveLength(2 * ON_A_MAT);
  for (const { key, screen } of permanents) {
    expect(screen, key).toBeDefined();
    const { left, top, width, height } = screen!;
    expect(left, key).toBeGreaterThanOrEqual(0);
    expect(top, key).toBeGreaterThanOrEqual(0);
    expect(left + width, key).toBeLessThanOrEqual(right);
    expect(top + height, key).toBeLessThanOrEqual(VIEW.height - handBandHeight({ w: VIEW.width, h: VIEW.height }));
  }
  return permanents;
}

test('big-board: the whole table shows every permanent, also with an attack across the gap', async ({ page }) => {
  await openScenario(page, 'big-board');
  await page.keyboard.press('0');
  const all = await page.evaluate(() => window.__night!.cards());
  for (const name of ['Hero', 'AI 1']) {
    expect(all.filter(c => c.zone === 'battlefield' && c.seat === name), name).toHaveLength(ON_A_MAT);
  }
  const before = await allOnScreen(page);
  expect(new Set(before.map(a => `${a.x},${a.y}`)).size, 'each at a place of its own').toBe(before.length);

  // The one across from the hero: the list runs against the order around the table (layout/world.ts).
  const seats = await page.evaluate(() => window.__night!.seats());
  const across = await seat(page, seats[(seats.findIndex(s => s.name === 'Hero') + seats.length - 1) % seats.length]!.name);

  await passUntil(page, async () => (await snapshot(page))!.combatRole === 'attackers');
  const attackers = (await cards(page, 'Grizzly Bears', { zone: 'battlefield', seat: 'Hero' })).map(c => c.id);
  expect(attackers).toHaveLength(ATTACKERS);
  let { promptId } = (await waitForPrompt(page, 'priority', p => p.combat?.role === 'attackers')).pending;
  for (const id of attackers) {
    await click(page, id, promptId);
    const ask = await waitForPrompt(page, 'chooseTargets');
    await answer(page, { type: 'object', objectId: across.id }, ask.pending.promptId);
    ({ promptId } = (await waitForPrompt(page, 'priority', p => p.combat?.declared.includes(id) ?? false)).pending);
  }

  const during = await allOnScreen(page);
  const gap = gapRect();
  for (const id of attackers) {
    const { y } = during.find(a => a.objectId === id)!;
    expect(y).toBeGreaterThan(MIDDLE.y);
    expect(y).toBeLessThan(gap.y + gap.h);
  }
  const arrows = await page.evaluate(() => window.__night!.scene().arrows);
  expect(arrows).toHaveLength(ATTACKERS);
  expect(arrows).toEqual(expect.arrayContaining(attackers.map(from => ({ kind: 'attack', from, to: across.id }))));
});
