// The scenario harness's Playwright half (docs/plans/2026-12-12-scenario-harness.md
// §6). A scenario spec opens a scripted board by name and then plays one short,
// known line on it, referring to cards the way the scenario file does: by name,
// zone and seat.
//
// Everything here hard-asserts. The board is the same on every run, so nothing in
// a scenario spec is chance and nothing goes through coverageGoal (which exists
// for the shuffled-game specs).
//
// Needs the scenario stack: `npm run scenario:up` (XMage in test mode, the
// bridge with scenarios enabled, the client's dev server).

import { expect, type Page } from '@playwright/test';
import type { NightCard, NightPromptView, NightSeat } from '@night/core/harness';
import type { AnswerValue, Prompt, Zone } from '@night/core/protocol/protocol';
import { attachConsole, promptView, snapshot, waitForBoard } from './driver';

const READY_MS = 60_000;     // a turn-2 scenario plays a whole round first (~11 s)
const STEP_MS = 20_000;      // one step of a line: a prompt arriving, a spell resolving

type PromptOf<K extends Prompt['kind']> = Extract<Prompt, { kind: K }>;

/** Open `/?scenario=<name>` and resolve once the board is the one the file
 *  describes and the hero has a prompt to answer. */
export async function openScenario(page: Page, name: string): Promise<void> {
  attachConsole(page, name);
  await page.goto(`/?scenario=${name}`);
  await expect.poll(async () => {
    const s = (await snapshot(page).catch(() => null))?.scenario;
    // a refusal will never turn into ready: fail now, with the bridge's reason
    if (s?.error != null) throw new Error(`scenario ${name} refused: ${s.error}`);
    return s?.ready ?? false;
  }, { timeout: READY_MS, message: `scenario ${name} never became ready` }).toBe(true);
  expect((await snapshot(page))!.scenario!.problems, 'the board is the one the file describes').toEqual([]);
  await waitForBoard(page, STEP_MS);
  await expect.poll(async () => (await snapshot(page))!.promptKind, { timeout: STEP_MS }).not.toBeNull();
}

export interface CardFilter { zone?: Zone; seat?: string }

/** The cards of this name the hero can see, optionally narrowed by zone and seat. */
export async function cards(page: Page, name: string, where: CardFilter = {}): Promise<NightCard[]> {
  const all = await page.evaluate(() => window.__night!.cards());
  return all.filter(c => c.name === name
    && (where.zone === undefined || c.zone === where.zone)
    && (where.seat === undefined || c.seat === where.seat));
}

/** One such card; fails if there is none. */
export async function card(page: Page, name: string, where: CardFilter = {}): Promise<NightCard> {
  const found = await cards(page, name, where);
  expect(found.length, `${name} in ${where.seat ?? 'any seat'}'s ${where.zone ?? 'any zone'}`).toBeGreaterThan(0);
  return found[0]!;
}

/** Poll until `count` cards of this name are where the filter says. */
export async function expectCards(page: Page, name: string, where: CardFilter, count: number): Promise<void> {
  await expect.poll(async () => (await cards(page, name, where)).length, {
    timeout: STEP_MS,
    message: `${count} × ${name} in ${where.seat ?? 'any seat'}'s ${where.zone ?? 'any zone'}`,
  }).toBe(count);
}

export async function seat(page: Page, name: string): Promise<NightSeat> {
  const found = (await page.evaluate(() => window.__night!.seats())).find(s => s.name === name);
  expect(found, `seat ${name}`).toBeDefined();
  return found!;
}

// ── paying costs ─────────────────────────────────────────────────────────────
// The table client pays a cost by itself (its auto-mana solver); the classic
// client leaves the payMana prompt up for the player. A spec is about the line,
// not about tapping lands, so the waits below pay any cost that is still standing
// after the client has had its chance: one untried source per ask, as a board
// click would. Every click names its prompt, so one the client's own solver
// answers first drops ours.

const AUTO_PAY_GRACE_MS = 1500;
const paying = new WeakMap<Page, { promptId: number; since: number; remaining: string; tried: Set<string> }>();

async function payIfLeftStanding(page: Page): Promise<void> {
  const snap = await snapshot(page);
  const view = await promptView(page);
  if (snap === null || view === null || view.pending.kind !== 'payMana' || snap.inflight) return;
  const p = view.pending;
  let st = paying.get(page);
  if (st === undefined || st.promptId !== p.promptId) {
    // a fresh ask: keep what was tried only while the cost has not moved
    const tried = st !== undefined && st.remaining === p.remaining ? st.tried : new Set<string>();
    st = { promptId: p.promptId, since: Date.now(), remaining: p.remaining, tried };
    paying.set(page, st);
    if (tried.size === 0) return;                    // first sight of this cost: the client's turn
  }
  if (st.tried.size === 0 && Date.now() - st.since < AUTO_PAY_GRACE_MS) return;
  const source = (p.sources ?? []).find(id => !view.cantPay.includes(id) && !st.tried.has(id));
  expect(source, `a mana source left to pay ${p.remaining}`).toBeDefined();
  st.tried.add(source!);
  await click(page, source!, p.promptId);
}

/** Wait for a prompt of this kind (and, optionally, one that satisfies `when`),
 *  settled — not one we have already answered and are waiting on. */
export async function waitForPrompt<K extends Prompt['kind']>(
  page: Page, kind: K, when: (p: PromptOf<K>) => boolean = () => true,
): Promise<NightPromptView & { pending: PromptOf<K> }> {
  let view: NightPromptView | null = null;
  await expect.poll(async () => {
    if (kind !== 'payMana') await payIfLeftStanding(page);
    const snap = await snapshot(page);
    view = await promptView(page);
    if (snap === null || snap.inflight || view === null || view.pending.kind !== kind) {
      return `${view?.pending.kind ?? 'no prompt'}${snap?.inflight ? ' (answer in flight)' : ''}`;
    }
    return when(view.pending as PromptOf<K>) ? 'ok' : `${kind}, but not the one waited for`;
  }, { timeout: STEP_MS, message: `waiting for a ${kind} prompt` }).toBe('ok');
  return view! as NightPromptView & { pending: PromptOf<K> };
}

// Every action names the prompt it was decided for, so a prompt that superseded
// in between drops the action instead of taking it (the harness's stale rule).

export const click = (page: Page, objectId: string, promptId: number): Promise<void> =>
  page.evaluate(([o, p]) => { window.__night!.click(o, p); }, [objectId, promptId] as [string, number]);

export const answer = (page: Page, value: AnswerValue, promptId: number): Promise<void> =>
  page.evaluate(([v, p]) => { window.__night!.answer(v, p); }, [value, promptId] as [AnswerValue, number]);

export const pass = (page: Page, promptId: number): Promise<void> =>
  page.evaluate(p => { window.__night!.pass(p); }, promptId);

/** Cast a card from the hero's hand at a priority prompt. Resolves when the spell
 *  is on the stack or, for a spell that asks something first (targets, modes),
 *  when that ask is up. The cost is paid along the way (see above). */
export async function castFromHand(page: Page, name: string): Promise<void> {
  const inHand = await card(page, name, { zone: 'hand' });
  const prompt = await waitForPrompt(page, 'priority', p => p.playable[inHand.id] !== undefined);
  await click(page, inHand.id, prompt.pending.promptId);
  await expect.poll(async () => {
    await payIfLeftStanding(page);
    const snap = (await snapshot(page))!;
    if (snap.inflight || snap.promptKind === 'payMana') return 'paying';
    const onStack = (await cards(page, name, { zone: 'stack' })).length > 0;
    return onStack || snap.promptKind !== 'priority' ? 'cast' : 'waiting';
  }, { timeout: STEP_MS, message: `casting ${name}` }).toBe('cast');
}

/** Pass priority until `done()` holds — letting a spell resolve, or combat run
 *  its steps. Bounded: a line that needs more passes than this is not the line
 *  the spec thinks it is. It only ever passes a plain priority prompt; anything
 *  else that comes up (and isn't what `done` waits for) times the step out. */
export async function passUntil(page: Page, done: () => Promise<boolean>, maxPasses = 8): Promise<void> {
  let lastPassed = -1;
  for (let passes = 0; ; passes++) {
    let next = null as "done" | number | null;
    await expect.poll(async () => {
      // The prompt is read before `done` is asked, never after: read the other way
      // round, the very prompt `done` is waiting for can arrive in between and be
      // taken for one more priority prompt to pass.
      await payIfLeftStanding(page);
      const snap = (await snapshot(page))!;
      if (await done()) { next = 'done'; return true; }
      if (snap.inflight || snap.promptKind !== 'priority' || snap.promptId === lastPassed) return false;
      next = snap.promptId;
      return true;
    }, {
      timeout: STEP_MS,
      message: `after ${passes} pass(es): neither the expected result nor a priority prompt to pass`,
    }).toBe(true);
    if (next === 'done') return;
    expect(passes, 'passes of priority before the expected result').toBeLessThan(maxPasses);
    lastPassed = next as number;
    await pass(page, lastPassed);
  }
}
