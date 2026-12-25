// Which state the nameplates and seat chips are drawn from. A prompt lands moments
// after the state it belongs to, while the table is still easing into that state,
// and redraws the furniture: it must redraw the state being eased *into*. Nothing
// redraws furniture when the ease finishes, so an older state would stay up.
//
// The Director, layout and furniture are the real ones. The renderer and the card
// textures are stand-ins, and so is text measuring (node has no canvas).

import { beforeAll, describe, expect, it } from 'vitest';
import { BrowserAdapter, DOMAdapter, PerspectiveMesh, Texture } from 'pixi.js';
import type { ICanvas, Text } from 'pixi.js';
import type { CombatGroup, GameState, PromptStoreState } from '@night/core';
import { BASE_STEP_MS, Director } from '../src/scene/Director';
import type { FurnitureLabels } from '../src/scene/FurnitureLabels';
import { TableScene } from '../src/scene/TableScene';
import { mkPlayer, mkState } from './helpers';

beforeAll(() => {
  const ctx = {
    measureText: (t: string) => ({
      width: t.length * 8, actualBoundingBoxLeft: 0, actualBoundingBoxRight: t.length * 8,
      actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2,
    }),
  };
  DOMAdapter.set({
    ...BrowserAdapter,
    createCanvas: () => ({ width: 0, height: 0, getContext: () => ctx }) as unknown as ICanvas,
    getCanvasRenderingContext2D: () => class {} as never,
  });
});

interface Internals {
  app: unknown;
  textures: unknown;
  feltTex: Texture;
  feltMesh: PerspectiveMesh;
  director: Director;
  furnitureLabels: FurnitureLabels;
}

function mountScene() {
  const scene = new TableScene();
  const inner = scene as unknown as Internals;
  inner.app = { screen: { width: 1920, height: 1080 }, stage: { position: { set() {} } } };
  inner.textures = { face: () => Texture.WHITE, faceDown: () => Texture.WHITE };
  inner.feltTex = Texture.WHITE;   // already baked
  inner.feltMesh = new PerspectiveMesh({ texture: Texture.WHITE, verticesX: 2, verticesY: 2 });
  inner.director = new Director(scene);
  return {
    scene,
    /** Run the frame loop well past the end of any transition. */
    settle: () => { for (let t = 0; t < BASE_STEP_MS * 3; t += 16) inner.director.tick(16); },
    incoming: () => inner.furnitureLabels.view.children
      .map(n => (n as Text).text).filter(t => t.includes('incoming')),
  };
}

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
    expect(t.incoming()).toEqual([]);

    for (const n of [1, 2]) {
      t.scene.present(attacking(n), [{ k: 'attack', attackerIds: [attackers[n - 1]!], defenderId: 'p2' }]);
      t.scene.setPrompt(declareAsk(n + 1, attackers.slice(0, n)));
      expect(t.incoming()).toEqual([`⚔ ${2 * n} incoming`]);
      t.settle();
      expect(t.incoming()).toEqual([`⚔ ${2 * n} incoming`]);
    }
  });

  it('survives a resize mid-animation', () => {
    const t = mountScene();
    t.scene.present(attacking(1));
    t.scene.present(attacking(2), [{ k: 'attack', attackerIds: [attackers[1]!], defenderId: 'p2' }]);
    t.scene.resize();
    t.settle();
    expect(t.incoming()).toEqual(['⚔ 4 incoming']);
  });
});
