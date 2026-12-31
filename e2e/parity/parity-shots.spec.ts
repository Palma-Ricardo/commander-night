// Review shots: pictures of the table on a few set boards, for a person to look at
// (`npm run e2e:parity`; it needs the scenario stack). They are made from the state of a real
// game, and no pixel is asserted. Seats are dealt at random, so two runs never look alike.
//
// `e4-review-*`: a board as the whole table and as its far seat, viewed from that seat's own
// side. `e4b-*`: what only the free camera can see, and a far seat's view. `e4c-*`: the pile
// from three views, my hand on the table from two free poses, and a card held over the table on
// its way from the row.
//
// The name of the folder and the script is from when each board was shot on the 2D table too.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import type { ScenePose } from '@night/core/harness';
import {
  answer, card, cards, castFromHand, click, expectCards, openScenario, passUntil, waitForPrompt,
} from '../scenario';
import { boardAtRest, dragActor, MY_CHAIR, MY_MAT_X, snapshot } from '../driver';
import { WORLD } from '../../table/src/layout/world';
import { WORLD_HAND } from '../../table/src/layout/world-hand';

const STEP_MS = 20_000;
const MINE = { zone: 'battlefield', seat: 'Hero' } as const;
const artifact = (name: string): string =>
  path.join(path.dirname(fileURLToPath(import.meta.url)), `../artifacts/${name}.png`);

test.use({ viewport: { width: 1600, height: 900 } });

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

/** Resolves once no card on the table has art still to come: each one's lookup has ended, by
 *  a miss too, and no image is being decoded. The scene asks for an image in the same task
 *  that ends its lookup, so nothing falls between the two. The harness does not tell this, so
 *  it is read from the live scene through the dev server's modules, as in `outlastHoverRest`. */
const artSettled = async (page: Page): Promise<void> => {
  await expect.poll(() => page.evaluate(async () => {
    const loaded = (path: string) => performance.getEntriesByType('resource').map(e => e.name)
      .find(url => new URL(url).pathname === path)!;
    const { appScryfall } = await import(/* @vite-ignore */ loaded('/src/app.ts'));
    const scene = (await import(/* @vite-ignore */ loaded('/src/scene/TableScene.ts'))).getActiveScene();
    const images = Object.values(appScryfall.store.getState().images) as { status: string }[];
    return images.filter(i => i.status === 'loading').length
      + scene.textures.loading.size + scene.screenTextures.loading.size;
  }), { timeout: 60_000, message: 'card art still to come' }).toBe(0);
};

/** The page as it is, once the art is in and the picture stops changing. */
async function capture(page: Page, file: string): Promise<void> {
  await artSettled(page);
  await boardAtRest(page);
  let last = await page.screenshot();
  for (let i = 0; i < 20; i++) {                         // a prompt's glow may never rest
    const next = await page.screenshot({ path: file });
    if (next.equals(last)) break;
    last = next;
  }
}

const quiet = (page: Page): Promise<void> => page.mouse.move(2, 450);   // over no card

/** The whole table and the far seat. */
async function shoot(page: Page, board: string, far: FarSeat): Promise<void> {
  await quiet(page);
  for (const [key, name] of [['0', board], [far.key, `${board}-far`]] as const) {
    await page.keyboard.press(key);
    await capture(page, artifact(`e4-review-${name}`));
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
  await shoot(page, 'busy', far);
});

test('attachment: an Aura on an opponent\'s creature', async ({ page }) => {
  const far = await open(page);
  await castFromHand(page, 'Pacifism');
  await target(page, (await card(page, 'Hill Giant', { zone: 'battlefield', seat: far.name })).id);
  await passUntil(page, async () => (await cards(page, 'Pacifism', { zone: 'battlefield' })).length === 1);
  await waitForPrompt(page, 'priority');
  await shoot(page, 'attachment', far);
});

test('target: a spell on the stack with its arrow', async ({ page }) => {
  const far = await open(page);
  await castFromHand(page, 'Lightning Bolt');
  await target(page, (await card(page, 'Hill Giant', { zone: 'battlefield', seat: far.name })).id);
  await expectCards(page, 'Lightning Bolt', { zone: 'stack' }, 1);
  await waitForPrompt(page, 'priority');
  await shoot(page, 'target', far);
});

test('stack: a spell, and a target asked for over it', async ({ page }) => {
  const far = await open(page);
  await castFromHand(page, 'Opt');
  await expectCards(page, 'Opt', { zone: 'stack' }, 1);
  await castFromHand(page, 'Lightning Bolt');
  await waitForPrompt(page, 'chooseTargets');
  await shoot(page, 'stack', far);
});

test('incoming: the damage warning on an attacked player', async ({ page }) => {
  const far = await open(page);
  await attack(page, [(await card(page, 'Hill Giant', MINE)).id], far.id);
  await expect.poll(() => page.evaluate(id =>
    window.__night!.scene().placards.find(p => p.playerId === id)!.chips, far.id), { timeout: STEP_MS }).toEqual(['⚔ 3']);
  await shoot(page, 'incoming', far);
});

/** Where the free camera stands; the angles are in degrees. */
interface Stand { eye: ScenePose['eye']; yaw: number; pitch: number }

/** Take the free camera there. */
const stand = (page: Page, { eye, yaw, pitch }: Stand): Promise<void> => page.evaluate(
  pose => { window.__night!.scene().setPose!(pose); },
  { eye, yaw: yaw * Math.PI / 180, pitch: pitch * Math.PI / 180, fovY: 50 * Math.PI / 180 });

const FREE = {
  chair: { eye: { x: MY_MAT_X + 42, y: 1000, z: WORLD.h + 864 }, yaw: -18, pitch: -29 },   // over my own chair
  corner: { eye: { x: WORLD.w + 1884, y: 1500, z: WORLD.h + 2164 }, yaw: 46.5, pitch: -19 },    // the room, from a corner of it
};

test('free: the table and its room from two free poses, and a far seat from its own side', async ({ page }) => {
  const far = await open(page);
  await quiet(page);
  for (const [name, at] of Object.entries(FREE)) {
    await stand(page, at);
    await capture(page, artifact(`e4b-free-${name}`));
  }
  await page.keyboard.press(far.key);
  await capture(page, artifact('e4b-far-seat'));
});

test('pile: two spells at the center, from the whole table, my seat and a far one', async ({ page }) => {
  const far = await open(page);
  await castFromHand(page, 'Opt');
  await expectCards(page, 'Opt', { zone: 'stack' }, 1);
  await castFromHand(page, 'Lightning Bolt');
  await target(page, (await card(page, 'Hill Giant', { zone: 'battlefield', seat: far.name })).id);
  await expectCards(page, 'Lightning Bolt', { zone: 'stack' }, 1);
  await waitForPrompt(page, 'priority');
  await quiet(page);
  for (const [key, name] of [['0', 'table'], ['1', 'own'], [far.key, 'far']] as const) {
    await page.keyboard.press(key);
    await capture(page, artifact(`e4c-pile-${name}`));
  }
});

/** My hand on the table: from my chair, and from behind it. */
const HAND: Record<string, Stand> = {
  chair: { eye: MY_CHAIR, yaw: 0, pitch: -35 },
  behind: { eye: { x: MY_MAT_X, y: 700, z: WORLD_HAND.z + 1000 }, yaw: 0, pitch: -28 },
};

test('hand: the fan at my edge of the table, and a card held over it', async ({ page }) => {
  await open(page);
  await quiet(page);
  for (const [name, at] of Object.entries(HAND)) {
    await stand(page, at);
    await capture(page, artifact(`e4c-hand-${name}`));
  }

  await page.keyboard.press('1');
  await boardAtRest(page);
  const opt = (await card(page, 'Opt', { zone: 'hand' })).id;
  await dragActor(page, opt, { x: 0, y: -330 }, { drop: false });
  await capture(page, artifact('e4c-held'));
  // Back in the row before it is let go, so nothing is cast.
  await page.mouse.move(700, 860);
  await page.mouse.up();
});
