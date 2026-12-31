import { describe, expect, it } from 'vitest';
import type { GameEvent, GameState } from '@night/core';
import { Director, BASE_STEP_MS, type DirectorSink } from '../src/scene/Director';
import { acrossSeat, acrossTable, camera, seatView, TABLE_VIEW, type CameraView } from '../src/camera/camera';
import {
  blendPose, CAMERA_SWING_MS, middleRay, orbitPivot, poseOf, project, seatPose, type CameraPose, type CameraShot,
} from '../src/camera/pose';
import { mkCard, mkPlayer, mkState } from './helpers';
import { seatLayouts, WORLD } from '../src/layout/world';
import type { Point, Size } from '../src/layout/types';
import { handBandHeight, stackGutterWidth } from '../src/layout/screen';
import { clampEye, EYE_BOUNDS, ROOM } from '../src/render/world3d/room-bounds';
import { FREE_CENTER_MS } from '../src/tuning';

const VP: Size = { w: 1920, h: 1080 };

/** A game state with a chosen id + active player, for driving the clock. */
function game(id: string, activeId = 'p1'): GameState {
  const players = [
    mkPlayer('p1', 'You', { human: true }), mkPlayer('p2', 'Ana'),
    mkPlayer('p3', 'Tom'), mkPlayer('p4', 'Marta'),
  ];
  return {
    ...mkState(players, 'p1', { turn: { n: 1, activePlayerId: activeId, priorityPlayerId: activeId } }),
    gameId: id,
  };
}

const STEP: GameEvent[] = [{ k: 'step', activePlayerId: 'p1' }];

function spy(opts?: ConstructorParameters<typeof Director>[1]) {
  const transitions: { to: GameState; from?: GameState; events: readonly GameEvent[]; duration: number }[] = [];
  let frames = 0;
  const sink: DirectorSink = {
    applyTransition(to, from, events, duration) { transitions.push({ to, from, events, duration }); },
    frame() { frames++; },
  };
  const dir = new Director(sink, { viewport: VP, ...opts });
  return { dir, transitions, frames: () => frames };
}

/** Tick 16 ms steps until settled (or a cap), returning the elapsed ms. */
function drain(dir: Director, capMs = 20_000): number {
  let ms = 0;
  while (!dir.settled && ms < capMs) { dir.tick(16); ms += 16; }
  return ms;
}

describe('Director — the two clocks (§6.3)', () => {
  it('first present snaps: no state to animate from', () => {
    const { dir, transitions } = spy();
    dir.present(game('a'), []);
    expect(transitions).toHaveLength(1);
    expect(transitions[0]!.duration).toBe(0);
    expect(dir.presented?.gameId).toBe('a');
    expect(dir.settled).toBe(true);
  });

  it('an event-bearing step animates, then advances presented only on completion', () => {
    const { dir } = spy();
    const g0 = game('a'), g1 = game('a');
    dir.present(g0, []);
    dir.present(g1, STEP);
    expect(dir.settled).toBe(false);
    expect(dir.presented).toBe(g0);              // still the old state mid-animation
    dir.tick(BASE_STEP_MS);
    expect(dir.presented).toBe(g1);              // advanced exactly at completion
    expect(dir.settled).toBe(true);
  });

  it('a step with no events snaps (the §7.1 teleport fallback)', () => {
    const { dir, transitions } = spy();
    dir.present(game('a'), []);
    dir.present(game('a'), []);                  // no events → cut
    expect(transitions.at(-1)!.duration).toBe(0);
    expect(dir.settled).toBe(true);
  });

  it('a game change snaps even with events (rematch is not an animation)', () => {
    const { dir, transitions } = spy();
    dir.present(game('a'), []);
    dir.present(game('b'), STEP);                // different gameId
    expect(transitions.at(-1)!.duration).toBe(0);
  });

  it('reduced motion collapses every move to a cut', () => {
    const { dir, transitions } = spy({ reducedMotion: true });
    dir.present(game('a'), []);
    dir.present(game('a'), STEP);
    expect(transitions.at(-1)!.duration).toBe(0);
    expect(dir.settled).toBe(true);
  });

  it('never synthesizes state: presented is always a state it was handed, and converges', () => {
    const { dir, transitions } = spy();
    const states = [game('a'), game('a'), game('a'), game('a')];
    const presentedSeen: (GameState | undefined)[] = [];
    dir.present(states[0]!, []);
    presentedSeen.push(dir.presented);
    for (let i = 1; i < states.length; i++) {
      dir.present(states[i]!, STEP);
      drain(dir);
      presentedSeen.push(dir.presented);
    }
    // visited every real state in order (no dropped steps under drained replay)
    expect(presentedSeen).toEqual(states);
    // converged to authoritative
    expect(dir.presented).toBe(states.at(-1));
    expect(dir.authoritative).toBe(states.at(-1));
    // zero synthesized: every applied `to` is one of the real states
    for (const t of transitions) expect(states).toContain(t.to);
  });
});

describe('Director — catch-up under a burst (§6.3)', () => {
  it('scales durations down as the backlog grows', () => {
    const { dir, transitions } = spy();
    dir.present(game('a'), []);           // settle first
    // queue several at once
    for (let i = 0; i < 5; i++) dir.present(game('a'), STEP);
    drain(dir);
    const animated = transitions.filter(t => t.duration > 0).map(t => t.duration);
    // at least one leg ran shorter than a lone move — the backlog compressed it
    expect(Math.min(...animated)).toBeLessThan(BASE_STEP_MS);
  });

  it('snaps through a deep backlog and still converges (budget cap respected)', () => {
    const { dir, transitions } = spy();
    dir.present(game('a'), []);
    const last = game('a');
    for (let i = 0; i < 40; i++) dir.present(i === 39 ? last : game('a'), STEP);
    expect(dir.queueDepth).toBeGreaterThan(10);     // the backlog really piled up
    const ms = drain(dir);
    expect(dir.presented).toBe(last);               // converged to the newest
    // drain time is bounded independent of the 40-deep burst — most were snapped
    expect(ms).toBeLessThan(4 * BASE_STEP_MS);
    expect(transitions.some(t => t.duration === 0 && t.events.length > 0)).toBe(true);
  });

  it('flush compresses the queue into a hard cap (§6.4)', () => {
    const { dir } = spy();
    dir.present(game('a'), []);
    dir.present(game('a'), STEP);          // animating
    dir.present(game('a'), STEP);          // queued
    const target = game('a');
    dir.present(target, STEP);             // queued
    expect(dir.queueDepth).toBe(2);
    dir.flush(200);
    expect(dir.queueDepth).toBe(0);        // drained: intermediates snapped, last capped
    expect(dir.settled).toBe(false);       // the last leg still plays…
    dir.tick(200);                         // …within the 200 ms budget
    expect(dir.settled).toBe(true);
    expect(dir.presented).toBe(target);
  });

  it('flush caps an in-flight step with an empty queue', () => {
    const { dir } = spy();
    dir.present(game('a'), []);
    const g1 = game('a');
    dir.present(g1, STEP);                  // animating, nothing queued
    dir.flush(100);
    dir.tick(100);
    expect(dir.settled).toBe(true);
    expect(dir.presented).toBe(g1);
  });
});

describe('Director — camera is the director\'s (§7.3)', () => {
  it('frames the opening active player, then follows turn changes', () => {
    const { dir } = spy();
    dir.present(game('a', 'p1'), []);      // first sighting → frame that seat (#6)
    expect(dir.cameraView()).toEqual(seatView(0));
    dir.present(game('a', 'p4'), STEP);    // turn moves to Marta — the next to play, so display seat 1
    expect(dir.cameraView()).toEqual(seatView(1));
    drain(dir);
    // The camera rides its own clock now (CAMERA_FOLLOW_MS), which outlasts the step,
    // so drain (which stops at step-settle) leaves a short tail — tick it out.
    for (let i = 0; i < 40; i++) dir.tick(16);
    // the camera preset interpolated all the way to the seat framing
    const want = camera(seatView(1), VP);
    expect(dir.cameraPreset().scale).toBeCloseTo(want.scale, 3);
    expect(dir.cameraPreset().x).toBeCloseTo(want.x, 1);
  });

  it('hands the sink the preset as a shot with no pose, on every tick', () => {
    const shots: CameraShot[] = [];
    const dir = new Director({ applyTransition() {}, frame(_dtMs, shot) { shots.push(shot); } }, { viewport: VP });
    dir.present(game('a', 'p1'), []);
    dir.present(game('a', 'p4'), STEP);    // a glide to another seat
    const presets = Array.from({ length: 40 }, () => { dir.tick(16); return dir.cameraPreset(); });
    expect(presets[0]).not.toEqual(presets.at(-1));
    expect(shots).toStrictEqual(presets.map(preset => ({ preset })));
  });

  it('the table makes room for the stack pile, and takes it back (#9)', () => {
    const { dir } = spy();
    const withStack = (id: string): GameState => ({
      ...game(id, 'p1'),
      stack: [{ id: 'stk', kind: 'spell', controllerId: 'p1', text: [], card: mkCard('Bolt', ['INSTANT']) }],
    });
    // The felt's right edge on screen, which is what the pile covers.
    const feltRight = (): number => {
      const p = dir.cameraPreset();
      return Math.max(...[{ x: WORLD.w, y: 0 }, { x: WORLD.w, y: WORLD.h }]
        .map(c => project(poseOf(p, VP), VP, { x: c.x, y: 0, z: c.y })!.x));
    };
    const settleCamera = (): void => { drain(dir); for (let i = 0; i < 40; i++) dir.tick(16); };

    dir.present(game('a', 'p1'), []);
    dir.showTable();                       // pin the lens so only the gutter moves it
    settleCamera();
    const open = dir.cameraPreset();
    const pileLeft = VP.w - stackGutterWidth(VP, 1);
    expect(feltRight()).toBeGreaterThan(pileLeft);      // ← the bug: felt runs under the pile

    // A spell on the stack draws a big screen-space pile over the right edge, so
    // the felt must frame beside it: everything under it was invisible *and*
    // unclickable (the Issues.txt #9 / Aura Shards diagnosis).
    dir.present(withStack('a'), STEP);
    settleCamera();
    expect(feltRight()).toBeLessThanOrEqual(pileLeft);
    expect(dir.cameraPreset()).toEqual(camera(TABLE_VIEW, VP, stackGutterWidth(VP, 1)));

    // …and it resolves: the reservation is released, not sticky.
    dir.present(game('a', 'p1'), STEP);
    settleCamera();
    expect(dir.cameraPreset()).toEqual(open);
  });

  it('keeps no room for a hidden stack pile', () => {
    const { dir } = spy();
    const settle = (): void => { drain(dir); for (let i = 0; i < 40; i++) dir.tick(16); };
    const stack = [
      { id: 'stk', kind: 'spell' as const, controllerId: 'p1', text: [], card: mkCard('Bolt', ['INSTANT']) },
    ];
    dir.setStackShown(false);
    dir.present(game('a'), []);
    dir.showTable();
    dir.present({ ...game('a'), stack }, STEP);
    settle();
    expect(dir.cameraPreset()).toEqual(camera(TABLE_VIEW, VP));

    dir.setStackShown(true);
    dir.tick(16);
    expect(dir.cameraPreset()).not.toEqual(camera(TABLE_VIEW, VP, stackGutterWidth(VP, 1)));   // it glides
    settle();
    expect(dir.cameraPreset()).toEqual(camera(TABLE_VIEW, VP, stackGutterWidth(VP, 1)));

    dir.setStackShown(false);
    settle();
    expect(dir.cameraPreset()).toEqual(camera(TABLE_VIEW, VP));
  });

  it('a manual override is sticky against follow', () => {
    const { dir } = spy();
    dir.present(game('a', 'p1'), []);
    dir.focusSeat(2);
    expect(dir.isFollowing()).toBe(false);
    dir.present(game('a', 'p3'), STEP);    // turn moves — camera stays pinned
    expect(dir.cameraView()).toEqual(seatView(2));
  });

  it('§14: a point the lens cannot see pulls back to the whole table, then restores the pin', () => {
    const { dir } = spy();
    dir.present(game('a', 'p1'), []);
    dir.focusSeat(0);                      // pinned bottom-left
    const moved = dir.keepVisible([{ x: WORLD.w - 300, y: 200 }]);   // deep in the far quadrant
    expect(moved).toBe(true);
    expect(dir.cameraView()).toEqual(TABLE_VIEW);
    // the prompt clears (or the spell resolves) → the transient pull-back releases
    // and the camera returns to the pin it was on, rather than sticking on the table.
    expect(dir.keepVisible([])).toBe(true);
    expect(dir.cameraView()).toEqual(seatView(0));
  });

  // The placards take room beside the viewport panel, so a left seat is framed smaller and
  // shows more to the far side: such a point needs no wider view.
  it.each([[0, { x: 700, y: 1000 }], [2, { x: WORLD.w - 700, y: WORLD.h - 1000 }]])(
    '§14: judges what seat %i’s view shows by the frame it has beside an open log and the viewport panel', (seat, point) => {
      const small = { w: 1280, h: 720 }, log = 352;
      const up = (shot: CameraShot, p: Point): number =>
        project(shot.pose ?? poseOf(shot.preset, small), small, { x: p.x, y: 0, z: p.y })!.y;
      // Seat 0's view beside the log alone, and the same point as seat 0 would have it.
      const asNear = seat === 0 ? point : acrossTable(point);
      expect(up({ preset: camera(seatView(0), small, log) }, asNear)).toBeLessThan(0);

      const { dir } = spy({ facing: s => (s === 1 || s === 2 ? Math.PI : 0) });
      dir.setViewport(small);
      dir.setRightInset(log);
      dir.present(game('a'), []);
      dir.focusSeat(seat);
      for (let t = 0; t < 1000; t += 16) dir.tick(16);
      expect(up(dir.cameraShot(), point)).toBeGreaterThanOrEqual(0);
      expect(dir.keepVisible([point])).toBe(false);
    });

  it.each([{ w: 1600, h: 900 }, { w: 1920, h: 1080 }].flatMap(vp => [0, 352].map(log => ({ vp, log }))))(
    'shows all four placards whole in every seat’s view, at $vp.w × $vp.h with a log of $log', ({ vp, log }) => {
      const { dir } = spy({ facing: s => (s === 1 || s === 2 ? Math.PI : 0) });
      dir.setViewport(vp);
      dir.setRightInset(log);
      dir.present(game('a'), []);
      for (const seat of [0, 1, 2, 3]) {
        dir.focusSeat(seat);
        for (let t = 0; t < 2000; t += 16) dir.tick(16);
        const { preset, pose = poseOf(preset, vp) } = dir.cameraShot();
        for (const { placard: r } of seatLayouts(game('a'))) {
          for (const [x, z] of [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]]) {
            const at = project(pose, vp, { x: x!, y: 0, z: z! })!;
            const corner = `seat ${seat}: ${x},${z} at ${at.x},${at.y}`;
            expect(at.y, corner).toBeGreaterThanOrEqual(0);
            expect(at.y, corner).toBeLessThanOrEqual(vp.h - handBandHeight(vp));
            expect(at.x, corner).toBeGreaterThanOrEqual(0);
            expect(at.x, corner).toBeLessThanOrEqual(vp.w - log);
          }
        }
      }
    });

  it('a turn change eases the camera even when the state step is a cut (eventless)', () => {
    const { dir } = spy();
    dir.present(game('a', 'p1'), []);      // baseline
    // An eventless advisory update settles instantly (a state cut), but a turn change
    // rides its own camera clock, so the lens still glides rather than snapping.
    dir.present(game('a', 'p4'), []);
    expect(dir.settled).toBe(true);        // the *state* cut through with no animation…
    const first = dir.cameraPreset().scale;
    dir.tick(16);                          // …but the *camera* is mid-glide
    const mid = dir.cameraPreset().scale;
    expect(mid).not.toBeCloseTo(first, 4);
    expect(mid).not.toBeCloseTo(camera(seatView(1), VP).scale, 4);
  });

  it('reduced motion cuts the follow camera outright', () => {
    const { dir } = spy({ reducedMotion: true });
    dir.present(game('a', 'p1'), []);
    dir.present(game('a', 'p4'), STEP);
    // no glide: the camera is already exactly at the seat framing on the same frame
    expect(dir.cameraPreset().scale).toBeCloseTo(camera(seatView(1), VP).scale, 6);
  });

  it('combat frames the whole table while following, releasing when it clears', () => {
    const { dir } = spy();
    const attacking = (id: string, active: string): GameState => ({
      ...game(id, active),
      combat: [{ attackerIds: ['atk'], defenderId: 'p3', blockerIds: [], blocked: false }],
    });
    dir.present(game('a', 'p1'), []);
    dir.present(game('a', 'p4'), STEP); drain(dir);
    expect(dir.cameraView()).toEqual(seatView(1));   // following the active player
    dir.present(attacking('a', 'p4'), STEP); drain(dir);
    expect(dir.cameraView()).toEqual(TABLE_VIEW);     // attacks on the board → whole table
    dir.present(game('a', 'p4'), STEP); drain(dir);
    expect(dir.cameraView()).toEqual(seatView(1));    // combat cleared → back to the seat
  });

  it('a pending combat declaration frames the whole table before anything is declared (#7)', () => {
    const { dir } = spy();
    dir.present(game('a', 'p1'), []);
    dir.present(game('a', 'p4'), STEP); drain(dir);
    expect(dir.cameraView()).toEqual(seatView(1));
    // Your own declare-attackers ask: state.combat is still empty, so only the ask
    // itself can say combat is happening.
    dir.setDeclaringCombat(true); drain(dir);
    expect(dir.cameraView()).toEqual(TABLE_VIEW);
    dir.setDeclaringCombat(false); drain(dir);
    expect(dir.cameraView()).toEqual(seatView(1));
  });

  it('the board and the declaration hold the table independently (#7)', () => {
    const { dir } = spy();
    const attacking = (active: string): GameState => ({
      ...game('a', active),
      combat: [{ attackerIds: ['atk'], defenderId: 'p3', blockerIds: [], blocked: false }],
    });
    dir.present(game('a', 'p1'), []);
    dir.present(game('a', 'p4'), STEP); drain(dir);
    dir.setDeclaringCombat(true);
    dir.present(attacking('p4'), STEP); drain(dir);
    expect(dir.cameraView()).toEqual(TABLE_VIEW);
    // The ask closes (you declared) but attackers now stand on the board: still table.
    dir.setDeclaringCombat(false); drain(dir);
    expect(dir.cameraView()).toEqual(TABLE_VIEW);
    dir.present(game('a', 'p4'), STEP); drain(dir);
    expect(dir.cameraView()).toEqual(seatView(1));
  });

  it('a manual camera move interpolates rather than cutting', () => {
    const { dir } = spy();
    dir.present(game('a', 'p1'), []);
    const before = dir.cameraPreset().scale;
    dir.focusSeat(1);
    dir.tick(16);                          // one frame in
    const mid = dir.cameraPreset().scale;
    expect(mid).not.toBeCloseTo(before, 4);           // it moved…
    expect(mid).not.toBeCloseTo(camera(seatView(1), VP).scale, 4);   // …but hasn't arrived
  });
});

/** Seats 1 and 2 are the far ones, as on the 3D table. */
const FAR_FACE = { facing: (seat: number): number => (seat === 1 || seat === 2 ? Math.PI : 0) };
const run = (dir: Director, ms: number): void => { for (let t = 0; t < ms; t += 10) dir.tick(10); };
const FREE: CameraPose = {
  eye: { x: 900, y: 700, z: 1700 }, yaw: 0.8, pitch: -0.5, fovY: 0.7, viewOffset: { x: 0.02, y: -0.05 },
};
/** The same with its picture not slid, as a free camera is once it has been one for a moment. */
const CENTERED: CameraPose = { ...FREE, viewOffset: { x: 0, y: 0 } };
/** The whole table from the far side. */
const TABLE_FROM_FAR = seatPose(camera(TABLE_VIEW, VP), VP, Math.PI);
const attack = [{ attackerIds: ['atk'], defenderId: 'p3', blockerIds: [], blocked: false }];

describe('Director — the free camera', () => {
  const start = (opts?: ConstructorParameters<typeof Director>[1]): Director => {
    const { dir } = spy(opts);
    dir.present(game('a', 'p1'), []);
    dir.setViewport(VP);                    // as the page does; until then the table is shown
    return dir;
  };

  it('takes over from what is on the screen', () => {
    const dir = start();
    expect(dir.lookFrom()).toEqual(poseOf(camera(seatView(0), VP), VP));
    dir.focusSeat(3);
    run(dir, 100);                          // on the way there
    expect(dir.lookFrom()).toEqual(poseOf(dir.cameraPreset(), VP));
    expect(dir.isFree()).toBe(false);
  });

  it('shows its own pose, dims nobody and follows no one', () => {
    const dir = start();
    dir.setFreePose(FREE);
    expect(dir.cameraShot()).toEqual({ preset: camera(seatView(0), VP), pose: FREE });
    expect(dir.lookFrom()).toEqual(FREE);
    expect([dir.isFree(), dir.isFollowing(), dir.cameraView()]).toEqual([true, false, TABLE_VIEW]);
  });

  it('stays put whatever the presets do beneath it', () => {
    const dir = start(FAR_FACE);
    dir.setFreePose(CENTERED);
    const still = (): void => { run(dir, 1000); expect(dir.cameraShot().pose).toEqual(CENTERED); };
    dir.present(game('a', 'p4'), STEP);     // to a far seat's turn
    still();
    dir.present({ ...game('a', 'p4'), combat: attack }, STEP);
    still();
    dir.present(game('a', 'p2'), STEP);
    still();
    dir.keepVisible([{ x: 100, y: 100 }]);
    still();
    dir.setRightInset(300);
    dir.setViewport({ w: 1600, h: 900 });
    still();
  });

  it('glides back to the live view, though the turn passes on the way', () => {
    const dir = start();
    dir.setFreePose(FREE);
    dir.releaseCamera();
    expect([dir.isFree(), dir.isFollowing(), dir.cameraShot().pose]).toEqual([false, true, FREE]);
    run(dir, 130);
    const before = dir.lookFrom();
    dir.present(game('a', 'p2'), []);       // seat 3, near like seat 0
    expect(dir.lookFrom()).toEqual(before);
    run(dir, 130);
    expect(dir.cameraShot()).toStrictEqual({ preset: dir.cameraPreset() });
    run(dir, 340);
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(seatView(3), VP) });
  });

  it.each([
    ['a seat', (d: Director) => d.focusSeat(3), seatView(3)], ['the table', (d: Director) => d.showTable(), TABLE_VIEW],
  ])('ends when I ask for %s', (_, ask, view) => {
    const dir = start();
    dir.setFreePose(FREE);
    ask(dir);
    expect([dir.isFree(), dir.cameraView()]).toEqual([false, view]);
    dir.tick(10);
    expect(dir.cameraShot().pose).toBeDefined();
    run(dir, 260);
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(view, VP) });
  });

  it('cuts back under reduced motion, or when the pose is taken away', () => {
    const dir = start({ reducedMotion: true });
    dir.setFreePose(FREE);
    dir.releaseCamera();
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(seatView(0), VP) });
    const other = start();
    other.focusSeat(3);
    other.setFreePose(FREE);
    run(other, 300);
    other.setFreePose(undefined);
    expect(other.cameraShot()).toStrictEqual({ preset: camera(seatView(3), VP) });
    expect(other.cameraView()).toEqual(seatView(3));   // still pinned there
  });

  it.each([
    ['free', () => {}], ['gliding back', (d: Director) => { d.releaseCamera(); run(d, 100); }],
  ])('is over when a new game starts, though it was %s', (_, before) => {
    const dir = start();
    dir.setFreePose(FREE);
    before(dir);
    dir.present(game('b', 'p1'), []);       // the same seat to view, and no stack in either
    expect([dir.isFree(), dir.isFollowing()]).toEqual([false, true]);
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(seatView(0), VP) });
  });

  it('can take over in the middle of a glide', () => {
    const dir = start(FAR_FACE);
    dir.focusSeat(1);
    run(dir, 200);
    const from = dir.lookFrom();
    dir.setFreePose(from);
    expect(dir.cameraShot().pose).toEqual(from);
    run(dir, 1000);
    const { yaw, pitch, fovY } = from;
    expect(dir.cameraShot().pose).toMatchObject({ yaw, pitch, fovY });
    dir.releaseCamera();
    run(dir, CAMERA_SWING_MS);
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(seatView(0), VP) });
  });
});

describe('Director — the free camera looks through the middle of the window', () => {
  const NONE = { x: 0, y: 0 };
  const MIDDLE = { x: VP.w / 2, y: VP.h / 2 };
  const start = (seat: number, opts?: ConstructorParameters<typeof Director>[1]): Director => {
    const { dir } = spy({ ...FAR_FACE, ...opts });
    dir.present(game('a', 'p1'), []);
    dir.setViewport(VP);
    dir.focusSeat(seat);
    run(dir, 1000);
    return dir;
  };
  /** Take the free camera from the view on the screen. */
  const take = (dir: Director): CameraPose => {
    const pose = dir.lookFrom();
    dir.setFreePose(pose);
    return pose;
  };

  it.each([0, 1, 2, 3])('once it has been free for a moment, from seat %i', seat => {
    const dir = start(seat);
    const from = take(dir), pivot = orbitPivot(from, VP);
    expect(from.viewOffset.y).not.toBe(0);
    let last = from;
    for (let t = 10; t < FREE_CENTER_MS; t += 10) {
      dir.tick(10);
      const pose = dir.lookFrom();
      for (const k of ['x', 'y'] as const) expect(Math.abs(pose.viewOffset[k])).toBeLessThanOrEqual(Math.abs(last.viewOffset[k]));
      expect(Math.abs(pose.viewOffset.y)).toBeLessThan(Math.abs(last.viewOffset.y));
      const at = project(pose, VP, pivot)!;   // what was in the middle stays there on the way
      expect(Math.hypot(at.x - MIDDLE.x, at.y - MIDDLE.y)).toBeLessThan(1e-6);
      last = pose;
    }
    expect(last.viewOffset).not.toEqual(NONE);
    dir.tick(10);
    const there = dir.lookFrom();
    expect(there).toEqual({ ...from, eye: expect.anything(), viewOffset: NONE });
    run(dir, 1000);
    expect(dir.lookFrom()).toEqual(there);
    dir.setFreePose({ ...there, yaw: there.yaw + 0.1 });
    expect(dir.lookFrom().viewOffset).toEqual(NONE);
  });

  it('goes on while the camera is flown', () => {
    const dir = start(0);
    take(dir);
    for (let t = 0; t < FREE_CENTER_MS; t += 10) {
      const pose = dir.lookFrom();
      dir.setFreePose({ ...pose, eye: { ...pose.eye, z: pose.eye.z - 5 } });
      dir.tick(10);
    }
    expect(dir.lookFrom().viewOffset).toEqual(NONE);
  });

  it.each([
    ['the felt', { x: 1200, y: 100, z: 2000 }, { x: 0, y: -0.4 }, { y: EYE_BOUNDS.minY }],
    ['a wall', { x: EYE_BOUNDS.minX + 5, y: 900, z: 2000 }, { x: 0.3, y: 0 }, { x: EYE_BOUNDS.minX }],
  ])('keeps the eye in the room, where the slide would take it past %s', (_, eye, viewOffset, end) => {
    const dir = start(0);
    dir.setFreePose({ ...FREE, eye, yaw: 0, pitch: 0, viewOffset });
    for (let t = 0; t < FREE_CENTER_MS; t += 10) {
      dir.tick(10);
      const now = dir.lookFrom().eye;
      expect(clampEye(now, EYE_BOUNDS)).toEqual(now);
    }
    expect(dir.lookFrom()).toMatchObject({ eye: end, viewOffset: NONE });
  });

  it('at once under reduced motion', () => {
    const dir = start(0, { reducedMotion: true });
    take(dir);
    dir.tick(10);
    expect(dir.lookFrom().viewOffset).toEqual(NONE);
  });

  it('until it glides back to a view, which has its own', () => {
    const dir = start(0);
    take(dir);
    run(dir, FREE_CENTER_MS);
    dir.focusSeat(3);
    run(dir, 100);
    expect(dir.lookFrom().viewOffset.y).toBeLessThan(0);
    run(dir, 1000);
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(seatView(3), VP) });
    take(dir);                                // and the next time it takes as long again
    dir.tick(10);
    expect(dir.lookFrom().viewOffset).not.toEqual(NONE);
    run(dir, FREE_CENTER_MS);
    expect(dir.lookFrom().viewOffset).toEqual(NONE);
  });

  it('so that a door ahead stands upright when it looks level', () => {
    const dir = start(0);
    const { fovY } = take(dir);
    run(dir, FREE_CENTER_MS);
    dir.setFreePose({ ...dir.lookFrom(), eye: { x: 1258, y: 900, z: 1500 }, yaw: 0, pitch: 0 });
    dir.tick(10);
    const pose = dir.lookFrom();
    expect(pose.fovY).toBe(fovY);
    expect(middleRay(pose, VP).y).toBeCloseTo(0, 12);   // the middle of the window too, not the lens alone
    for (const x of [600, 2100]) {
      const [foot, top] = [ROOM.floorY, 1827].map(y => project(pose, VP, { x, y, z: ROOM.minZ })!);
      expect(foot!.x).toBeCloseTo(top!.x, 9);
      expect(foot!.y).toBeGreaterThan(top!.y);
    }
  });
});

describe('Director — a far seat is seen from its own side', () => {
  const start = (more = {}): Director => {
    const { dir } = spy({ ...FAR_FACE, ...more });
    dir.present(game('a', 'p1'), []);
    dir.setViewport(VP);
    return dir;
  };
  const sideOf = (seat: number, vp = VP, inset = 0): CameraPose =>
    seatPose(camera(seatView(acrossSeat(seat)), vp, inset), vp, Math.PI);

  it('swings there when the turn passes, a quarter turn round at half time', () => {
    const dir = start();
    const from = dir.lookFrom();
    dir.present(game('a', 'p4'), []);       // seat 1
    expect(dir.lookFrom()).toEqual(from);
    expect(dir.cameraView()).toEqual(seatView(1));
    // It eases in as well as out, so it has done 5/32 of the turn at a quarter of the time.
    dir.tick(CAMERA_SWING_MS / 4);
    expect(dir.cameraShot().pose!.yaw).toBeCloseTo(-Math.PI * 5 / 32, 9);
    dir.tick(CAMERA_SWING_MS / 4);
    expect(dir.cameraShot().pose!.yaw).toBeCloseTo(-Math.PI / 2, 9);
    expect(dir.cameraShot().pose).toEqual(blendPose(from, sideOf(1), 0.5));
    dir.tick(CAMERA_SWING_MS / 2 - 1);
    expect(dir.cameraShot().pose).not.toEqual(sideOf(1));
    dir.tick(1.001);
    expect(dir.cameraShot()).toEqual({ preset: camera(seatView(1), VP), pose: sideOf(1) });
    expect(dir.isFollowing()).toBe(true);
  });

  it('goes from one far seat to the other without turning', () => {
    const dir = start();
    dir.focusSeat(1);
    run(dir, CAMERA_SWING_MS);
    dir.focusSeat(2);
    for (let t = 0; t < 260; t += 20) {
      const before = dir.lookFrom();
      dir.tick(20);
      expect(dir.lookFrom().yaw).toBe(Math.PI);
      expect(dir.lookFrom()).not.toEqual(before);
    }
    expect(dir.cameraShot().pose).toEqual(sideOf(2));
  });

  it.each([
    ['the whole table', (d: Director) => d.showTable(), TABLE_VIEW], ['a near seat', (d: Director) => d.focusSeat(3), seatView(3)],
  ])('swings back to %s, and is a preset again', (_, ask, view) => {
    const dir = start();
    dir.focusSeat(2);
    run(dir, CAMERA_SWING_MS);
    ask(dir);
    run(dir, CAMERA_SWING_MS - 20);
    expect(dir.cameraShot().pose).toBeDefined();
    run(dir, 20);
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(view, VP) });
  });

  it('turns round in the middle of a swing without a jump', () => {
    const dir = start();
    dir.focusSeat(2);
    run(dir, 150);
    const mid = dir.lookFrom();
    dir.present({ ...game('a', 'p1'), combat: attack }, []);
    dir.releaseCamera();                    // following again, so the attack shows the table
    expect(dir.cameraView()).toEqual(TABLE_VIEW);
    expect(dir.lookFrom()).toEqual(mid);
    run(dir, CAMERA_SWING_MS);
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(TABLE_VIEW, VP) });
  });

  it('goes on without a new start when it is sent to the other far seat on the way', () => {
    const [dir, undisturbed] = [start(), start()];
    for (const d of [dir, undisturbed]) { d.focusSeat(1); run(d, 350); }
    const mid = dir.lookFrom();
    dir.focusSeat(2);
    expect(dir.lookFrom()).toEqual(mid);
    for (let t = 350; t < CAMERA_SWING_MS; t += 10) {
      expect(dir.lookFrom().yaw).toBeCloseTo(undisturbed.lookFrom().yaw, 9);
      expect(dir.lookFrom()).not.toEqual(sideOf(2));
      dir.tick(10);
      undisturbed.tick(10);
    }
    expect(dir.cameraShot()).toEqual({ preset: camera(seatView(2), VP), pose: sideOf(2) });
  });

  it('starts from rest when it is sent back on the way, and takes a whole swing', () => {
    const dir = start();
    dir.showTable();
    run(dir, CAMERA_SWING_MS);
    dir.focusSeat(1);
    run(dir, 550);
    const { yaw } = dir.lookFrom();
    dir.showTable();
    expect(dir.lookFrom().yaw).toBe(yaw);
    dir.tick(10);
    expect(Math.abs(dir.lookFrom().yaw - yaw)).toBeLessThan(0.01);
    run(dir, CAMERA_SWING_MS - 20);
    expect(dir.cameraShot().pose).toBeDefined();
    dir.tick(10);
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(TABLE_VIEW, VP) });
  });

  it('makes room at the right of the screen as a near seat does', () => {
    const dir = start();
    dir.focusSeat(1);
    run(dir, CAMERA_SWING_MS);
    dir.setRightInset(300);
    expect(dir.cameraShot().pose).toEqual(sideOf(1, VP, 300));
    const small = { w: 1280, h: 720 };
    dir.setViewport(small);
    expect(dir.cameraShot().pose).toEqual(sideOf(1, small, 300));
  });

  it('pulls back for what that view does not show, and only for that', () => {
    const dir = start();
    dir.focusSeat(1);
    run(dir, CAMERA_SWING_MS);
    expect(dir.keepVisible([{ x: 300, y: 300 }])).toBe(false);
    expect(dir.keepVisible([{ x: 300, y: 300 }, { x: WORLD.w - 300, y: WORLD.h - 300 }])).toBe(true);
    run(dir, CAMERA_SWING_MS);
    expect(dir.cameraView()).toEqual(TABLE_VIEW);
    expect(dir.cameraShot().pose).toEqual(TABLE_FROM_FAR);   // from the side it was on
    dir.keepVisible([]);
    run(dir, CAMERA_SWING_MS);
    expect(dir.cameraShot().pose).toEqual(sideOf(1));
  });

  it('cuts there under reduced motion', () => {
    const dir = start({ reducedMotion: true });
    dir.focusSeat(2);
    expect(dir.cameraShot().pose).toEqual(sideOf(2));
    dir.showTable();
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(TABLE_VIEW, VP) });
  });
});

describe('Director — one swing a turn, and clockwise', () => {
  const BOTH_ENDS = [{ x: 300, y: 300 }, { x: WORLD.w - 300, y: WORLD.h - 300 }];   // no seat's view shows both
  const start = (active: string): Director => {
    const { dir } = spy(FAR_FACE);
    dir.present(game('a', active), []);
    dir.setViewport(VP);
    return dir;
  };
  const wrapped = (by: number): number => Math.atan2(Math.sin(by), Math.cos(by));
  /** How far the camera turns while `ms` go by: left is positive, clockwise from above negative. */
  const turns = (dir: Director, ms = 1000): { left: number; right: number } => {
    const sum = { left: 0, right: 0 };
    for (let t = 0, last = dir.lookFrom().yaw; t < ms; t += 10) {
      dir.tick(10);
      const { yaw } = dir.lookFrom();
      const by = wrapped(yaw - last);
      if (by > 0) sum.left += by; else sum.right -= by;
      last = yaw;
    }
    return sum;
  };
  const expectClockwise = (dir: Director): void => {
    const { left, right } = turns(dir);
    expect(left).toBeCloseTo(0, 9);
    expect(right).toBeCloseTo(Math.PI, 9);
  };

  it('keeps a far seat’s side through its turn, while the framing changes', () => {
    const dir = start('p4');                // seat 1
    const seat = dir.lookFrom();
    expect(seat.yaw).toBe(Math.PI);
    const reframes = (change: () => void, view: CameraView, pose: CameraPose): void => {
      change();
      for (let t = 0; t < 1000; t += 10) { dir.tick(10); expect(dir.lookFrom().yaw).toBe(Math.PI); }
      expect(dir.cameraView()).toEqual(view);
      expect(dir.cameraShot().pose).toEqual(pose);
    };
    const toTable = (change: () => void): void => reframes(change, TABLE_VIEW, TABLE_FROM_FAR);
    const toSeat = (change: () => void): void => reframes(change, seatView(1), seat);
    toTable(() => { dir.present({ ...game('a', 'p4'), combat: attack }, STEP); });
    toSeat(() => { dir.present(game('a', 'p4'), STEP); });
    toTable(() => { dir.setDeclaringCombat(true); });     // I am asked to block
    toSeat(() => { dir.setDeclaringCombat(false); });
    toTable(() => { dir.keepVisible(BOTH_ENDS); });       // a stack target or a payment out of the frame
    toSeat(() => { dir.keepVisible([]); });
  });

  it.each([
    ['a near seat', 'p4', 'p2', seatView(3), 0], ['a far seat', 'p1', 'p3', seatView(2), Math.PI],
  ])('swings once, clockwise, when the turn passes to %s', (_, from, to, view, yaw) => {
    const dir = start(from);
    dir.present(game('a', to), STEP);
    expectClockwise(dir);
    expect(dir.cameraView()).toEqual(view);
    expect(dir.lookFrom().yaw).toBe(yaw);
    expect(turns(dir)).toEqual({ left: 0, right: 0 });
  });

  it('changes sides with the turn though the whole table is shown before and after', () => {
    const dir = start('p4');
    dir.keepVisible(BOTH_ENDS);
    run(dir, 1000);
    dir.present(game('a', 'p1'), []);
    expect(dir.cameraView()).toEqual(TABLE_VIEW);
    expectClockwise(dir);
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(TABLE_VIEW, VP) });
  });

  it('shows the table from my side when I ask for it, and from theirs again when I let go', () => {
    const dir = start('p4');
    dir.present({ ...game('a', 'p4'), combat: attack }, []);
    run(dir, 1000);
    dir.showTable();
    expectClockwise(dir);
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(TABLE_VIEW, VP) });
    dir.releaseCamera();
    expectClockwise(dir);
    expect(dir.cameraShot().pose).toEqual(TABLE_FROM_FAR);
  });

  it('goes on around when it is sent back past the middle of a swing', () => {
    const dir = start('p1');
    dir.focusSeat(1);
    run(dir, 550);
    dir.focusSeat(0);
    const { left, right } = turns(dir);
    expect(left).toBeCloseTo(0, 9);
    expect(right).toBeGreaterThan(Math.PI);
    expect(dir.cameraShot()).toStrictEqual({ preset: camera(seatView(0), VP) });
  });

  it('glides from the free camera clockwise if that is more than a quarter turn, else the short way', () => {
    const dir = start('p1');
    dir.setFreePose({ ...FREE, yaw: -2 });
    dir.releaseCamera();
    const far = turns(dir);
    expect(far.left).toBeCloseTo(0, 9);
    expect(far.right).toBeCloseTo(2 * Math.PI - 2, 9);
    dir.setFreePose({ ...FREE, yaw: -0.8 });
    dir.releaseCamera();
    const near = turns(dir);
    expect(near.left).toBeCloseTo(0.8, 9);
    expect(near.right).toBeCloseTo(0, 9);
  });
});
