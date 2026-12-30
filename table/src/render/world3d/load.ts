// The `?renderer=3d` switch and the lazy load of the 3D library. `@pixi/3d` adds
// its backend to Pixi's list of renderer loaders as it is imported, and Pixi runs
// that list once, inside `app.init()`: so the import has to finish first.
//
// Only types may be imported from `@pixi/3d` here. This module is in the main
// bundle; the library must stay in its own chunk.

import type { View3D } from '@pixi/3d';
import { Application, RendererType, type ApplicationOptions, type Renderer, type WebGLRenderer } from 'pixi.js';
import { bakeFelt } from '../world/felt';
import type { WorldRenderer } from '../world/WorldRenderer';

export type RendererKind = '2d' | '3d';

/** Which renderer the page's query string asks for. Anything but an exact
 *  `renderer=3d` is the 2D table. */
export function rendererFromUrl(search: string): RendererKind {
  return new URLSearchParams(search).get('renderer') === '3d' ? '3d' : '2d';
}

/** The 3D library, or undefined (with a warning) when it can't be loaded. */
export async function loadPixi3d(): Promise<typeof import('@pixi/3d') | undefined> {
  try {
    return await import('@pixi/3d');
  } catch (err) {
    console.warn('[3d] could not load the 3D renderer, using the 2D table', err);
    return undefined;
  }
}

/** The renderer for this page. A promise while the 3D library loads; it falls back
 *  to 2D when the library can't be loaded. */
export function resolveRenderer(search: string): RendererKind | Promise<RendererKind> {
  if (rendererFromUrl(search) === '2d') return '2d';
  return loadPixi3d().then(lib => (lib === undefined ? '2d' : '3d'));
}

/** A running Pixi app for the asked renderer, and the renderer it can still be. The 3D
 *  library registers a loader for its backend, a chunk of its own, and `init` fails with
 *  it: so then (with a warning) the app starts over without loaders. Pixi has none itself,
 *  and what else that option skips was loaded by the first try. `makeApp` is for tests.
 *  An `init` that fails after it made a WebGL context leaves that context alive: Pixi has
 *  not assigned `app.renderer` yet, so there is nothing here to destroy it through. */
export async function startApp(
  options: Partial<ApplicationOptions>, renderer: RendererKind, makeApp = (): Application => new Application(),
): Promise<{ app: Application; renderer: RendererKind }> {
  const app = makeApp();
  try {
    await app.init(options);
    return { app, renderer };
  } catch (err) {
    if (renderer === '2d') throw err;
    console.warn('[3d] could not start the 3D renderer, using the 2D table', err);
  }
  const plain = makeApp();
  await plain.init({ ...options, skipExtensionImports: true });
  return { app: plain, renderer: '2d' };
}

/** The 3D table on an initialized renderer, or undefined (with a warning) when it can't
 *  start there. Undefined without a word when it is no longer wanted once its modules have
 *  loaded: `gone` says so, and the renderer may be destroyed then. `makeView` is for tests.
 *  `lookHeld` is whether the free camera is being held. */
export async function startWorld3D(
  renderer: Renderer, gone = (): boolean => false, makeView?: () => View3D, lookHeld = (): boolean => false,
): Promise<WorldRenderer | undefined> {
  try {
    if (!canDraw3d(renderer)) throw new Error('it needs WebGL 2 or WebGPU');
    const [{ World3D }, { rasterLabel }, { bakePicture }, { bakeRoomImages }, { modelFiles }] = await Promise.all(
      [import('./World3D'), import('./surfaces'), import('./cards'), import('./room'), import('./room-models')]);
    if (gone()) return undefined;
    return new World3D({
      bakeFelt: () => bakeFelt(renderer),
      roomImages: bakeRoomImages,
      models: modelFiles,
      labelTexture: (text, resolution) => {
        const texture = rasterLabel(text, resolution);
        // To the GPU now, not when it is first drawn: the time that takes is in the budget.
        renderer.texture.initSource(texture.source);
        return texture;
      },
      bake: (target, resolution) => bakePicture(renderer, target, resolution),
      resolution: () => renderer.resolution,
      now: () => performance.now(),
      lookHeld,
    }, makeView);
  } catch (err) {
    if (gone()) return undefined;
    console.warn('[3d] could not start the 3D table, using the 2D one', err);
    return undefined;
  }
}

/** Pixi itself makes do with WebGL 1 or a plain canvas; the 3D library does not. */
function canDraw3d(renderer: Renderer): boolean {
  if (renderer.type === RendererType.WEBGL) return (renderer as WebGLRenderer).context.webGLVersion === 2;
  return renderer.type === RendererType.WEBGPU;
}
