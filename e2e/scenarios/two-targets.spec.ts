// scenarios/two-targets.yaml — Jagged Lightning: 3 damage to each of two target
// creatures, three to choose from. The line: cast it, pick AI 1's two Bears,
// submit, let it resolve.

import { expect, test } from '@playwright/test';
import { answer, cards, castFromHand, click, expectCards, openScenario, passUntil, waitForPrompt } from '../scenario';
import { promptView, snapshot } from '../driver';

test('two-targets: Jagged Lightning picks two of three creatures', async ({ page }) => {
  await openScenario(page, 'two-targets');
  const bears = await cards(page, 'Grizzly Bears', { zone: 'battlefield', seat: 'AI 1' });
  const giant = await cards(page, 'Hill Giant', { zone: 'battlefield', seat: 'AI 2' });
  expect(bears.length).toBe(2);
  expect(giant.length).toBe(1);

  await castFromHand(page, 'Jagged Lightning');

  const targets = await waitForPrompt(page, 'chooseTargets');
  expect(targets.pending.max).toBe(2);
  expect([...targets.pending.candidates].sort())
    .toEqual([...bears, ...giant].map(c => c.id).sort());

  // a multi-target pick accumulates on the board, then is submitted whole
  const id = targets.pending.promptId;
  await click(page, bears[0]!.id, id);
  await click(page, bears[1]!.id, id);
  await expect.poll(async () => (await promptView(page))?.selected ?? []).toEqual(bears.map(c => c.id));
  await answer(page, { type: 'objects', objectIds: bears.map(c => c.id) }, id);

  await passUntil(page, async () =>
    (await cards(page, 'Grizzly Bears', { zone: 'graveyard', seat: 'AI 1' })).length === 2);

  await expectCards(page, 'Grizzly Bears', { zone: 'battlefield' }, 0);
  await expectCards(page, 'Hill Giant', { zone: 'battlefield', seat: 'AI 2' }, 1);
  await expectCards(page, 'Jagged Lightning', { zone: 'graveyard', seat: 'Hero' }, 1);
  const final = (await snapshot(page))!;
  expect(final.counters.divergences).toBe(0);
  expect(final.counters.resyncs).toBe(0);
});
