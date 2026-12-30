// Casting without a drag: a right-click on a card in hand opens the inspect sheet, and its
// Cast button casts that card (table/src/chrome/InspectSheet.tsx). The board is
// scenarios/controls-pass-until.yaml: three Accumulated Knowledge and the mana for all of
// them, so the hand holds two more cards of the same name that a wrong cast could take. They
// also keep Auto Pass from letting the spell resolve, as they can still be cast.
//
// Both clicks are the real mouse. Cards are found by name and zone and told apart by id.

import { expect, test, type Page } from '@playwright/test';
import { card, cards, expectCards, openScenario, waitForPrompt } from '../scenario';
import { boardAtRest, cardUnder, nextFrames, snapshot } from '../driver';

const SPELL = 'Accumulated Knowledge';

test.use({ viewport: { width: 1600, height: 900 } });

test.beforeEach(async ({ page }) => {
  // Card art is not under test and Scryfall rate-limits: the cards show text frames.
  await page.route(url => url.hostname.endsWith('scryfall.com') || url.hostname.endsWith('scryfall.io'), route => route.abort());
  await openScenario(page, 'controls-pass-until');
  await boardAtRest(page);
});

/** Every card in the hero's hand, the Forests too. */
const handIds = (page: Page): Promise<string[]> => page.evaluate(() =>
  window.__night!.cards().filter(c => c.zone === 'hand').map(c => c.id).sort());

/** Right-click the middle of a card in the row, with the real mouse. Fails if the press
 *  would not reach that very card. */
async function rightClick(page: Page, objectId: string): Promise<void> {
  const at = await page.evaluate(id => {
    const box = document.querySelector('canvas')!.getBoundingClientRect();
    const r = window.__night!.scene().actors.find(a => a.objectId === id)!.screen!;
    return { x: box.left + r.left + r.width / 2, y: box.top + r.top + r.height / 2 };
  }, objectId);
  await page.mouse.move(at.x, at.y);
  await nextFrames(page);
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, at),
    'the card is under no panel').toBe('CANVAS');
  expect(await cardUnder(page, at), 'the press reaches the card').toBe(objectId);
  await page.mouse.click(at.x, at.y, { button: 'right' });
}

test('the Cast button of the sheet a right-click opens casts that very card', async ({ page }) => {
  const { id } = await card(page, SPELL, { zone: 'hand' });
  const ask = await waitForPrompt(page, 'priority', p => p.playable[id] !== undefined);
  const before = await handIds(page);

  await rightClick(page, id);
  const sheet = page.getByTestId('inspect-sheet');
  const dialog = sheet.getByRole('dialog', { name: SPELL });
  await expect(dialog).toBeVisible();
  await expect(dialog, 'the sheet of the card clicked, not of another by its name').toHaveAttribute('data-object-id', id);
  const now = (await snapshot(page))!;
  expect([now.promptId, now.inflight], 'opening the sheet answers nothing').toEqual([ask.pending.promptId, false]);

  await dialog.getByRole('button', { name: 'Cast', exact: true }).click();
  await expect(sheet, 'the cast closes the sheet').toHaveCount(0);
  await expectCards(page, SPELL, { zone: 'stack' }, 1);
  // The ask after the cast is paid for: whatever was to leave the hand has left it.
  await waitForPrompt(page, 'priority', p => p.promptId !== ask.pending.promptId);
  expect(await cards(page, SPELL, { zone: 'stack' }), 'one spell on the stack').toHaveLength(1);
  expect(await handIds(page), 'that card left the hand, and no other').toEqual(before.filter(c => c !== id));
});
