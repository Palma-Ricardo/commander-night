// Touch play on a phone (mobile plan, docs/plans/2026-11-14-mobile.md). An
// emulated phone — real touch events, no mouse — plays a land through the client's
// own UI:
//
//   tap a playable hand card on the canvas → the inspect sheet opens with
//   Play → tap it → the card leaves the hand. The path a phone had no way
//   through before (casting was drag-only, and a finger press never armed the drag).
//
// It also checks that a long-press on a battlefield card opens the same sheet.
// Everything else (mulligan, other players'
// turns, combat) is coasted by the shared semantic driver, so the spec only
// drives by touch the thing it is about. Casting by tap is in
// scenarios/touch-cast.spec.ts: which spell a shuffled hand offers, and what it
// asks for, is chance.

import { expect, test, type Page } from '@playwright/test';
import type { Prompt } from '@night/core/protocol/protocol';
import type { SceneActor } from '@night/core/harness';
import { createLobby, openHome, repoFile, startGame, submitDeckAndReady } from './chrome';
import { coverageGoal } from './coverage';
import { attachConsole, driveGame, promptView, snapshot, waitForBoard } from './driver';
import { SHOTS } from './target';
import { expectLeftHand, handActors, PHONE, settle, tapVerb } from './touch';

const DECK = repoFile('bridge/src/test/resources/decks/upgrades_unleashed.dck');

test.use(PHONE);

/** A playable land in hand under a plain (non-combat) priority. */
function playableLand(p: Prompt, hand: SceneActor[]): SceneActor | undefined {
  if (p.kind !== 'priority' || p.combat !== undefined) return undefined;
  return hand.find(a => (p.playable[a.objectId!] ?? []).some(x => x.kind === 'play'));
}

/** Coast the game (the shared driver) until I hold plain priority with a playable
 *  land in hand — or the game ends / the deadline passes. */
async function coastToLand(page: Page, deadlineAt: number): Promise<boolean> {
  const seen = new Set<number>();
  while (Date.now() < deadlineAt) {
    let candidate: number | undefined;
    const r = await driveGame(page, {
      label: 'touch:play', deadlineAt, goalCombat: 0,
      stopWhen: snap => {
        if (snap.promptKind !== 'priority' || snap.combatRole !== null || snap.promptId === null) return false;
        if (seen.has(snap.promptId)) return false;
        candidate = snap.promptId;
        return true;
      },
    });
    if (r.over || !r.stopped || candidate === undefined) return false;
    seen.add(candidate);
    const view = await promptView(page);
    if (view === null || view.pending.promptId !== candidate) continue;   // superseded
    if (playableLand(view.pending, await handActors(page)) !== undefined) return true;
    // not this one: pass it the way the driver would, and keep coasting
    await page.evaluate(id => { window.__night?.pass(id); }, candidate);
  }
  return false;
}

/** Tap a playable land and press Play; the card must leave the hand. */
async function tapToPlay(page: Page): Promise<void> {
  const { pending } = (await promptView(page))!;
  const id = playableLand(pending, await handActors(page))!.objectId!;
  await tapVerb(page, id, /^Play$/, 'play');

  // A land may ask something as it comes in: once the ask it was played at is done
  // with, the driver answers until priority comes back, and the card must be gone.
  await expect.poll(async () => (await snapshot(page))!.promptId, {
    timeout: 30_000, message: 'the ask the land was played at is answered',
  }).not.toBe(pending.promptId);
  await driveGame(page, {
    label: 'touch:play:follow-up', deadlineAt: Date.now() + 60_000, goalCombat: 0,
    stopWhen: snap => snap.promptKind === 'priority',
  });
  await expectLeftHand(page, id);
}

test('touch: play a land and long-press a card on a phone', async ({ page }) => {
  test.setTimeout(20 * 60_000);
  attachConsole(page, 'touch');

  await openHome(page, 'TouchRicardo');
  await createLobby(page);
  await submitDeckAndReady(page, DECK);
  await expect(page.locator('.seat-ready')).toHaveCount(1, { timeout: 10_000 });
  await startGame(page);
  await waitForBoard(page, 120_000);

  const deadline = Date.now() + 15 * 60_000;

  // Step 1 needs the shuffle to hand the seat a land before the deadline. If none comes
  // up, the spec has nothing left to drive: it reports the goal (coverage.ts) and skips,
  // instead of failing on chance.

  // 1. a land, by tap → Play
  const land = await coastToLand(page, deadline);
  coverageGoal('a turn with a playable land', land, 'within 15 min');
  test.skip(!land, 'no playable land came up within 15 min');
  await tapToPlay(page);

  // 2. a long-press on a card of mine on the battlefield opens the sheet too
  await settle(page);
  const cdp = await page.context().newCDPSession(page);
  const longPress = async (r: { left: number; top: number; width: number; height: number }): Promise<void> => {
    const pt = [{ x: r.left + r.width / 2, y: r.top + r.height / 2 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt });
    await page.waitForTimeout(700);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const mine = (await page.evaluate(() => window.__night!.scene().actors))
    .find(a => a.zone === 'battlefield' && a.faceUp && (a.screen?.width ?? 0) > 8
      && a.screen!.left > 0 && a.screen!.top > 0
      && a.screen!.left + a.screen!.width < PHONE.viewport.width && a.screen!.top + a.screen!.height < PHONE.viewport.height);
  coverageGoal('a card of mine on screen to long-press', mine !== undefined, 'on the battlefield');
  if (mine !== undefined) {
    await longPress(mine.screen!);
    await expect(page.getByTestId('inspect-sheet'), 'long-press opens the inspect sheet').toBeVisible();
    if (SHOTS !== undefined) await page.screenshot({ path: `${SHOTS}/touch-longpress.png` });
    await page.getByTestId('inspect-sheet').locator('.inspect-close').tap();
    await expect(page.getByTestId('inspect-sheet')).toBeHidden();
  }
});
