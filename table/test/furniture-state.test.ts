// Which state the nameplates and seat chips are drawn from. A prompt lands moments
// after the state it belongs to, while the table is still easing into that state,
// and redraws the furniture: it must redraw the state being eased *into*. Nothing
// redraws furniture when the ease finishes, so an older state would stay up.

import { describe, expect, it } from 'vitest';
import type { Text } from 'pixi.js';
import type { CombatGroup, GameState, PromptStoreState } from '@night/core';
import { mkPlayer, mkState } from './helpers';
import { mountScene, standInCanvas } from './scene-harness';

standInCanvas();

const incomingOn = ({ inner }: ReturnType<typeof mountScene>): string[] =>
  inner.furnitureLabels.view.children.map(n => (n as Text).text).filter(t => t.includes('incoming'));

// You attack Ana with two 2/2s, declared one at a time as XMage does.
const you = mkPlayer('p1', 'You', { human: true, creatures: 2, lands: 0, handSize: 0 });
const ana = mkPlayer('p2', 'Ana', { creatures: 0, lands: 0, handSize: 0 });
const attackers = you.battlefield.map(c => c.id);

const attacking = (n: number): GameState => {
  const combat: CombatGroup[] = attackers.slice(0, n)
    .map(id => ({ attackerIds: [id], defenderId: 'p2', blockerIds: [], blocked: false }));
  return mkState([you, ana], 'p1', n > 0 ? { combat } : {});
};

const declareAsk = (promptId: number, declared: string[]): PromptStoreState => ({
  selected: [], inflight: false, cantPay: [],
  pending: {
    kind: 'priority', promptId, message: 'Select attackers', playable: {},
    combat: { role: 'attackers', candidates: attackers.filter(id => !declared.includes(id)), declared },
  } as unknown as PromptStoreState['pending'],
});

describe('the incoming damage chip', () => {
  it('counts every attacker when the next ask lands mid-animation', () => {
    const t = mountScene();
    t.scene.present(attacking(0));
    t.scene.setPrompt(declareAsk(1, []));
    t.settle();
    expect(incomingOn(t)).toEqual([]);

    for (const n of [1, 2]) {
      t.scene.present(attacking(n), [{ k: 'attack', attackerIds: [attackers[n - 1]!], defenderId: 'p2' }]);
      t.scene.setPrompt(declareAsk(n + 1, attackers.slice(0, n)));
      expect(incomingOn(t)).toEqual([`⚔ ${2 * n} incoming`]);
      t.settle();
      expect(incomingOn(t)).toEqual([`⚔ ${2 * n} incoming`]);
    }
  });

  it('survives a resize mid-animation', () => {
    const t = mountScene();
    t.scene.present(attacking(1));
    t.scene.present(attacking(2), [{ k: 'attack', attackerIds: [attackers[1]!], defenderId: 'p2' }]);
    t.scene.resize();
    t.settle();
    expect(incomingOn(t)).toEqual(['⚔ 4 incoming']);
  });
});
