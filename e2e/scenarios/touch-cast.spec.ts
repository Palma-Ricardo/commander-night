// Casting by touch on a phone (docs/plans/2026-11-14-mobile.md): tap a hand card, press
// Cast in the sheet that opens, and the card leaves the hand. scenarios/touch-cast.yaml
// makes both spells castable on every run; the shuffled game of touch.spec.ts cannot.

import { expect, test } from '@playwright/test';
import { answer, card, cards, expectCards, openScenario, passUntil, waitForPrompt } from '../scenario';
import { expectLeftHand, PHONE, tapVerb } from '../touch';

test.use(PHONE);

test.beforeEach(async ({ page }) => {
  // Card art is not under test and Scryfall rate-limits: the cards show text frames.
  await page.route(url => url.hostname.endsWith('scryfall.com') || url.hostname.endsWith('scryfall.io'), route => route.abort());
  await openScenario(page, 'touch-cast');
});

test('touch: a creature is cast by tap', async ({ page }) => {
  const { id } = await card(page, 'Grizzly Bears', { zone: 'hand' });
  await waitForPrompt(page, 'priority', p => p.playable[id] !== undefined);
  await tapVerb(page, id, /^Cast$/, 'cast');
  await expectCards(page, 'Grizzly Bears', { zone: 'stack' }, 1);
  await expectLeftHand(page, id);
  await passUntil(page, async () => (await cards(page, 'Grizzly Bears', { zone: 'battlefield' })).length === 1);
});

test('touch: a spell with a target is cast by tap', async ({ page }) => {
  const { id } = await card(page, 'Lightning Bolt', { zone: 'hand' });
  const giant = await card(page, 'Hill Giant', { zone: 'battlefield', seat: 'AI 1' });
  await waitForPrompt(page, 'priority', p => p.playable[id] !== undefined);
  await tapVerb(page, id, /^Cast$/, 'cast-target');
  const ask = await waitForPrompt(page, 'chooseTargets');
  expect(ask.pending.candidates).toContain(giant.id);
  await answer(page, { type: 'object', objectId: giant.id }, ask.pending.promptId);
  // With no other instant to cast, Auto Pass may let it resolve at once.
  await passUntil(page, async () => (await cards(page, 'Hill Giant', { zone: 'graveyard' })).length === 1);
  await expectLeftHand(page, id);
});
