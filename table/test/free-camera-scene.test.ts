// Flying the camera over the 3D table, from the mouse and the keys to the pose, on a scene
// in node. What `mount` listens for is reported here by calling what it calls.

import type { GameState, StackItem } from '@night/core';
import type { PromptStoreState } from '@night/core/stores/prompt';
import { describe, expect, it, vi } from 'vitest';
import { camera, seatView, TABLE_VIEW, type CameraView } from '../src/camera/camera';
import { CAMERA_SWING_MS, poseOf, project, sameCamera, see, slidTo, unproject, type CameraPose } from '../src/camera/pose';
import type { Point } from '../src/layout/types';
import { seatLayouts } from '../src/layout/world';
import type { CardActor } from '../src/render/CardActor';
import { SETTLE_MS } from '../src/render/world3d/World3D';
import { mkCard, mkCreature, mkPerm, mkPlayer, mkState } from './helpers';
import { LOOK_WHEEL_STEP } from '../src/scene/look';
import type { TableScene } from '../src/scene/TableScene';
import { FREE_CENTER_MS } from '../src/tuning';
import { cardFace, mountScene, standInCanvas, world3d } from './scene-harness';

standInCanvas();

const VP = { w: 1920, h: 1080 };

/** p1 is me. The hand is too long to show all of it. */
const board = (active = 'p1'): GameState => {
  const s = mkState(['p1', 'p2', 'p3', 'p4'].map(id => mkPlayer(id, id, {
    human: id === 'p1', battlefield: [mkPerm(id, { ...mkCreature(), id: `${id}-bear` })],
  })), 'p1', { turn: { n: 1, activePlayerId: active, priorityPlayerId: active } });
  s.me.hand = Array.from({ length: 30 }, (_, i) => mkCard(`h${i}`, ['CREATURE'], { id: `h${i}` }));
  return s;
};

interface Glue {
  pointer?: Point; pointerOverKey?: string; hoveredKey?: string; previewActorKey?: string;
  lookDown(e: { button: number; pointerType: string }, p: Point): boolean;
  lookMove(e: { buttons: number }, p: Point): boolean;
  endLook(): void;
  tick(dtMs: number): void;
  handlePointerDown(): void;
  handleWheel(e: object): void;
  scrollHandBy(dir: number): boolean;
}

function fly() {
  const t = mountScene(cardFace(), { world: world3d(VP.w, VP.h) });
  const calls = { onInspect: vi.fn(), onObjectClick: vi.fn(), onObjectHover: vi.fn(), onFocusSeat: vi.fn(), onCameraView: vi.fn() };
  Object.assign(t.scene, calls);
  const glue = t.scene as unknown as Glue;
  t.scene.present(board());
  t.scene.showTable();
  const run = (ms: number, each = (): void => {}): void => { for (let i = 0; i < ms; i += 16) { glue.tick(16); each(); } };
  run(1000);
  const actor = (id: string): CardActor => [...t.inner.actors.values()].find(a => a.objectId === id)!;
  const middle = (id: string): Point => {
    const { left, top, width, height } = t.boundsOf(actor(id));
    return { x: left + width / 2, y: top + height / 2 };
  };
  const mouse = { button: 2, pointerId: 1, pointerType: 'mouse' };
  let last: Point = { x: 0, y: 0 };
  /** On a card, or on what is under the pointer on the table. In the order a browser and Pixi have it. */
  const on = (type: string, p: Point, buttons: number, id?: string): void => {
    const event = { ...mouse, buttons, global: p };
    if (id !== undefined) t.emit(actor(id), type, event);
    else t.inner.world.view.emit(type as 'pointerdown', event as never);
  };
  const press = (p: Point, id?: string): boolean => {
    last = p;
    glue.pointer = p;
    on('pointerdown', p, 2, id);
    glue.handlePointerDown();
    return glue.lookDown(mouse, p);
  };
  const move = (p: Point, buttons = 2): void => {
    last = p;
    glue.pointer = p;
    on('pointermove', p, buttons);
    glue.lookMove({ buttons }, p);
    glue.tick(16);
  };
  const release = (id?: string): void => {
    on('rightclick', last, 0, id);
    on('pointertap', last, 0, id);
    glue.endLook();
    glue.tick(16);
  };
  const pose = (): CameraPose | undefined => t.inner.director.cameraShot().pose;
  return { ...t, ...calls, glue, run, actor, middle, press, move, release, pose };
}
const TABLE = poseOf(camera(TABLE_VIEW, VP), VP);
/** The free camera taken from there, once it looks through the middle of the window. */
const CENTERED = slidTo(TABLE, VP, { x: 0, y: 0 });
const by = (p: Point, dx: number): Point => ({ x: p.x + dx, y: p.y });

describe('the right button', () => {
  it.each(['p1-bear', 'h0'])('inspects a card (%s) when let go within the slop', id => {
    const t = fly();
    const p = t.middle(id);
    t.press(p, id);
    t.move(by(p, 5));
    t.release(id);
    expect(t.onInspect.mock.calls.map(c => c[0])).toEqual([id]);
    expect(t.pose()).toBeUndefined();
  });

  it.each(['p1-bear', 'h0'])('looks around when it goes further, even back to the card (%s) it began on', id => {
    const t = fly();
    const p = t.middle(id);
    t.press(p, id);
    t.move(by(p, 7));
    expect(t.pose()!.yaw).toBeCloseTo(-0.028, 12);
    const middle = { x: VP.w / 2, y: VP.h / 2 }, felt = unproject(TABLE, VP, middle)!;
    const there = project(t.pose()!, VP, { x: felt.x, y: 0, z: felt.y })!;
    expect(there.x).toBeCloseTo(middle.x, 6);   // around what is in the middle of the window
    expect(there.y).toBeCloseTo(middle.y, 6);
    t.move(by(p, 1));
    t.release(id);
    expect(t.onInspect).not.toHaveBeenCalled();
    expect(t.onObjectClick).not.toHaveBeenCalled();
    expect(t.onFocusSeat).not.toHaveBeenCalled();
    expect(t.pose()!.yaw).toBeCloseTo(-0.004, 12);
    t.run(1000);
    expect(t.pose()!.yaw).toBeCloseTo(-0.004, 12);   // it stays where I left it
  });

  it('raises and previews nothing while it looks, and does again afterward', () => {
    const t = fly();
    const p = t.middle('p1-bear');
    t.press(by(p, -50));
    t.move(by(p, 50));
    t.move(p);
    t.emit(t.actor('h0'), 'pointerover', { buttons: 2, pointerType: 'mouse', global: p });
    t.run(2000);
    expect([t.glue.hoveredKey, t.glue.previewActorKey]).toEqual([undefined, undefined]);
    expect(t.onObjectHover).not.toHaveBeenCalled();
    t.release();
    (t.scene as unknown as { buttonHeld: boolean }).buttonHeld = false;
    const now = t.middle('p1-bear');
    t.move(now, 0);
    t.run(1000);
    expect(t.onObjectHover.mock.calls.map(c => c[0])).toEqual(['p1-bear']);
  });

  it('is not a right-click once a key or the wheel moved the camera under a still mouse', () => {
    for (const act of [
      (t: ReturnType<typeof fly>) => expect(t.scene.lookKey('KeyW', true)).toBe(true),
      (t: ReturnType<typeof fly>) => t.glue.handleWheel({ deltaY: -100, deltaX: 0, altKey: false, preventDefault() {} }),
    ]) {
      const t = fly();
      t.press(t.middle('p1-bear'), 'p1-bear');
      act(t);
      t.run(160);
      expect(t.pose()!.eye).not.toEqual(TABLE.eye);
      t.release('p1-bear');
      expect(t.onInspect).not.toHaveBeenCalled();
    }
  });

  it('raises the hand card it ends over, though the pointer does not move again', () => {
    const t = fly();
    const p = t.middle('h2');
    t.press(by(p, -40));
    t.move(p);
    t.run(300);                             // however long it was
    expect(t.glue.hoveredKey).toBeUndefined();
    t.release();                            // and one frame
    expect(t.glue.hoveredKey).toBe('h2');
  });

  it('raises it though the mouse drifts a pixel as the button comes up', () => {
    const t = fly();
    const p = t.middle('h2');
    t.press(by(p, -40));
    t.move(p);
    t.glue.endLook();
    t.glue.pointer = by(p, 1);              // before the next frame
    t.glue.tick(16);
    expect(t.glue.hoveredKey).toBe('h2');
  });

  it('raises no card that comes under a still pointer later', () => {
    const t = fly();
    const p = t.middle('h2');
    const empty = board();
    empty.me.hand = [];
    t.scene.present(empty);
    t.run(1000);
    t.press(by(p, -40));
    t.move(p);
    t.release();
    t.scene.present(board());
    t.run(1000);
    expect(t.scene.scene().pickAt!(p)).toBe('h2');
    expect(t.glue.hoveredKey).toBeUndefined();
  });

  it.each([
    ['px', 0, -100, 1], ['lines', 1, -3, 0.99], ['pages', 2, -1, 3], ['px, back', 0, 50, -0.5],
  ])('moves the eye by the wheel’s %s', (_, deltaMode, deltaY, notches) => {
    const t = fly();
    t.inner.director.setFreePose(CENTERED);
    t.press({ x: 5, y: 500 });
    t.glue.handleWheel({ deltaY, deltaX: 0, deltaMode, altKey: false, preventDefault() {} });
    t.glue.tick(16);
    const { eye } = t.pose()!, from = CENTERED.eye;
    const felt = unproject(CENTERED, VP, { x: VP.w / 2, y: VP.h / 2 })!, to = { x: felt.x, y: 0, z: felt.y };
    const part = notches * LOOK_WHEEL_STEP / Math.hypot(to.x - from.x, to.y - from.y, to.z - from.z);
    for (const k of ['x', 'y', 'z'] as const) expect(eye[k]).toBeCloseTo(from[k] + part * (to[k] - from[k]), 6);
  });

  it('keeps the wheel from the hand while it is held', () => {
    const t = fly();
    const scroll = vi.spyOn(t.glue, 'scrollHandBy').mockReturnValue(true);
    const wheel = { deltaY: 100, deltaX: 0, altKey: false, preventDefault: vi.fn() };
    t.press({ x: 5, y: 500 });
    t.glue.handleWheel(wheel);
    expect(scroll).not.toHaveBeenCalled();
    expect(wheel.preventDefault).toHaveBeenCalledTimes(1);
    t.release();
    t.glue.pointer = t.middle('h2');
    t.glue.handleWheel(wheel);
    expect(scroll).toHaveBeenCalledTimes(1);
  });

  it.each(['p1-bear', 'h0'])('is no right-click on a card (%s) when it was let go of before the button', id => {
    const t = fly();
    const p = t.middle(id);
    t.press(p, id);
    t.move(by(p, 40));
    t.move(p);
    t.glue.endLook();                       // the window lost the focus
    t.release(id);
    expect(t.onInspect).not.toHaveBeenCalled();
    t.press(p, id);
    t.release(id);
    expect(t.onInspect).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['Esc', (s: TableScene) => s.releaseCamera(), seatView(0), true],
    ['a seat key', (s: TableScene) => s.focusSeat(3), seatView(3), false],
    ['the whole table', (s: TableScene) => s.showTable(), TABLE_VIEW, false],
  ])('is over at %s, though it is still held', (_, go, view, following) => {
    const t = fly();
    const p = t.middle('p1-bear');
    t.press(p, 'p1-bear');
    t.scene.lookKey('KeyW', true);
    t.run(160);
    expect(t.inner.director.isFree()).toBe(true);
    go(t.scene);
    for (let i = 0; i < 60; i++) {
      t.move(by(p, i % 20 * 5));
      expect(t.scene.lookKey('KeyW', true)).toBe(true);   // the key repeats, and does nothing
    }
    const { director } = t.inner;
    expect([director.isFree(), director.isFollowing(), director.cameraView()]).toEqual([false, following, view]);
    expect(director.cameraShot()).toStrictEqual({ preset: camera(view, VP) });
    t.release('p1-bear');
    expect(t.onInspect).not.toHaveBeenCalled();

    t.press(p);
    t.move(by(p, 40));
    expect(director.isFree()).toBe(true);
  });

  it('is left once, whether it is still held or the camera was let go of', () => {
    for (const arrange of [
      (t: ReturnType<typeof fly>) => { t.press({ x: 5, y: 500 }); },   // held, and not moved yet
      (t: ReturnType<typeof fly>) => { t.press({ x: 5, y: 500 }); t.move({ x: 105, y: 500 }); },
      (t: ReturnType<typeof fly>) => { t.press({ x: 5, y: 500 }); t.move({ x: 105, y: 500 }); t.release(); },
    ]) {
      const t = fly();
      expect(t.scene.leaveFreeCamera()).toBe(false);
      expect(t.inner.director.isFollowing()).toBe(false);   // a pinned view alone is not left
      arrange(t);
      expect(t.scene.leaveFreeCamera()).toBe(true);
      expect([t.inner.director.isFree(), t.inner.director.isFollowing()]).toEqual([false, true]);
      expect(t.scene.leaveFreeCamera()).toBe(false);
    }
  });

  it('ends without stopping a key that is still down', () => {
    const t = fly();
    t.press({ x: 5, y: 500 });
    t.scene.lookKey('KeyW', true);
    t.run(160);
    t.glue.endLook();
    const there = t.pose()!;
    t.run(160);
    expect(t.pose()!.eye.z).toBeLessThan(there.eye.z - 200);
    t.scene.lookKey('KeyW', false);
    t.run(500);
    const rest = t.pose();
    t.run(500);
    expect(t.pose()).toEqual(rest);
  });

  it('has the eye come to rest after the button is up, unless the camera is sent home', () => {
    const letGo = () => {
      const t = fly();
      t.press({ x: 5, y: 500 });
      t.scene.lookKey('KeyW', true);
      t.run(160);
      t.scene.lookKey('KeyW', false);
      t.run(32);
      t.glue.endLook();
      return { t, there: t.pose()! };
    };
    const { t, there } = letGo();
    t.run(500);
    const rest = t.pose()!;
    expect(rest.eye.z).toBeLessThan(there.eye.z);
    t.run(500);
    expect(t.pose()).toEqual(rest);

    const sent = letGo().t;
    sent.scene.releaseCamera();
    sent.run(100);
    expect(sent.inner.director.isFree()).toBe(false);

    const over = letGo().t;
    over.inner.director.setFreePose(undefined);   // as a new game does
    over.run(100);
    expect(over.inner.director.isFree()).toBe(false);
    over.press({ x: 5, y: 500 });
    over.move({ x: 25, y: 500 });
    over.run(FREE_CENTER_MS);
    const turned = over.pose()!;
    over.run(500);
    expect(over.pose()).toEqual(turned);          // the next look does not finish that rest
  });

  it('is nothing to a pen or to another button', () => {
    const t = fly();
    expect(t.glue.lookDown({ button: 2, pointerType: 'pen' }, { x: 5, y: 5 })).toBe(false);
    expect(t.glue.lookDown({ button: 0, pointerType: 'mouse' }, { x: 5, y: 5 })).toBe(false);
  });
});

describe('W A S D without the right button', () => {
  it('take the free camera from the followed view on the screen, and Esc gives it back', () => {
    const t = fly();
    t.scene.releaseCamera();
    t.run(1000);
    const { director } = t.inner;
    expect([director.isFree(), director.isFollowing()]).toEqual([false, true]);
    const from = director.lookFrom();
    expect(t.scene.lookKey('KeyW', true)).toBe(true);
    t.glue.tick(16);
    const { eye, ...rest } = t.pose()!;
    expect(director.isFree()).toBe(true);
    expect(rest).toMatchObject({ yaw: from.yaw, pitch: from.pitch, fovY: from.fovY });
    for (const k of ['x', 'y'] as const) {            // from there, with no jump
      expect(Math.abs(rest.viewOffset[k])).toBeLessThanOrEqual(Math.abs(from.viewOffset[k]));
    }
    expect(rest.viewOffset.y).not.toBe(0);
    const middle = { x: VP.w / 2, y: VP.h / 2 }, felt = unproject(from, VP, middle)!;
    const there = project(t.pose()!, VP, { x: felt.x, y: 0, z: felt.y })!;
    expect(Math.hypot(there.x - middle.x, there.y - middle.y)).toBeLessThan(10);
    t.run(FREE_CENTER_MS);
    expect(t.pose()!.viewOffset).toEqual({ x: 0, y: 0 });
    expect(t.pose()!.eye.z).toBeLessThan(slidTo(from, VP, { x: 0, y: 0 }).eye.z - 200);
    expect(t.scene.leaveFreeCamera()).toBe(true);
    t.scene.lookKey('KeyW', true);                    // still down
    t.run(1000);
    expect([director.isFree(), director.isFollowing()]).toEqual([false, true]);
    expect(director.lookFrom()).toEqual(from);
  });

  it('open no preview of a card that they bring under a still pointer', () => {
    const t = fly();
    t.scene.lookKey('KeyW', true);
    t.glue.tick(16);
    const p = t.middle('p1-bear');
    t.glue.pointer = p;
    t.emit(t.actor('p1-bear'), 'pointerover', { buttons: 0, pointerType: 'mouse', global: p });
    (t.glue as unknown as { dwellMs: number }).dwellMs = 50;
    t.glue.tick(16);
    expect(t.onObjectHover).not.toHaveBeenCalled();
  });

  it('close an open preview at once, whose card moves away under it', () => {
    const t = fly();
    const p = t.middle('p1-bear');
    t.glue.pointer = p;
    t.emit(t.actor('p1-bear'), 'pointerover', { buttons: 0, pointerType: 'mouse', global: p });
    t.run(200);
    expect(t.glue.previewActorKey).toBeDefined();
    t.scene.lookKey('KeyW', true);
    t.glue.tick(16);
    expect(t.glue.previewActorKey).toBeUndefined();
    expect(t.onObjectHover.mock.calls.at(-1)).toEqual([undefined]);
  });

  it.each([
    ['a key', () => {}, (t: ReturnType<typeof fly>) => { t.scene.lookKey('KeyW', true); }],   // it repeats
    ['the button', (t: ReturnType<typeof fly>) => { t.press({ x: 5, y: 500 }); },
      (t: ReturnType<typeof fly>, x: number) => { t.move({ x, y: 500 }); }],
  ])('are over when a new game starts, though %s is still down', (_, begin, go) => {
    const t = fly();
    const { director } = t.inner;
    begin(t);
    go(t, 105);
    t.run(160);
    expect(director.isFree()).toBe(true);
    t.scene.present({ ...board(), gameId: 'another' });
    go(t, 205);
    t.run(160);
    expect(director.isFree()).toBe(false);
    t.scene.lookKey('KeyW', false);
    t.scene.lookKey('KeyW', true);
    t.run(160);
    expect(director.isFree()).toBe(true);
  });

  it('are Esc’s to end before the first frame too', () => {
    const t = fly();
    t.scene.lookKey('KeyW', true);
    expect(t.scene.leaveFreeCamera()).toBe(true);
    t.run(100);
    expect(t.inner.director.isFree()).toBe(false);
  });
});

describe('the wheel without the right button', () => {
  const FELT = { x: VP.w / 2, y: 400 };
  const setup = (at: Point | string = FELT) => {
    const t = fly();
    t.scene.releaseCamera();
    t.run(1000);
    const zoom = vi.fn(() => true), scroll = vi.spyOn(t.glue, 'scrollHandBy');
    t.scene.onZoomPreview = zoom;
    t.glue.pointer = typeof at === 'string' ? t.middle(at) : at;
    const from = t.inner.director.lookFrom();
    /** Turn it a notch, and one frame; whether the browser was kept from it. */
    const wheel = (more: object = {}): boolean => {
      const e = { deltaY: -100, deltaX: 0, deltaMode: 0, altKey: false, ctrlKey: false, metaKey: false, preventDefault: vi.fn(), ...more };
      t.glue.handleWheel(e);
      t.glue.tick(16);
      return e.preventDefault.mock.calls.length > 0;
    };
    /** How far it went toward the point in the middle of the window. The slide of the picture that
     *  a new free camera undoes (`slidTo`) keeps that point's depth, and so does not count. */
    const moved = (): number => {
      const to = t.inner.director.lookFrom();
      if (sameCamera(to, from)) return 0;
      const at = unproject(from, VP, { x: VP.w / 2, y: VP.h / 2 })!, felt = { x: at.x, y: 0, z: at.y };
      const far = Math.hypot(felt.x - from.eye.x, from.eye.y, felt.z - from.eye.z);
      return far * (1 - see(to, felt).depth / see(from, felt).depth);
    };
    const preview = (): void => {
      t.emit(t.actor('p1-bear'), 'pointerover', { buttons: 0, pointerType: 'mouse', global: t.glue.pointer });
      t.run(200);
      expect(t.glue.previewActorKey).toBeDefined();
    };
    return { ...t, zoom, scroll, from, wheel, moved, preview };
  };

  it('takes the free camera from the followed view, a step toward the middle of the window', () => {
    const t = setup();
    const middle = { x: VP.w / 2, y: VP.h / 2 }, felt = unproject(t.from, VP, middle)!;
    expect(t.inner.director.isFollowing()).toBe(true);
    expect(t.wheel()).toBe(true);
    expect(t.inner.director.isFree()).toBe(true);
    expect(t.moved()).toBeCloseTo(LOOK_WHEEL_STEP, 6);
    const there = project(t.pose()!, VP, { x: felt.x, y: 0, z: felt.y })!;
    expect(Math.hypot(there.x - middle.x, there.y - middle.y)).toBeLessThan(1e-6);
    expect(t.scroll).not.toHaveBeenCalled();
    expect(t.scene.leaveFreeCamera()).toBe(true);
    t.run(1000);
    expect(t.inner.director.lookFrom()).toEqual(t.from);
  });

  it('does so with a card’s preview open too, whose text does not scroll', () => {
    const t = setup('p1-bear');
    t.preview();
    expect(t.wheel()).toBe(true);
    expect(t.moved()).toBeCloseTo(LOOK_WHEEL_STEP, 6);
    expect(t.zoom).not.toHaveBeenCalled();
    expect(t.glue.previewActorKey).toBeUndefined();   // its card is somewhere else now
  });

  it('leaves the camera for a sideways swipe, with the button held too', () => {
    const t = setup();
    const sideways = { deltaY: 0, deltaX: 120 };
    expect(t.wheel(sideways)).toBe(false);
    t.press({ x: 5, y: 500 });
    t.wheel(sideways);
    expect([t.moved(), t.inner.director.isFree()]).toEqual([0, false]);
    t.wheel({ deltaX: 120 });                         // and takes only the rest of a slanted one
    expect(t.moved()).toBeCloseTo(LOOK_WHEEL_STEP, 6);
  });

  it('scrolls a long hand, or the open carousel, by a sideways swipe', () => {
    const t = setup('h2');
    expect(t.wheel({ deltaY: 0, deltaX: 120 })).toBe(true);
    expect(t.scroll.mock.calls).toEqual([[120]]);
    const strip = vi.spyOn(t.scene, 'scrollCarouselBy').mockReturnValue(true);
    Object.assign(t.scene, { carouselKey: 'p1:graveyard' });
    t.wheel({ deltaY: 0, deltaX: -120 });
    expect(strip.mock.calls).toEqual([[-120]]);
  });

  it('zooms the preview with Alt, and leaves the camera', () => {
    const t = setup('p1-bear');
    t.preview();
    expect(t.wheel({ altKey: true })).toBe(true);
    expect(t.zoom.mock.calls).toEqual([[-100]]);
    expect([t.moved(), t.inner.director.isFree()]).toEqual([0, false]);
  });

  it('scrolls a long hand while the pointer is on the row, and leaves the camera', () => {
    const t = setup('h2');
    expect(t.wheel({ deltaY: 100 })).toBe(true);
    expect(t.scroll).toHaveBeenCalledTimes(1);
    expect(t.moved()).toBe(0);
  });

  it('moves the camera over a hand that is all in view', () => {
    const t = setup('h2');
    const short = board();
    short.me.hand.length = 3;
    t.scene.present(short);
    t.run(1000);
    t.glue.pointer = t.middle('h2');
    expect(t.wheel()).toBe(true);
    expect(t.moved()).toBeCloseTo(LOOK_WHEEL_STEP, 6);
  });

  it('scrolls the open carousel, and leaves the camera', () => {
    const t = setup();
    const strip = vi.spyOn(t.scene, 'scrollCarouselBy').mockReturnValue(true);
    Object.assign(t.scene, { carouselKey: 'p1:graveyard' });
    expect(t.wheel()).toBe(true);
    expect(strip.mock.calls).toEqual([[-100]]);
    expect(t.moved()).toBe(0);
  });

  it.each([{ ctrlKey: true }, { metaKey: true }])('leaves the browser its own: %o', more => {
    const t = setup();
    expect(t.wheel(more)).toBe(false);
    expect(t.moved()).toBe(0);
  });

  it('does nothing before there is a game', () => {
    const t = setup();
    Object.assign(t.scene, { latestState: undefined });
    expect(t.wheel()).toBe(false);
    expect(t.moved()).toBe(0);
  });
});

describe('a left click on bare felt', () => {
  const SEAT = 3;
  const click = (t: ReturnType<typeof fly>): void => {
    const { quadrant: q } = seatLayouts(board())[SEAT]!;
    const at = t.inner.world.toScreen({ x: q.x + q.w / 2, y: q.y + q.h / 2 });
    expect(t.inner.world.pick(at)?.kind).toBe('felt');
    const event = { button: 0, pointerId: 1, pointerType: 'mouse', global: at };
    t.inner.world.view.emit('pointerdown', { ...event, buttons: 1 } as never);
    t.inner.world.view.emit('pointertap', { ...event, buttons: 0 } as never);
  };
  const fromFree = () => {
    const t = fly();
    t.press({ x: 5, y: 500 });
    t.move({ x: 25, y: 500 });
    expect(t.inner.director.isFree()).toBe(true);
    Object.assign(t.scene, { onFocusSeat: undefined });   // as the app has it
    return t;
  };

  it('pins the seat whose quarter it is in, and ends the free camera', () => {
    const t = fromFree();
    t.release();
    click(t);
    const { director } = t.inner;
    const now = () => [director.isFree(), director.isFollowing(), director.cameraView()];
    expect(now()).toEqual([false, false, seatView(SEAT)]);
    t.scene.present(board('p2'));
    t.run(1000);
    expect(now()).toEqual([false, false, seatView(SEAT)]);
  });

  it('is not undone by a right button that is still held', () => {
    const t = fromFree();
    click(t);
    t.move({ x: 65, y: 500 });
    expect(t.inner.director.isFree()).toBe(false);
  });
});

describe('the camera’s state', () => {
  it('is told to the harness and the badge, and Esc’s release ends it', () => {
    const t = fly();
    t.scene.present(board('p2'));
    t.press({ x: 5, y: 500 });
    t.move({ x: 105, y: 500 });
    t.release();
    expect(t.onCameraView).toHaveBeenLastCalledWith(TABLE_VIEW, false, true);
    expect(t.scene.scene().camera).toMatchObject({ view: 'table', free: true, pose: { yaw: -0.4 } });
    t.scene.releaseCamera();
    t.run(1000);
    expect(t.onCameraView).toHaveBeenLastCalledWith(seatView(3), true, false);
    expect(t.inner.director.cameraShot()).toStrictEqual({ preset: camera(seatView(3), VP) });
    expect(t.scene.scene().camera!.free).toBeUndefined();
  });

  it('is from their own side for a far seat', () => {
    const t = fly();
    t.scene.present(board('p3'));
    t.scene.releaseCamera();
    t.run(CAMERA_SWING_MS + 50);
    expect(t.pose()?.yaw).toBe(Math.PI);
    expect(t.inner.director.cameraView()).toEqual(seatView(2));
    expect(t.onCameraView).toHaveBeenLastCalledWith(seatView(2), true, false);
  });

  it('stays on a far seat’s side for its attack, its target, my blocks and my payment', () => {
    const t = fly();
    const ask = (pending?: object): void =>
      t.scene.setPrompt({ selected: [], inflight: false, cantPay: [], pending } as unknown as PromptStoreState);
    const bolt: StackItem = {
      id: 's', kind: 'spell', controllerId: 'p3', text: [], card: mkCard('Bolt', ['INSTANT'], { id: 'bolt' }), targets: ['p1-bear'],
    };
    t.scene.present(board('p3'));
    t.scene.releaseCamera();
    t.run(1000);
    const expectView = (view: CameraView): void => {
      t.run(1000, () => { expect(t.pose()?.yaw).toBe(Math.PI); });
      expect(t.inner.director.cameraView()).toEqual(view);
    };
    for (const [begin, end] of [
      [() => t.scene.present({ ...board('p3'), combat: [{ attackerIds: ['p3-bear'], defenderId: 'p1', blockerIds: [], blocked: false }] }),
        () => t.scene.present(board('p3'))],
      [() => t.scene.present({ ...board('p3'), stack: [bolt] }), () => t.scene.present(board('p3'))],
      [() => ask({ kind: 'priority', promptId: 1, message: '', canPass: true, playable: {}, combat: { role: 'blockers', candidates: ['p1-bear'], declared: [] } }),
        () => ask()],
      [() => ask({ kind: 'payMana', promptId: 2, message: '', remaining: '{G}', sources: ['p1-bear'], canCancel: true }), () => ask()],
    ] as const) {
      begin();
      expectView(TABLE_VIEW);
      end();
      expectView(seatView(2));
    }
  });

  it('is still once a swing is over, and not before', () => {
    const t = fly();
    const paint = vi.spyOn(t.scene as unknown as { paint(): void }, 'paint');
    t.scene.focusSeat(2);
    t.run(CAMERA_SWING_MS - 60);
    expect(paint.mock.calls.length).toBeGreaterThanOrEqual(CAMERA_SWING_MS / 16 - 5);
    t.run(100);
    paint.mockClear();
    const rest = JSON.stringify(t.scene.scene().camera);
    t.run(200);
    expect(paint).not.toHaveBeenCalled();
    expect(JSON.stringify(t.scene.scene().camera)).toBe(rest);
  });
});

describe('the harness’s `animating`', () => {
  const pose = { ...TABLE, eye: { ...TABLE.eye, y: TABLE.eye.y * 0.6 } };

  it('lasts until the 3D table’s text is sharp, from the moment it is posed', () => {
    const t = fly();
    const animating = (): boolean => t.scene.scene().animating;
    expect(animating()).toBe(false);
    t.scene.scene().setPose!(pose);
    expect(animating()).toBe(true);       // before any frame has shown the pose
    t.run(SETTLE_MS - 16);
    expect(animating()).toBe(true);
    t.run(SETTLE_MS);
    expect(animating()).toBe(false);
  });
});
