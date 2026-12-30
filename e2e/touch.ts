// A phone, and a tap on one of my hand cards: tap → the inspect sheet → its verb.
// Shared by the shuffled game (touch.spec.ts) and the scripted board
// (scenarios/touch-cast.spec.ts).

import { expect, type Page } from '@playwright/test';
import type { SceneActor } from '@night/core/harness';
import type { Id } from '@night/core/protocol/protocol';
import { SHOTS } from './target';

// The table client is landscape-first.
export const PHONE = { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

export const handActors = async (page: Page): Promise<SceneActor[]> =>
  (await page.evaluate(() => window.__night!.scene().actors))
    .filter(a => a.zone === 'hand' && a.faceUp && a.objectId !== undefined)
    .sort((a, b) => a.x - b.x);

/** Where a finger lands on a fan card: the middle of what shows of it. Later cards
 *  overlap one step to the right, so a card's own left edge up to its neighbor's is its;
 *  and on a phone the control corner lies over the right end of a full hand. */
async function tapPoint(page: Page, hand: SceneActor[], card: SceneActor): Promise<{ x: number; y: number }> {
  const r = card.screen!;
  const next = hand[hand.indexOf(card) + 1]?.screen;
  const visible = Math.min(r.width, next === undefined ? r.width : Math.max(4, next.left - r.left));
  const y = r.top + r.height / 2;
  const across = Array.from({ length: 9 }, (_, i) => r.left + visible * (i + 1) / 10);
  const clear = await page.evaluate(([xs, at]) =>
    xs.filter(x => document.elementFromPoint(x, at)?.tagName === 'CANVAS'), [across, y] as const);
  expect(clear.length, 'part of the hand card is under no panel').toBeGreaterThan(0);
  return { x: clear[Math.floor(clear.length / 2)]!, y };
}

/** Let the director settle so the hand fan sits where the scene says it does. */
export async function settle(page: Page): Promise<void> {
  await expect.poll(() => page.evaluate(() => window.__night!.scene().animating), { timeout: 10_000 }).toBe(false);
}

/** Tap a playable hand card, check the sheet, and press its verb. */
export async function tapVerb(page: Page, id: Id, verbLabel: RegExp, shot: string): Promise<void> {
  await settle(page);
  const hand = await handActors(page);
  const at = await tapPoint(page, hand, hand.find(a => a.objectId === id)!);
  await page.touchscreen.tap(at.x, at.y);
  const sheet = page.getByTestId('inspect-sheet');
  await expect(sheet, 'a touch tap on a playable hand card opens the inspect sheet').toBeVisible();
  const verb = sheet.locator('button[data-inspect="click"]');
  await expect(verb).toHaveText(verbLabel);
  if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/touch-sheet-${shot}.png` });
  await verb.tap();
  await expect(sheet).toBeHidden();
}

export async function expectLeftHand(page: Page, id: Id): Promise<void> {
  await expect.poll(async () => (await handActors(page)).some(a => a.objectId === id), {
    timeout: 30_000, message: 'the card left the hand',
  }).toBe(false);
}
