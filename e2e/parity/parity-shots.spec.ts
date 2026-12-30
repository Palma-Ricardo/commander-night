// Pictures of the same board from the 2D and the 3D table, for a person to compare
// (`npm run e2e:parity`; it needs the scenario stack). No pixel is asserted.
//
// Seats are dealt at random, so two games never look alike. Each pair is therefore one
// game: the board is played to a state, and the page is loaded again in each renderer,
// which resumes the game where it was. In 2D too, because a load forgets some things
// (the log, the arrow from an ability to its source).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import {
  answer, card, cards, castFromHand, click, expectCards, openScenario, passUntil, waitForPrompt,
} from '../scenario';
import { boardAtRest, snapshot, waitForBoard } from '../driver';
import { WEBGL2 } from '../target';

const STEP_MS = 20_000;
const MINE = { zone: 'battlefield', seat: 'Hero' } as const;
const shot = (name: string): string =>
  path.join(path.dirname(fileURLToPath(import.meta.url)), `../artifacts/e4a-parity-${name}.png`);

test.use({ viewport: { width: 1600, height: 900 }, launchOptions: { args: WEBGL2 } });

interface FarSeat { id: string; name: string; key: string }

/** The opponent across from the hero, and the key that turns the camera to their seat.
 *  Seats go around the table against the order of the list (layout/world.ts), the hero
 *  first; the second is the far one on the hero's own side. */
async function farSeat(page: Page): Promise<FarSeat> {
  const seats = await page.evaluate(() => window.__night!.seats());
  const me = seats.findIndex(s => s.name === 'Hero');
  const { id, name } = seats[(me + seats.length - 1) % seats.length]!;
  return { id, name, key: '2' };
}

/** The whole table and the far seat, each once the picture stops changing. */
async function shoot(page: Page, board: string, far: FarSeat, renderer: '2d' | '3d'): Promise<void> {
  await page.mouse.move(2, 450);                         // over no card
  await page.waitForLoadState('networkidle');            // card art
  for (const [key, name] of [['0', board], [far.key, `${board}-far`]] as const) {
    await page.keyboard.press(key);
    await boardAtRest(page);
    let last = await page.screenshot();
    for (let i = 0; i < 20; i++) {                       // a prompt's glow may never rest
      const next = await page.screenshot({ path: shot(`${name}-${renderer}`) });
      if (next.equals(last)) break;
      last = next;
    }
  }
}

async function shootPair(page: Page, board: string, far: FarSeat): Promise<void> {
  const { gameId, promptId } = (await snapshot(page))!;
  const load = async (renderer: '2d' | '3d'): Promise<void> => {
    await page.evaluate(q => { history.replaceState(null, '', q); }, `/?renderer=${renderer}`);
    await page.reload();
    await waitForBoard(page, STEP_MS);
    await expect.poll(async () => (await snapshot(page))!.promptId, { timeout: STEP_MS }).toBe(promptId);
    expect((await snapshot(page))!.gameId).toBe(gameId);
    await expect.poll(() => page.evaluate(() => window.__night!.renderer), { timeout: STEP_MS }).toBe(renderer);
  };
  // The first load may still be sent log lines, the ones after it are not: without this
  // the two pictures would show different logs.
  await load('2d');
  for (const renderer of ['2d', '3d'] as const) {
    await load(renderer);
    await shoot(page, board, far, renderer);
  }
}

async function open(page: Page): Promise<FarSeat> {
  await openScenario(page, 'parity');
  // With little left to do Auto Pass would let the spells resolve.
  await page.evaluate(() => { window.__night!.setSetting('autoPass', false); });
  return farSeat(page);
}

const target = async (page: Page, objectId: string): Promise<void> => {
  const ask = await waitForPrompt(page, 'chooseTargets');
  await answer(page, { type: 'object', objectId }, ask.pending.promptId);
};

/** Go to combat and declare these attackers against a player, without confirming. */
async function attack(page: Page, attackers: string[], player: string): Promise<number> {
  await passUntil(page, async () => (await snapshot(page))!.combatRole === 'attackers');
  let promptId = (await waitForPrompt(page, 'priority', p => p.combat?.role === 'attackers')).pending.promptId;
  for (const id of attackers) {
    await click(page, id, promptId);
    await target(page, player);
    promptId = (await waitForPrompt(page, 'priority', p => p.combat?.declared.includes(id) ?? false)).pending.promptId;
  }
  return promptId;
}

test('busy: tapped, attacking and countered permanents', async ({ page }) => {
  const far = await open(page);
  // One of the far seat's Beetles, tapped by the Icy Manipulator.
  const icy = (await card(page, 'Icy Manipulator', MINE)).id;
  const beetle = (await card(page, 'Clockwork Beetle', { zone: 'battlefield', seat: far.name })).id;
  const priority = await waitForPrompt(page, 'priority', p => p.playable[icy] !== undefined);
  await click(page, icy, priority.pending.promptId);
  await target(page, beetle);
  await passUntil(page, async () =>
    (await cards(page, 'Clockwork Beetle', { seat: far.name })).some(c => c.id === beetle && c.tapped));

  const attackers = [
    ...await cards(page, 'Grizzly Bears', MINE), ...await cards(page, 'Clockwork Beetle', MINE),
  ].map(c => c.id);
  const promptId = await attack(page, attackers, far.id);
  await answer(page, { type: 'confirm', value: true }, promptId);
  await waitForPrompt(page, 'priority', p => p.promptId !== promptId);
  await shootPair(page, 'busy', far);
});

test('attachment: an Aura on an opponent\'s creature', async ({ page }) => {
  const far = await open(page);
  await castFromHand(page, 'Pacifism');
  await target(page, (await card(page, 'Hill Giant', { zone: 'battlefield', seat: far.name })).id);
  await passUntil(page, async () => (await cards(page, 'Pacifism', { zone: 'battlefield' })).length === 1);
  await waitForPrompt(page, 'priority');
  await shootPair(page, 'attachment', far);
});

test('target: a spell on the stack with its arrow', async ({ page }) => {
  const far = await open(page);
  await castFromHand(page, 'Lightning Bolt');
  await target(page, (await card(page, 'Hill Giant', { zone: 'battlefield', seat: far.name })).id);
  await expectCards(page, 'Lightning Bolt', { zone: 'stack' }, 1);
  await waitForPrompt(page, 'priority');
  await shootPair(page, 'target', far);
});

test('stack: a spell, and a target asked for over it', async ({ page }) => {
  const far = await open(page);
  await castFromHand(page, 'Opt');
  await expectCards(page, 'Opt', { zone: 'stack' }, 1);
  await castFromHand(page, 'Lightning Bolt');
  await waitForPrompt(page, 'chooseTargets');
  await shootPair(page, 'stack', far);
});

test('incoming: the damage warning on an attacked player', async ({ page }) => {
  const far = await open(page);
  await attack(page, [(await card(page, 'Hill Giant', MINE)).id], far.id);
  await expect.poll(() => page.evaluate(id =>
    window.__night!.scene().placards.find(p => p.playerId === id)!.chips, far.id), { timeout: STEP_MS }).toEqual(['⚔ 3']);
  await shootPair(page, 'incoming', far);
});
