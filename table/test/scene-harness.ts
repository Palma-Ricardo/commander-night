// A TableScene that runs in node. The Director, layout and actors are the real
// ones; the renderer and the card textures are stand-ins, and so is text measuring
// (node has no canvas). `mount` never runs, so its DOM listeners are not attached.

import { beforeAll } from 'vitest';
import { BrowserAdapter, DOMAdapter, PerspectiveMesh, Texture } from 'pixi.js';
import type { ICanvas } from 'pixi.js';
import type { CardActor } from '../src/render/CardActor';
import { BASE_STEP_MS, Director } from '../src/scene/Director';
import type { FurnitureLabels } from '../src/scene/FurnitureLabels';
import { TableScene } from '../src/scene/TableScene';

/** Call at the top of a test file that mounts a scene. Every glyph is 8 px wide, or
 *  `em` of its font size when given. */
export function standInCanvas(em?: number): void {
  beforeAll(() => {
    const ctx = {
      font: '',
      measureText(t: string) {
        const px = Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 10);
        const width = t.length * (em === undefined ? 8 : em * px);
        return {
          width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width,
          actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2,
        };
      },
    };
    DOMAdapter.set({
      ...BrowserAdapter,
      createCanvas: () => ({ width: 0, height: 0, getContext: () => ctx }) as unknown as ICanvas,
      getCanvasRenderingContext2D: () => class {} as never,
    });
  });
}

interface Internals {
  app: unknown;
  textures: unknown;
  feltTex: Texture;
  feltMesh: PerspectiveMesh;
  director: Director;
  furnitureLabels: FurnitureLabels;
  stackWorldLayer(): void;
  actors: Map<string, CardActor>;
}

export function mountScene() {
  const scene = new TableScene();
  const inner = scene as unknown as Internals;
  inner.app = {
    screen: { width: 1920, height: 1080 }, stage: { position: { set() {} } },
    canvas: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
  };
  inner.textures = { face: () => Texture.WHITE, faceDown: () => Texture.WHITE };
  inner.feltTex = Texture.WHITE;   // already baked
  inner.feltMesh = new PerspectiveMesh({ texture: Texture.WHITE, verticesX: 2, verticesY: 2 });
  inner.stackWorldLayer();
  inner.director = new Director(scene);
  return {
    scene,
    inner,
    /** Run the frame loop well past the end of any transition. */
    settle: () => { for (let t = 0; t < BASE_STEP_MS * 3; t += 16) inner.director.tick(16); },
  };
}
