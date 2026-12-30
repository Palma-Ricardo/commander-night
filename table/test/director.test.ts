import { describe, expect, it } from 'vitest';
import type { GameEvent, GameState } from '@night/core';
import { Director, BASE_STEP_MS, type DirectorSink } from '../src/scene/Director';
import { camera, seatView, TABLE_VIEW, worldToScreen } from '../src/camera/camera';
import type { CameraShot } from '../src/camera/pose';
import { mkCard, mkPlayer, mkState } from './helpers';
import { WORLD } from '../src/layout/world';
import type { Size } from '../src/layout/types';
import { stackGutterWidth } from '../src/layout/screen';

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
        .map(c => worldToScreen(p, c).x));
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
    const moved = dir.keepVisible([{ x: 2200, y: 200 }]);   // deep in the far quadrant
    expect(moved).toBe(true);
    expect(dir.cameraView()).toEqual(TABLE_VIEW);
    // the prompt clears (or the spell resolves) → the transient pull-back releases
    // and the camera returns to the pin it was on, rather than sticking on the table.
    expect(dir.keepVisible([])).toBe(true);
    expect(dir.cameraView()).toEqual(seatView(0));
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
