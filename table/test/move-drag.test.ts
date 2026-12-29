// The rules of dragging a battlefield card, apart from the scene.

import type { GameState, PromptStoreState } from '@night/core';
import { describe, expect, it, vi } from 'vitest';
import { canMoveCards, createMoveThrottle, isFighting, isMovable } from '../src/scene/move-drag';
import { mkCreature, mkPerm, mkPlayer, mkState } from './helpers';

const perm = (owner: string, id: string, attachedTo?: string) =>
  ({ ...mkPerm(owner, { ...mkCreature(id), id }), ...(attachedTo === undefined ? {} : { attachedTo }) });
const state = (o: Partial<GameState> = {}): GameState => mkState([
  mkPlayer('p1', 'You', { battlefield: [perm('p1', 'mine'), perm('p1', 'aura', 'mine'), perm('p1', 'curse', 'p2')] }),
  mkPlayer('p2', 'Ana', { battlefield: [perm('p2', 'theirs')] }),
], 'p1', o);
const asking = (pending?: object): PromptStoreState =>
  ({ selected: [], inflight: false, cantPay: [], pending } as unknown as PromptStoreState);

describe('canMoveCards', () => {
  const stack = [{ id: 's1' }] as unknown as GameState['stack'];
  const combat = { role: 'attackers', candidates: [], declared: [] };
  it.each([
    ['nothing asked', undefined, [], true],
    ['nothing asked, something on the stack', undefined, stack, true],
    ['plain priority', { kind: 'priority' }, [], true],
    ['plain priority with something on the stack', { kind: 'priority' }, stack, false],
    ['a combat declaration', { kind: 'priority', combat }, [], false],
    ['a target pick', { kind: 'chooseTargets' }, [], false],
    ['a payment', { kind: 'payMana' }, [], false],
  ])('%s', (_, pending, onStack, allowed) => {
    expect(canMoveCards(asking(pending), state({ stack: onStack }))).toBe(allowed);
  });
});

describe('isMovable', () => {
  it.each([
    ['mine', true], ['theirs', false], ['aura', false], ['curse', false], ['nowhere', false],
  ])('%s: %s', (id, movable) => {
    expect(isMovable(state(), 'p1', id)).toBe(movable);
  });
});

it('isFighting covers attackers and blockers', () => {
  const s = state({ combat: [{ attackerIds: ['mine'], blockerIds: ['theirs'], defenderId: 'p2', blocked: true }] });
  expect(['mine', 'theirs', 'aura'].map(id => isFighting(s, id))).toEqual([true, true, false]);
});

describe('createMoveThrottle', () => {
  function throttled() {
    let now = 1000;
    const send = vi.fn();
    const throttle = createMoveThrottle(send, () => now);
    return { send, at: (ms: number, u: number) => { now = 1000 + ms; throttle.update(u, 0.5); } };
  }

  it('forwards the first update, and after each gap the latest', () => {
    const t = throttled();
    t.at(0, 0.1);
    t.at(16, 0.2);
    t.at(49, 0.3);
    t.at(50, 0.4);
    t.at(99, 0.5);
    t.at(101, 0.6);
    expect(t.send.mock.calls).toEqual([[0.1, 0.5], [0.4, 0.5], [0.6, 0.5]]);
  });

  it('forwards where the pointer came to rest, once', () => {
    const t = throttled();
    t.at(0, 0.1);
    for (const ms of [16, 32, 48, 64, 200, 400]) t.at(ms, 0.2);
    expect(t.send.mock.calls).toEqual([[0.1, 0.5], [0.2, 0.5]]);
  });
});
