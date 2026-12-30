// A TableScene that runs in node. The Director, layout and actors are the real
// ones; the renderer and the card textures are stand-ins, and so is text measuring
// (node has no canvas). `mount` never runs, so its DOM listeners are not attached.

import { beforeAll } from 'vitest';
import { BrowserAdapter, DOMAdapter, Texture, TextureSource } from 'pixi.js';
import type { FederatedPointerEvent, ICanvas } from 'pixi.js';
import type { CardActor } from '../src/render/CardActor';
import { World2D } from '../src/render/world/World2D';
import type { WorldRenderer } from '../src/render/world/WorldRenderer';
import type { RendererKind } from '../src/render/world3d/load';
import { BASE_STEP_MS, Director } from '../src/scene/Director';
import type { ScreenAnchor } from '../src/scene/interaction';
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

/** A card texture of the size the real ones have. The default one is a single pixel. */
export const cardFace = (): Texture => new Texture({ source: new TextureSource({ width: 200, height: 280 }) });

interface Internals {
  app: unknown;
  textures: unknown;
  screenTextures: unknown;
  world: WorldRenderer;
  director: Director;
  listenToWorld(): void;
  facingOfSeat(display: number): number;
  screenBounds(actor: CardActor): ScreenAnchor;
  actors: Map<string, CardActor>;
}

/** `face` is every card's texture, so it sets their size. With `renderer` '3d' the scene
 *  treats `world` as the 3D table, though it is a 2D one unless you pass another. */
export function mountScene(
  face: Texture = Texture.WHITE,
  { renderer = '2d' as RendererKind, world = new World2D(() => Texture.WHITE) as WorldRenderer } = {},
) {
  const scene = new TableScene();
  scene.renderer = renderer;
  const inner = scene as unknown as Internals;
  inner.app = {
    screen: { width: 1920, height: 1080 }, stage: { position: { set() {} } },
    canvas: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
  };
  inner.textures = inner.screenTextures = { face: () => face, faceDown: () => face };
  inner.world = world;
  inner.listenToWorld();
  inner.director = new Director(scene, { facing: seat => inner.facingOfSeat(seat), placardsSlide: world.deep });
  return {
    scene,
    inner,
    /** The box around a card on the screen, whoever draws it. */
    boundsOf: (actor: CardActor): ScreenAnchor => inner.screenBounds(actor),
    /** Report a pointer on a card as Pixi would: to the card itself, or on the table to
     *  the one view that listens there, which then picks the card at `event.global`. */
    emit: (actor: CardActor, type: string, event: object): void => {
      const view = actor.space === 'world' ? inner.world.view : actor.view;
      view.emit(type as 'pointerdown', event as FederatedPointerEvent);
    },
    /** Run the frame loop well past the end of any transition. */
    settle: () => { for (let t = 0; t < BASE_STEP_MS * 3; t += 16) inner.director.tick(16); },
  };
}
