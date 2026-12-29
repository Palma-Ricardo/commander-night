// The turn controls (docs/plans/2026-12-28-expanded-client-design.md §6.1) against
// the real rules server: scenarios/controls-instant.yaml, controls-targets.yaml and
// controls-pass-until.yaml.
//
// Keys and clicks on the controls go through the real keyboard and mouse, because
// the input path is part of what is under test. Setting up a line (casting the
// spells) uses the scenario helpers.

import { expect, test, type Page } from '@playwright/test';
import {
  answer, card, cards, castFromHand, click, expectCards, openScenario, waitForPrompt,
} from '../scenario';
import { promptView, snapshot } from '../driver';

const SEATS = 4;
const STEP_MS = 20_000;
const MINE = { zone: 'battlefield', seat: 'Hero' } as const;

test.beforeEach(async ({ page }) => {
  // Card art is not under test and Scryfall rate-limits: the cards show text frames.
  await page.route(url => url.hostname.endsWith('scryfall.com') || url.hostname.endsWith('scryfall.io'), route => route.abort());
});

/** What the turn ribbon says, e.g. "Turn 1·Hero·First main". */
const ribbon = (page: Page) => page.locator('.ribbon');
const passButton = (page: Page) => page.locator('[data-answer="pass"]');

const tapped = async (page: Page, name: string): Promise<string[]> =>
  (await cards(page, name, MINE)).filter(c => c.tapped).map(c => c.id).sort();

const stackSize = async (page: Page, name: string): Promise<number> =>
  (await cards(page, name, { zone: 'stack' })).length;

/** The next settled priority ask after `promptId`, answering nothing on the way. */
const nextPriority = (page: Page, promptId: number) =>
  waitForPrompt(page, 'priority', p => p.promptId !== promptId);

/** The same ask is still the player's, unanswered, after anything automatic has
 *  had ample time to answer it. */
async function expectHeld(page: Page, promptId: number): Promise<void> {
  await page.waitForTimeout(1500);
  const snap = (await snapshot(page))!;
  expect({ id: snap.promptId, kind: snap.promptKind, inflight: snap.inflight })
    .toEqual({ id: promptId, kind: 'priority', inflight: false });
}

test('undo takes back a cast mid-payment and untaps the land', async ({ page }) => {
  await openScenario(page, 'controls-instant');
  // pay by hand, or the client would finish the payment by itself
  await page.evaluate(() => { window.__night!.setSetting('autoTap', false); });

  const divination = await card(page, 'Divination', { zone: 'hand' });
  const ask = await waitForPrompt(page, 'priority', p => p.playable[divination.id] !== undefined);
  await click(page, divination.id, ask.pending.promptId);

  const cost = await waitForPrompt(page, 'payMana');
  const [island] = await cards(page, 'Island', MINE);
  await click(page, island!.id, cost.pending.promptId);
  // With Auto Tap off the mana floats, so the cost itself has not moved yet.
  await waitForPrompt(page, 'payMana', p => p.promptId !== cost.pending.promptId);
  expect(await tapped(page, 'Island')).toEqual([island!.id]);

  await page.keyboard.press('z');

  // Not waitForPrompt: it would go on paying a cost that is still standing.
  await expect.poll(async () => (await snapshot(page))!.promptKind, { timeout: STEP_MS }).toBe('priority');
  await expectCards(page, 'Divination', { zone: 'hand', seat: 'Hero' }, 1);
  expect(await stackSize(page, 'Divination')).toBe(0);
  await expect.poll(() => tapped(page, 'Island'), { timeout: STEP_MS }).toEqual([]);
  expect((await promptView(page))!.pool!.U).toBe(0);
});

test('undo takes back a cast that is waiting on targets', async ({ page }) => {
  await openScenario(page, 'controls-targets');
  await castFromHand(page, 'Lightning Bolt');
  await waitForPrompt(page, 'chooseTargets');

  await page.keyboard.press('z');

  await expect.poll(async () => (await snapshot(page))!.promptKind, { timeout: STEP_MS }).toBe('priority');
  await expectCards(page, 'Lightning Bolt', { zone: 'hand', seat: 'Hero' }, 1);
  expect(await stackSize(page, 'Lightning Bolt')).toBe(0);
  expect(await tapped(page, 'Mountain')).toEqual([]);
});

test('Auto Pass holds while there is a play; Q,Q floats all mana and it still holds', async ({ page }) => {
  await openScenario(page, 'controls-instant');
  const ask = await waitForPrompt(page, 'priority');
  await expectHeld(page, ask.pending.promptId);

  await page.keyboard.press('q');
  await page.keyboard.press('q');

  await expect.poll(async () => (await tapped(page, 'Island')).length, { timeout: STEP_MS }).toBe(4);
  const after = await waitForPrompt(page, 'priority');
  expect(after.pool).toEqual({ W: 0, U: 4, B: 0, R: 0, G: 0, C: 0 });
  await expectHeld(page, after.pending.promptId);
  await expect(ribbon(page)).toContainText('First main');
});

test('an upkeep stop set on the phase strip opens a window there', async ({ page }) => {
  await openScenario(page, 'controls-instant');
  const { turn } = (await snapshot(page))!;

  await page.keyboard.press('l');
  const upkeep = page.locator('[data-table="phase-UPKEEP"]');
  await expect(upkeep).toHaveAttribute('aria-pressed', 'false');
  await upkeep.click();
  await expect(upkeep).toHaveAttribute('aria-pressed', 'true');

  await page.keyboard.press('Shift+Enter');

  // Nothing but the discard to hand size asks for an answer before the stop.
  let discarded = -1;
  await expect.poll(async () => {
    const snap = (await snapshot(page))!;
    const view = await promptView(page);
    if (view === null || snap.inflight) return 'waiting';
    const p = view.pending;
    if (p.kind === 'chooseTargets') {
      if (p.promptId !== discarded) {
        discarded = p.promptId;
        const forests = (await cards(page, 'Forest', { zone: 'hand' })).map(c => c.id)
          .filter(id => p.candidates.includes(id)).slice(0, p.min);
        await answer(page, p.max === 1
          ? { type: 'object', objectId: forests[0]! }
          : { type: 'objects', objectIds: forests }, p.promptId);
      }
      return 'discarding';
    }
    return snap.turn === turn! + SEATS ? p.kind : `${p.kind} on turn ${snap.turn}`;
  }, { timeout: 60_000, message: 'the first ask of the next turn' }).toBe('priority');

  await expect(ribbon(page)).toHaveText(`Turn ${turn! + SEATS}·Hero·Upkeep`);
  // Divination cannot be cast here, so only the stop keeps Auto Pass from answering.
  await expectHeld(page, (await snapshot(page))!.promptId!);
});

test('Full Control: a tap of Ctrl latches it and the very next step asks', async ({ page }) => {
  await openScenario(page, 'controls-instant');
  const ask = await waitForPrompt(page, 'priority');
  await expect(ribbon(page)).toContainText('First main');

  await page.keyboard.press('Control');
  await expect(page.locator('[data-table="full-control"]')).toBeVisible();

  await page.keyboard.press('Space');
  const next = await nextPriority(page, ask.pending.promptId);
  await expect(ribbon(page)).toContainText('Begin combat');
  await expectHeld(page, next.pending.promptId);

  await page.keyboard.press('Control');
  await expect(page.locator('[data-table="full-control"]')).toBeHidden();
});

// With two of the three on the stack the last can still be cast, so Auto Pass holds
// and each pass below is Pass Until Response's doing.
async function twoOnTheStack(page: Page): Promise<number> {
  await openScenario(page, 'controls-pass-until');
  for (const onStack of [1, 2]) {
    await castFromHand(page, 'Accumulated Knowledge');
    await expect.poll(() => stackSize(page, 'Accumulated Knowledge'), { timeout: STEP_MS }).toBe(onStack);
  }
  const ask = await waitForPrompt(page, 'priority');
  await expectHeld(page, ask.pending.promptId);
  return ask.pending.promptId;
}

test('Enter passes until something happens: the whole stack resolves', async ({ page }) => {
  await twoOnTheStack(page);
  // The label is only up for a moment, so record what the button says.
  await page.evaluate(() => {
    const seen: string[] = (window as unknown as { passLabels: string[] }).passLabels = [];
    const cluster = document.querySelector('.corner-cluster')!;
    new MutationObserver(() => {
      seen.push(cluster.querySelector('[data-answer="pass"]')?.textContent ?? '');
    }).observe(cluster, { childList: true, subtree: true, characterData: true });
  });

  await page.keyboard.press('Enter');

  await expectCards(page, 'Accumulated Knowledge', { zone: 'graveyard', seat: 'Hero' }, 2);
  // The main-phase stop ends it, with the third still in hand.
  const after = await waitForPrompt(page, 'priority');
  await expectHeld(page, after.pending.promptId);
  await expect(ribbon(page)).toContainText('First main');
  await expect(passButton(page)).toHaveText('Pass Space');
  expect(await page.evaluate(() => (window as unknown as { passLabels: string[] }).passLabels))
    .toContain('Passing… (Enter)');
});

for (const key of ['Escape', 'Enter']) {
  test(`${key} stands Pass Until Response down after the pass already sent`, async ({ page }) => {
    const before = await twoOnTheStack(page);
    await page.keyboard.press('Enter');
    await page.keyboard.press(key);

    const after = await nextPriority(page, before);
    await expectHeld(page, after.pending.promptId);
    expect(await stackSize(page, 'Accumulated Knowledge')).toBe(1);
    await expect(passButton(page)).toHaveText('Pass Space');
  });
}

test('Quick Tap: Q held, two lands clicked, only those two are tapped', async ({ page }) => {
  await openScenario(page, 'controls-instant');
  await waitForPrompt(page, 'priority');
  const lands = (await cards(page, 'Island', MINE)).map(c => c.id);
  const picked = [lands[0]!, lands[2]!];
  const settled = () => expect.poll(() => page.evaluate(() => window.__night!.scene().animating),
    { timeout: STEP_MS }).toBe(false);
  const leftEdges = () => page.evaluate(ids => window.__night!.scene().actors
    .filter(a => a.zone === 'battlefield' && ids.includes(a.objectId ?? ''))
    .map(a => ({ id: a.objectId!, ...a.screen! })), lands);
  await settled();
  const piled = await leftEdges();
  const span = (rs: { left: number }[]) => Math.max(...rs.map(r => r.left)) - Math.min(...rs.map(r => r.left));

  await page.keyboard.down('q');
  // Holding Q fans the pile of Islands out, so each one can be clicked.
  await expect.poll(async () => span(await leftEdges()), { timeout: STEP_MS }).toBeGreaterThan(span(piled) + 100);
  await settled();
  const fanned = await leftEdges();
  for (const id of picked) {
    const r = fanned.find(a => a.id === id)!;
    await page.mouse.click(r.left + r.width / 2, r.top + r.height / 2);
  }
  expect(await tapped(page, 'Island'), 'nothing is tapped before Q is released').toEqual([]);
  await page.keyboard.up('q');

  await expect.poll(() => tapped(page, 'Island'), { timeout: STEP_MS }).toEqual([...picked].sort());
  const after = await waitForPrompt(page, 'priority');
  await expectHeld(page, after.pending.promptId);
  expect(await tapped(page, 'Island')).toEqual([...picked].sort());
  expect((await promptView(page))!.pool!.U).toBe(2);
});
