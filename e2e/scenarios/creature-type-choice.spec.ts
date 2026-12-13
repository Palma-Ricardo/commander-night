// scenarios/creature-type-choice.yaml — Patchwork Banner asks for a creature
// type as it enters. The line: cast it, let it resolve, answer "Elf".

import { expect, test } from '@playwright/test';
import { answer, castFromHand, expectCards, openScenario, passUntil, waitForPrompt } from '../scenario';
import { snapshot } from '../driver';

test('creature-type-choice: Patchwork Banner asks for a creature type', async ({ page }) => {
  await openScenario(page, 'creature-type-choice');

  // the board the file describes, from the hero's side of the table
  await expectCards(page, 'Patchwork Banner', { zone: 'hand', seat: 'Hero' }, 1);
  await expectCards(page, 'Forest', { zone: 'battlefield', seat: 'Hero' }, 3);
  await expectCards(page, 'Lightning Bolt', { zone: 'graveyard', seat: 'Hero' }, 1);
  await expectCards(page, 'Grizzly Bears', { zone: 'battlefield', seat: 'AI 1' }, 2);
  await expectCards(page, 'Sol Ring', { zone: 'exile', seat: 'AI 3' }, 1);

  await castFromHand(page, 'Patchwork Banner');
  await expectCards(page, 'Patchwork Banner', { zone: 'stack' }, 1);

  // everyone passes; the Banner resolves and asks before it enters
  await passUntil(page, async () => (await snapshot(page))!.promptKind === 'chooseOption');
  const choice = await waitForPrompt(page, 'chooseOption');
  expect(choice.pending.message).toContain('creature type');
  const keys = choice.pending.options.map(o => o.key);
  expect(keys).toContain('Elf');
  expect(keys.length).toBeGreaterThan(200);          // the whole creature-type list

  await answer(page, { type: 'option', key: 'Elf' }, choice.pending.promptId);

  await expectCards(page, 'Patchwork Banner', { zone: 'battlefield', seat: 'Hero' }, 1);
  await expectCards(page, 'Patchwork Banner', { zone: 'stack' }, 0);
  await waitForPrompt(page, 'priority');
  const final = (await snapshot(page))!;
  expect(final.counters.divergences).toBe(0);
  expect(final.counters.resyncs).toBe(0);
});
