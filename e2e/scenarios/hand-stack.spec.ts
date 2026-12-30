// The hand and the stack on the 3D table (docs/plans/2026-12-28-expanded-client-design.md
// §6.4, E4c) against the real rules server: scenarios/dressing.yaml. The hero holds two Opts
// and a Counterspell, with four Islands to pay for all three. It is about the 3D table only,
// so the project configuration leaves this file out of a 2D run; `npm run e2e:scenarios:3d`
// has it.
//
// The presses, drags and clicks are the real mouse. A card of the stack is drawn twice, in the
// pile at the table's center (`world`) and on the screen (`screen`); so is one of my hand while
// the camera is free, in the fan at my edge and in the row. `pickAt` gives the one key of
// either, so every point on the table is taken where no card is drawn on the screen. Cards are
// found by name and zone, and nothing waits for a time.

import { expect, test, type Page } from '@playwright/test';
import type { SceneActor, ScenePose } from '@night/core/harness';
import {
  card, cards, castFromHand, expectCards, openScenario, passUntil, waitForPrompt,
} from '../scenario';
import { boardAtRest, cardUnder, snapshot } from '../driver';

const STEP_MS = 20_000;
const VIEW = { width: 1600, height: 900 };
const HAND = { zone: 'hand' } as const;
const STACK = { zone: 'stack' } as const;
/** A card of the pile, table units (layout/stack-pile.ts). */
const PILE_CARD = { w: 124, h: 173.6 };
/** Above the swap line, where a dragged card is the 3D one, and below the cast line. */
const HELD_Y = 640;
/** Above the cast line too. */
const CAST_Y = 450;

interface Point { x: number; y: number }

test.use({ viewport: VIEW });

test.beforeEach(async ({ page }) => {
  // Card art is not under test and Scryfall rate-limits: the cards show text frames.
  await page.route(url => url.hostname.endsWith('scryfall.com') || url.hostname.endsWith('scryfall.io'), route => route.abort());
  await openScenario(page, 'dressing');
  // With every Island tapped Auto Pass would let the spells resolve.
  await page.evaluate(() => { window.__night!.setSetting('autoPass', false); });
  await boardAtRest(page);
});

/** The one actor of an object, however often it is drawn. */
async function actorOf(page: Page, id: string): Promise<SceneActor> {
  const found = (await page.evaluate(() => window.__night!.scene().actors)).filter(a => a.objectId === id);
  expect(found, `one actor for ${id}`).toHaveLength(1);
  return found[0]!;
}

/** A point of this drawing of a card where a press reaches the card, with a pixel to spare on
 *  every side. For the drawing on the table, one with no card on the screen over it. */
async function pointOn(page: Page, id: string, drawing: 'screen' | 'world'): Promise<Point> {
  await boardAtRest(page);
  const at = await page.evaluate(([objectId, which]) => {
    const box = document.querySelector('canvas')!.getBoundingClientRect();
    const scene = window.__night!.scene();
    const actor = scene.actors.find(a => a.objectId === objectId)!;
    const rect = actor[which];
    if (rect === undefined) return null;
    const onScreen = scene.actors.filter(a => a.world !== undefined).map(a => a.screen!);
    const good = (x: number, y: number): boolean => scene.pickAt!({ x, y }) === actor.key
      && document.elementFromPoint(x + box.left, y + box.top)?.tagName === 'CANVAS'
      && (which === 'screen' || onScreen.every(r =>
        x < r.left || x > r.left + r.width || y < r.top || y > r.top + r.height));
    for (let y = Math.ceil(rect.top); y < rect.top + rect.height; y++) {
      for (let x = Math.ceil(rect.left); x < rect.left + rect.width; x += 2) {
        if ([[0, 0], [-1, 0], [1, 0], [0, -1], [0, 1]].every(([dx, dy]) => good(x + dx!, y + dy!))) {
          return { x: x + box.left, y: y + box.top };
        }
      }
    }
    return null;
  }, [id, drawing] as const);
  expect(at, `a point of the ${drawing} drawing that reaches the card`).not.toBeNull();
  return at!;
}

const frame = (page: Page): Promise<void> => page.evaluate(() =>
  new Promise<void>(done => { requestAnimationFrame(() => requestAnimationFrame(() => done())); }));

/** Take the free camera here, looking at the far side and `pitch` degrees up. */
const stand = (page: Page, eye: ScenePose['eye'], pitch: number): Promise<void> =>
  page.evaluate(pose => { window.__night!.scene().setPose!(pose); }, { eye, yaw: 0, pitch: pitch * Math.PI / 180, fovY: 1.247 });

/** Press at `from` and move up or down to `y` in steps. The button stays down. */
async function dragTo(page: Page, from: Point, y: number): Promise<Point> {
  await page.mouse.move(from.x, from.y);
  await frame(page);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(from.x, from.y + (y - from.y) * i / 10);
    await frame(page);
  }
  return { x: from.x, y };
}

/** Let go where nothing is to happen: the board is as it was, at the same ask. */
async function releaseForNothing(page: Page, id: string, promptId: number): Promise<void> {
  await page.mouse.up();
  await boardAtRest(page);
  expect((await cards(page, 'Opt', HAND)).map(c => c.id), 'still in the hand').toContain(id);
  expect(await cards(page, 'Opt', STACK)).toHaveLength(0);
  const now = (await snapshot(page))!;
  expect([now.promptId, now.inflight], 'nothing was answered').toEqual([promptId, false]);
}

/** Let go over the table: that very card is cast, and it alone. */
async function releaseToCast(page: Page, id: string): Promise<void> {
  await page.mouse.up();
  await expectCards(page, 'Opt', STACK, 1);
  await waitForPrompt(page, 'priority');
  const left = (await cards(page, 'Opt', HAND)).map(c => c.id);
  expect(left).toHaveLength(1);
  expect(left).not.toContain(id);
  await boardAtRest(page);
}

/** Both Opts on the stack; the ids there, the one cast first and so the lower one first. */
async function castBothOpts(page: Page): Promise<[string, string]> {
  await castFromHand(page, 'Opt');
  await expectCards(page, 'Opt', STACK, 1);
  const lower = (await card(page, 'Opt', STACK)).id;
  await castFromHand(page, 'Opt');
  await expectCards(page, 'Opt', STACK, 2);
  await waitForPrompt(page, 'priority');
  const upper = (await cards(page, 'Opt', STACK)).find(c => c.id !== lower)!.id;
  return [lower, upper];
}

test('a card dragged off the row is held under the pointer, and past the cast line it joins the pile', async ({ page }) => {
  const opt = (await card(page, 'Opt', HAND)).id;
  const { promptId } = (await waitForPrompt(page, 'priority')).pending;

  // ── between the two lines ──────────────────────────────────────────────────
  const held = await dragTo(page, await pointOn(page, opt, 'screen'), HELD_Y);
  const { screen, world } = await actorOf(page, opt);
  expect(world, 'a held card is drawn once').toBeUndefined();
  expect(Math.abs(screen!.left + screen!.width / 2 - held.x), 'under the pointer, across').toBeLessThan(1);
  expect(Math.abs(screen!.top + screen!.height / 2 - held.y), 'and up').toBeLessThan(1);
  await releaseForNothing(page, opt, promptId);

  // ── over the cast line ─────────────────────────────────────────────────────
  await dragTo(page, await pointOn(page, opt, 'screen'), CAST_Y);
  await releaseToCast(page, opt);
  const spell = await actorOf(page, (await card(page, 'Opt', STACK)).id);
  expect(spell.world, 'it lies in the pile').toBeDefined();
  const placards = await page.evaluate(() => window.__night!.scene().placards);
  expect(placards).toHaveLength(4);
  for (const { playerId, rect } of placards) {
    const apart = rect.x >= spell.x + PILE_CARD.w / 2 || rect.x + rect.w <= spell.x - PILE_CARD.w / 2
      || rect.y >= spell.y + PILE_CARD.h / 2 || rect.y + rect.h <= spell.y - PILE_CARD.h / 2;
    expect(apart, `the placard of ${playerId} is clear of the pile`).toBe(true);
  }
});

test('a buried spell is targeted by a click on its strip in the pile', async ({ page }) => {
  // A spell has an id of its own while it is on the stack; its card keeps this one. The first
  // of the name is the one castFromHand takes first.
  const lowerCard = (await card(page, 'Opt', HAND)).id;
  const [lower, upper] = await castBothOpts(page);
  const tab = page.locator('[data-table="stack-tab"]');
  await tab.click();
  await expect.poll(() => page.evaluate(() => window.__night!.scene().stackShown)).toBe(false);

  await castFromHand(page, 'Counterspell');
  const ask = await waitForPrompt(page, 'chooseTargets');
  expect([...ask.pending.candidates].sort()).toEqual([lower, upper].sort());
  await expect.poll(() => page.evaluate(() => window.__night!.scene().stackShown),
    { message: 'the ask brings the pile on the screen back' }).toBe(true);

  // Spread for the choice, it covers the pile at my own seat. From here the pile is below it.
  await stand(page, { x: 1258, y: 600, z: 1300 }, -40);
  const at = await pointOn(page, lower, 'world');
  await page.mouse.click(at.x, at.y);
  await waitForPrompt(page, 'priority');
  await expectCards(page, 'Counterspell', STACK, 1);

  // One pass resolves the Counterspell: the lower Opt is countered and the other still waits.
  await passUntil(page, async () => (await cards(page, 'Opt', { zone: 'graveyard' })).length > 0, 1);
  expect((await cards(page, 'Opt', { zone: 'graveyard' })).map(c => c.id)).toEqual([lowerCard]);
  expect((await cards(page, 'Opt', STACK)).map(c => c.id)).toEqual([upper]);
});

test('with the camera free the hand is on the table too, and a card is cast from there', async ({ page }) => {
  const opt = (await card(page, 'Opt', HAND)).id;
  const { promptId } = (await waitForPrompt(page, 'priority')).pending;
  expect((await actorOf(page, opt)).world, 'at a preset view the row is the only drawing').toBeUndefined();
  await stand(page, { x: 658, y: 420, z: 2100 }, -35);
  await expect.poll(async () => (await actorOf(page, opt)).world, { timeout: STEP_MS }).toBeDefined();

  const from = await pointOn(page, opt, 'world');
  await dragTo(page, from, from.y - 20);
  await releaseForNothing(page, opt, promptId);

  const again = await pointOn(page, opt, 'world');
  await dragTo(page, again, again.y - 150);
  await releaseToCast(page, opt);
});

test('the row makes way while the right button looks around, and is back when it is let go', async ({ page }) => {
  const opt = (await card(page, 'Opt', HAND)).id;
  const at = await pointOn(page, opt, 'screen');
  await page.mouse.move(700, 420);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(900, 420);
  await expect.poll(() => cardUnder(page, at), { timeout: STEP_MS }).not.toBe(opt);
  // The table is not at rest while the button is down: its text waits for that. So, frames.
  for (let i = 0; i < 10; i++) {
    await frame(page);
    expect(await cardUnder(page, at), 'for as long as it is held').not.toBe(opt);
  }
  await page.mouse.up({ button: 'right' });
  await expect.poll(() => cardUnder(page, at), { timeout: STEP_MS }).toBe(opt);
});

test('the pile turns to whoever looks at it: from a far seat the buried card still peeks out above', async ({ page }) => {
  const [lower, upper] = await castBothOpts(page);
  const tops = async (): Promise<[number, number]> => {
    await boardAtRest(page);
    return [(await actorOf(page, lower)).world!.top, (await actorOf(page, upper)).world!.top];
  };
  const [lowerHome, upperHome] = await tops();
  expect(lowerHome, 'from my own seat').toBeLessThan(upperHome);

  await page.keyboard.press('2');
  await expect.poll(() => page.evaluate(() => window.__night!.scene().camera!.view), { timeout: STEP_MS }).toBe('seat:1');
  const [lowerFar, upperFar] = await tops();
  expect((await page.evaluate(() => window.__night!.scene().camera!.pose))!.yaw).toBeCloseTo(Math.PI, 9);
  expect(lowerFar, 'and from across the table').toBeLessThan(upperFar);
});
