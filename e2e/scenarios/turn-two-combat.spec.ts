// scenarios/turn-two-combat.yaml — the hero's second turn, creatures past
// summoning sickness. The line: go to combat, attack AI 1 with one Grizzly
// Bears, and watch the damage land (the scripted opponents never block).

import { expect, test } from '@playwright/test';
import { answer, cards, click, expectCards, openScenario, passUntil, seat, waitForPrompt } from '../scenario';
import { boardAtRest, promptView, snapshot } from '../driver';
import { gapRect, MIDDLE } from '../../table/src/layout/world';

test('turn-two-combat: an attack is declared and deals its damage', async ({ page }) => {
  await openScenario(page, 'turn-two-combat');
  const bears = await cards(page, 'Grizzly Bears', { zone: 'battlefield', seat: 'Hero' });
  expect(bears.length).toBe(2);
  await expectCards(page, 'Giant Growth', { zone: 'hand', seat: 'Hero' }, 1);
  expect((await seat(page, 'AI 1')).life).toBe(40);

  // pass the main phase: the next thing asked is the attack declaration
  await passUntil(page, async () => (await snapshot(page))!.combatRole === 'attackers');
  const declare = await waitForPrompt(page, 'priority', p => p.combat?.role === 'attackers');
  for (const b of bears) expect(declare.pending.combat!.candidates).toContain(b.id);

  await click(page, bears[0]!.id, declare.pending.promptId);
  // four players: the attack needs a defender before it counts as declared
  await expect.poll(async () => {
    const p = (await promptView(page))?.pending;
    if (p?.kind === 'chooseTargets') return 'defender';
    return p?.kind === 'priority' && p.combat?.declared.includes(bears[0]!.id) ? 'declared' : 'waiting';
  }, { timeout: 20_000 }).not.toBe('waiting');
  const now = (await promptView(page))!.pending;
  if (now.kind === 'chooseTargets') {
    const ai1 = await seat(page, 'AI 1');
    expect(now.candidates.length).toBe(3);           // the three opponents
    expect(now.candidates).toContain(ai1.id);
    await answer(page, { type: 'object', objectId: ai1.id }, now.promptId);
  }

  const declared = await waitForPrompt(page, 'priority', p => p.combat?.declared.includes(bears[0]!.id) ?? false);

  // it stands in my half of the gap across the table, with an arrow at the player it attacks
  await boardAtRest(page);
  const arrows = () => page.evaluate(() => window.__night!.scene().arrows);
  expect(await arrows()).toEqual([{ kind: 'attack', from: bears[0]!.id, to: (await seat(page, 'AI 1')).id }]);
  const { x, y } = (await page.evaluate(id =>
    window.__night!.scene().actors.find(a => a.objectId === id), bears[0]!.id))!;
  const gap = gapRect();
  expect(y).toBeGreaterThan(MIDDLE.y);
  expect(y).toBeLessThan(gap.y + gap.h);
  expect(x).toBeLessThan(MIDDLE.x);

  await answer(page, { type: 'confirm', value: true }, declared.pending.promptId);   // done declaring

  await passUntil(page, async () => (await seat(page, 'AI 1')).life === 38);
  expect((await seat(page, 'AI 2')).life).toBe(40);
  expect((await seat(page, 'AI 3')).life).toBe(40);
  expect((await cards(page, 'Grizzly Bears', { zone: 'battlefield', seat: 'Hero' })).length).toBe(2);
  await passUntil(page, async () => (await page.locator('.ribbon').textContent())!.includes('Second main'));
  await expect.poll(arrows, { message: 'the arrow goes with the combat' }).toEqual([]);
  const final = (await snapshot(page))!;
  expect(final.counters.divergences).toBe(0);
  expect(final.counters.resyncs).toBe(0);
});
