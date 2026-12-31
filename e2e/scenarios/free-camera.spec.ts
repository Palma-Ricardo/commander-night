// The free camera (docs/plans/2026-12-28-expanded-client-design.md §6.4, E4b) on a real
// board: scenarios/parity.yaml.
//
// What makes it deterministic: the hero holds priority on their own turn and never answers,
// so no card moves and the camera has no reason to. Their seat is a near one, which the
// followed view shows by a preset: no pose, and a yaw of 0. Who sits where differs from run
// to run, so every card is found by name and every point is read from the scene. The seats
// hold cards of the same names, so what a right-click opened is told by the card's id. Nothing
// waits for a time: a moved camera is polled for, a finished move is the scene's own rest
// signal, and "nothing happens" is given frames.

import { expect, test, type Page } from '@playwright/test';
import type { NightScene, ScenePose } from '@night/core/harness';
import { card, openScenario } from '../scenario';
import { boardAtRest, cardUnder } from '../driver';
import { LOOK_RAD_PER_PX, LOOK_WHEEL_STEP } from '../../table/src/scene/look';

const STEP_MS = 20_000;
const VIEW = { width: 1600, height: 900 };
const START = { x: 700, y: 420 };

type Camera = NonNullable<NightScene['camera']>;

test.use({ viewport: VIEW });

test.beforeEach(async ({ page }) => {
  // Card art is not under test and Scryfall rate-limits: the cards show text frames.
  await page.route(url => url.hostname.endsWith('scryfall.com') || url.hostname.endsWith('scryfall.io'), route => route.abort());
  await openScenario(page, 'parity');
  await boardAtRest(page);
});

const cameraOf = (page: Page): Promise<Camera> => page.evaluate(() => window.__night!.scene().camera!);

const frames = (page: Page, n: number): Promise<void> => page.evaluate(async count => {
  for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame);
}, n);

/** Resolves once the camera stands still. The table itself is not at rest while the right
 *  button is down (`boardAtRest`): its text waits for that. */
async function cameraAtRest(page: Page): Promise<Camera> {
  await expect.poll(async () => {
    const before = await cameraOf(page);
    await frames(page, 5);
    return JSON.stringify(await cameraOf(page)) === JSON.stringify(before);
  }, { timeout: STEP_MS }).toBe(true);
  return cameraOf(page);
}

/** The followed view of the hero's seat, which every test starts from. */
async function home(page: Page): Promise<Camera> {
  const camera = await cameraOf(page);
  expect(camera.view).toBe('seat:0');
  expect([camera.pose, camera.free], 'a near seat is shown by a preset').toEqual([undefined, undefined]);
  return camera;
}

/** Hold the right button on the table and move it `dx` px across; the pose once the camera
 *  has turned that far. The button stays down. */
async function lookAcross(page: Page, dx: number): Promise<ScenePose> {
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, START),
    'the press reaches the table').toBe('CANVAS');
  await page.mouse.move(START.x, START.y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(START.x + dx, START.y);
  await expect.poll(async () => (await cameraOf(page)).free, { timeout: STEP_MS }).toBe(true);
  const { pose } = await cameraOf(page);
  expect(Math.abs(pose!.yaw - -dx * LOOK_RAD_PER_PX), `yaw ${pose!.yaw} after ${dx} px`).toBeLessThan(1e-6);
  return pose!;
}

/** The middle of a card on the table, as the live camera projects it. Fails unless that is
 *  in the window, on the canvas, and picks the very card. */
async function middleOf(page: Page, objectId: string): Promise<{ x: number; y: number }> {
  const at = await page.evaluate(id => {
    const box = document.querySelector('canvas')!.getBoundingClientRect();
    const scene = window.__night!.scene();
    const { x, y } = scene.toScreen!(scene.actors.find(a => a.objectId === id)!)!;
    return { x: x + box.left, y: y + box.top };
  }, objectId);
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, at),
    'the card is in the window, under no panel').toBe('CANVAS');
  expect(await cardUnder(page, at), 'the card drawn there is the one picked').toBe(objectId);
  return at;
}

const sheet = (page: Page) => page.getByTestId('inspect-sheet');

/** Right-click a card without moving, with the real mouse: the sheet of that very card opens,
 *  not of another by its name. */
async function inspect(page: Page, { id, name }: { id: string; name: string }): Promise<void> {
  const at = await middleOf(page, id);
  await page.mouse.click(at.x, at.y, { button: 'right' });
  const dialog = sheet(page).getByRole('dialog', { name });
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAttribute('data-object-id', id);
}

test('the right button held turns the camera, cards are picked where they are drawn, and Esc glides home', async ({ page }) => {
  const before = await home(page);
  await lookAcross(page, 200);
  await page.mouse.up({ button: 'right' });
  await boardAtRest(page);
  await expect(sheet(page), 'a look is no right-click').toHaveCount(0);

  const looking = await cameraOf(page);
  expect(looking.free, 'the camera stays where it was let go').toBe(true);
  for (const name of ['Hill Giant', 'Clockwork Beetle', 'Icy Manipulator', 'Prodigal Pyromancer']) {
    await middleOf(page, (await card(page, name, { zone: 'battlefield', seat: 'Hero' })).id);
  }

  await page.keyboard.press('Escape');
  await expect.poll(async () => (await cameraOf(page)).free, { timeout: STEP_MS }).toBeUndefined();
  await boardAtRest(page);
  expect(await cameraOf(page), 'the followed view again, and no pose').toEqual(before);
});

/** The table point in the middle of the window, found through the scene's own `toScreen`. */
const middleOfView = (page: Page): Promise<{ x: number; y: number }> => page.evaluate(() => {
  const { width, height } = document.querySelector('canvas')!.getBoundingClientRect();
  const toScreen = window.__night!.scene().toScreen!;
  let x = 0, y = 0;
  for (let i = 0; i < 30; i++) {   // Newton's method
    const at = toScreen({ x, y })!, right = toScreen({ x: x + 1, y })!, down = toScreen({ x, y: y + 1 })!;
    const a = right.x - at.x, b = down.x - at.x, c = right.y - at.y, d = down.y - at.y;
    const dx = width / 2 - at.x, dy = height / 2 - at.y;
    x += (d * dx - b * dy) / (a * d - b * c);
    y += (a * dy - c * dx) / (a * d - b * c);
  }
  return { x, y };
});

/** How far from the middle of the window a table point is drawn, in px. */
const fromMiddle = (page: Page, point: { x: number; y: number }): Promise<number> => page.evaluate(p => {
  const { width, height } = document.querySelector('canvas')!.getBoundingClientRect();
  const at = window.__night!.scene().toScreen!(p)!;
  return Math.hypot(at.x - width / 2, at.y - height / 2);
}, point);

test('a look turns about the table point in the middle of the window, which stays there', async ({ page }) => {
  await home(page);
  const pivot = await middleOfView(page);
  const offMiddle = (): Promise<number> => fromMiddle(page, pivot);
  expect(await offMiddle(), 'the point is the one in the middle').toBeLessThan(0.01);
  let from = await lookAcross(page, 100);
  expect(await offMiddle(), 'after the first turn').toBeLessThan(2);
  for (const [dx, dy] of [[-250, 0], [-250, 60], [180, -40]] as const) {
    await page.mouse.move(START.x + dx, START.y + dy);
    const yaw = -dx * LOOK_RAD_PER_PX;
    await expect.poll(async () => Math.abs((await cameraOf(page)).pose!.yaw - yaw), { timeout: STEP_MS }).toBeLessThan(1e-6);
    const { pose } = await cameraOf(page);
    expect(pose!.eye, 'the eye goes around').not.toEqual(from.eye);
    expect(await offMiddle(), `at ${dx}, ${dy}`).toBeLessThan(2);
    from = pose!;
  }
  await page.mouse.up({ button: 'right' });
});

test('a right-click that does not move inspects the card, at home and from a free pose', async ({ page }) => {
  const before = await home(page);
  const giant = await card(page, 'Hill Giant', { zone: 'battlefield', seat: 'Hero' });
  await inspect(page, giant);
  await page.keyboard.press('Escape');   // the sheet's own
  await expect(sheet(page)).toHaveCount(0);
  expect(await cameraOf(page), 'the camera was left alone').toEqual(before);

  await lookAcross(page, 200);
  await page.mouse.up({ button: 'right' });
  await boardAtRest(page);
  await inspect(page, giant);
});

test('Esc with the button still down ends the free camera, whatever the pointer does next', async ({ page }) => {
  const before = await home(page);
  await lookAcross(page, 200);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await cameraOf(page)).free, { timeout: STEP_MS }).toBeUndefined();
  // Each move gets frames of its own, as the camera takes the pointer's travel once a frame.
  for (let i = 1; i <= 10; i++) {
    await page.mouse.move(START.x + 200 + 15 * i, START.y + 10 * i);
    await frames(page, 2);
    expect((await cameraOf(page)).free, `after move ${i}`).toBeUndefined();
  }
  await boardAtRest(page);
  expect(await cameraOf(page), 'home, with the button still down').toEqual(before);
  await page.mouse.up({ button: 'right' });
  await frames(page, 5);
  await boardAtRest(page);
  expect(await cameraOf(page), 'and after it is up').toEqual(before);
  await expect(sheet(page), 'its release is no right-click').toHaveCount(0);
});

test('a notch of the wheel while looking moves the eye a step toward the middle of the window', async ({ page }) => {
  await home(page);
  await lookAcross(page, 100);
  const from = (await cameraAtRest(page)).pose!;   // its picture slides to the middle first
  const middle = await middleOfView(page);
  await page.mouse.wheel(0, -100);
  await expect.poll(async () => (await cameraOf(page)).pose!.eye.y, { timeout: STEP_MS }).not.toBe(from.eye.y);
  const { pose: to } = await cameraOf(page);
  const { yaw, pitch } = from;
  const way = { x: middle.x - from.eye.x, y: -from.eye.y, z: middle.y - from.eye.z };
  const far = Math.hypot(way.x, way.y, way.z);
  for (const axis of ['x', 'y', 'z'] as const) {
    expect(to!.eye[axis] - from.eye[axis], `eye ${axis}`).toBeCloseTo(LOOK_WHEEL_STEP * way[axis] / far, 3);
  }
  expect(await fromMiddle(page, middle), 'what was in the middle still is').toBeLessThan(0.1);
  expect([to!.yaw, to!.pitch], 'it does not turn').toEqual([yaw, pitch]);
  await page.mouse.up({ button: 'right' });
});

test('W and the wheel move the camera without the right button, and Esc glides home', async ({ page }) => {
  const before = await home(page);
  await page.mouse.move(START.x, START.y);
  const middle = await middleOfView(page);
  await page.mouse.wheel(0, -200);
  await expect.poll(async () => (await cameraOf(page)).free, { timeout: STEP_MS }).toBe(true);
  const { pose: near } = await cameraAtRest(page);
  expect(await fromMiddle(page, middle), 'the wheel goes toward the middle of the window').toBeLessThan(0.1);

  await page.keyboard.down('w');
  await expect.poll(async () => (await cameraOf(page)).pose!.eye.z, { timeout: STEP_MS }).toBeLessThan(near!.eye.z - 100);
  await page.keyboard.up('w');
  await boardAtRest(page);
  const { pose: there } = await cameraOf(page);
  expect({ ...there!.eye, z: 0 }, 'over the ground, straight ahead').toEqual({ ...near!.eye, z: 0 });

  await page.keyboard.press('Escape');
  await expect.poll(async () => (await cameraOf(page)).free, { timeout: STEP_MS }).toBeUndefined();
  await boardAtRest(page);
  expect(await cameraOf(page), 'the followed view again').toEqual(before);
});

test('a far seat is viewed from its own side, and its cards are picked where they are drawn', async ({ page }) => {
  await home(page);
  // Seats go around the table against the order of the list, so the last before the hero is
  // the one across from them, which key 2 views.
  const far = await page.evaluate(() => {
    const names = window.__night!.seats().map(s => s.name);
    return names[(names.indexOf('Hero') + names.length - 1) % names.length]!;
  });
  // Every frame's yaw on the way there. How many there are depends on the machine.
  await page.evaluate(() => {
    const w = window as unknown as { swingYaws: number[] };
    w.swingYaws = [];
    const note = (): void => {
      const yaw = window.__night!.scene().camera!.pose?.yaw ?? 0;
      w.swingYaws.push(yaw);
      if (yaw !== Math.PI) requestAnimationFrame(note);
    };
    note();
  });
  await page.keyboard.press('2');
  await expect.poll(async () => (await cameraOf(page)).view, { timeout: STEP_MS }).toBe('seat:1');
  await boardAtRest(page);
  const { pose, free } = await cameraOf(page);
  expect(pose!.yaw).toBeCloseTo(Math.PI, 9);
  const swing = (await page.evaluate(() => (window as unknown as { swingYaws: number[] }).swingYaws))
    .filter(yaw => yaw !== 0 && yaw !== Math.PI);
  test.info().annotations.push({ type: 'coverage', description: `${swing.length} frames seen in the swing` });
  expect(swing, 'it goes there clockwise: the yaw only falls').toEqual([...swing].sort((a, b) => b - a));
  expect(swing.filter(yaw => yaw > 0 || yaw < -Math.PI)).toEqual([]);
  expect(free, 'a view, not the free camera').toBeUndefined();
  for (const name of ['Hill Giant', 'Sol Ring', 'Grizzly Bears', 'Clockwork Beetle', 'Forest']) {
    await middleOf(page, (await card(page, name, { zone: 'battlefield', seat: far })).id);
  }
  await inspect(page, await card(page, 'Hill Giant', { zone: 'battlefield', seat: far }));
});
