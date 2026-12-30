// scenarios/stonecoil.yaml: XMage asks to choose a spell or ability for a card whose cost is
// only {X}, even when casting it is the only choice. The bridge answers that ask, so the
// first thing the player is asked is the value of X.

import { expect, test } from '@playwright/test';
import { answer, card, cards, click, expectCards, openScenario, passUntil, waitForPrompt } from '../scenario';
import { promptView, snapshot } from '../driver';

const SERPENT = 'Stonecoil Serpent';

test('stonecoil: casting asks for X at once, with no picker before it', async ({ page }) => {
  await openScenario(page, 'stonecoil');

  const { id } = await card(page, SERPENT, { zone: 'hand', seat: 'Hero' });
  const priority = await waitForPrompt(page, 'priority', p => p.playable[id] !== undefined);
  await click(page, id, priority.pending.promptId);

  // The very next prompt. The client never answers a picker here, so one would stay up.
  await expect.poll(async () => {
    const p = (await promptView(page))?.pending;
    return p === undefined || p.promptId === priority.pending.promptId ? 'no new prompt' : p.kind;
  }, { message: 'the first prompt after the click', timeout: 20_000 }).not.toBe('no new prompt');
  expect((await promptView(page))!.pending.kind).toBe('chooseAmount');

  const x = await waitForPrompt(page, 'chooseAmount');
  await answer(page, { type: 'number', value: 3 }, x.pending.promptId);
  await expectCards(page, SERPENT, { zone: 'stack' }, 1);

  await passUntil(page, async () => (await cards(page, SERPENT, { zone: 'battlefield', seat: 'Hero' })).length === 1);
  await expectCards(page, SERPENT, { zone: 'stack' }, 0);
  expect((await snapshot(page))!.counters).toMatchObject({ divergences: 0, resyncs: 0 });
});
