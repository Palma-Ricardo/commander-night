// A TableScene that runs in node. The Director, layout and actors are the real
// ones; the renderer and the card textures are stand-ins, and so is text measuring
// (node has no canvas). `mount` never runs, so its DOM listeners are not attached.

import { View3D } from '@pixi/3d';
import { beforeAll } from 'vitest';
import { BrowserAdapter, DOMAdapter, Texture, TextureSource } from 'pixi.js';
import type { FederatedPointerEvent, ICanvas } from 'pixi.js';
import type { CardActor } from '../src/render/CardActor';
import { World2D } from '../src/render/world/World2D';
import type { WorldRenderer } from '../src/render/world/WorldRenderer';
import type { RendererKind } from '../src/render/world3d/load';
import { World3D, type World3DTextures } from '../src/render/world3d/World3D';
import { BASE_STEP_MS, Director } from '../src/scene/Director';
import type { FurnitureModel } from '../src/scene/furniture';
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

/** A blank picture for whatever the 3D table would bake. */
export const image = (width = 8, height = 8): Texture =>
  new Texture({ source: new TextureSource({ width, height }) });

/** A real 3D table, on a screen of this size, that draws nothing: every picture it would
 *  bake is blank, and its clock stands still. */
export function world3d(width = 1920, height = 1080, textures: Partial<World3DTextures> = {}): World3D {
  return new World3D({
    bakeFelt: () => image(), roomImages: () => ({ floor: image(), wall: image() }), labelTexture: () => image(),
    bake: () => ({ texture: image(), rect: { x: 0, y: 0, w: 8, h: 8 } }),
    resolution: () => 1, now: () => 0, lookHeld: () => false, ...textures,
  }, () => new View3D({ width, height }));
}

/** The box around a `cardFace` drawn flat on the screen, turned about its center. */
export function boxOnScreen({ x, y, rotation, scale }: { x: number; y: number; rotation: number; scale: number }): ScreenAnchor {
  const w = 200 * scale, h = 280 * scale;
  const [cos, sin] = [Math.abs(Math.cos(rotation)), Math.abs(Math.sin(rotation))];
  const width = w * cos + h * sin, height = w * sin + h * cos;
  return { left: x - width / 2, top: y - height / 2, width, height };
}

/** Keeps the furniture that `world` is given from now on. Returns what it was given last. */
export function recordFurniture(world: WorldRenderer): () => FurnitureModel {
  let last: FurnitureModel | undefined;
  const set = world.setFurniture.bind(world);
  world.setFurniture = model => { last = model; set(model); };
  return () => {
    if (last === undefined) throw new Error('the world has been given no furniture');
    return last;
  };
}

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

/** `face` is every card's texture, so it sets their size. The table is a real `World3D`
 *  unless you ask for the 2D one or pass another. */
export function mountScene(
  face: Texture = Texture.WHITE,
  { renderer = '3d' as RendererKind,
    world = (renderer === '3d' ? world3d() : new World2D(() => Texture.WHITE)) as WorldRenderer } = {},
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
    /** Run the frame loop, the world's included, well past the end of any transition. */
    settle: () => { for (let t = 0; t < BASE_STEP_MS * 3; t += 16) inner.director.tick(16); },
  };
}
