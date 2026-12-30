// The start of the 3D table: the lazy load of what it needs, and the reason when it can't
// start. `@pixi/3d` adds its backend to Pixi's list of renderer loaders as it is imported,
// and Pixi runs that list once, inside `app.init()`: so the import has to finish first.
//
// Only types may be imported from `@pixi/3d` here. This module is in the main
// bundle; the library must stay in its own chunk.

import type { View3D } from '@pixi/3d';
import {
  Application, Container, DOMAdapter, isWebGPUSupported, RendererType,
  type ApplicationOptions, type Renderer, type WebGLRenderer,
} from 'pixi.js';
import { camera, TABLE_VIEW } from '../../camera/camera';
import { bakeFelt } from '../world/felt';
import type { WorldRenderer } from '../world/WorldRenderer';
import type { World3D } from './World3D';

/** Why there is no table: a chunk that did not arrive, a browser that can't draw it, or
 *  anything else. */
export type StartFailure = 'download' | 'unsupported' | 'start';

/** Thrown while the table starts, where the reason is known. Its message says what went wrong
 *  too, as not every console prints an error's cause. */
export class StartError extends Error {
  constructor(readonly failure: StartFailure, cause: unknown) {
    super(`${failure}: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

async function import3d() {
  const [, { World3D }, { rasterLabel }, { bakePicture }, { bakeRoomImages }, { modelFiles }] = await Promise.all([
    import('@pixi/3d'), import('./World3D'), import('./surfaces'), import('./cards'), import('./room'), import('./room-models'),
  ]);
  return { World3D, rasterLabel, bakePicture, bakeRoomImages, modelFiles };
}

export type Modules3d = Awaited<ReturnType<typeof import3d>>;

let modules: Promise<Modules3d> | undefined;

/** Everything of the 3D table that is not in the main bundle, asked for once, all at the
 *  same time. A failure is for whoever awaits it: until then it is no unhandled rejection. */
export function preload3d(): Promise<Modules3d> {
  if (modules === undefined) {
    modules = import3d();
    modules.catch(() => {});
  }
  return modules;
}

/** A running Pixi app that can draw in 3D, or a `StartError`. Pixi fetches its own renderer
 *  and the 3D library's backend, chunks of their own, inside `init`: where the browser could
 *  have drawn the table, it is taken that one of them is what failed.
 *  An `init` that fails after it made a WebGL context leaves that context alive: Pixi has
 *  not assigned `app.renderer` yet, so there is nothing here to destroy it through. */
export async function startApp(options: Partial<ApplicationOptions>): Promise<Application> {
  try {
    await preload3d();
  } catch (cause) {
    throw new StartError('download', cause);
  }
  const app = new Application();
  try {
    await app.init(options);
  } catch (cause) {
    throw new StartError(await browserDraws3d() ? 'download' : 'unsupported', cause);
  }
  return app;
}

/** The 3D table on an initialized renderer, with its room made and drawn once, or (with a
 *  warning) why it can't start or can't be drawn there. `gone` says that it is no longer
 *  wanted, and the renderer may be destroyed then: the answer means nothing, and there is
 *  no warning. `makeView` is for tests. `lookHeld` is whether the free camera is being held. */
export async function startWorld3D(
  renderer: Renderer, gone = (): boolean => false, makeView?: () => View3D, lookHeld = (): boolean => false,
): Promise<World3D | { failed: StartFailure }> {
  let failed: StartFailure = 'unsupported';
  try {
    if (!canDraw3d(renderer)) throw new Error('it needs WebGL 2 or WebGPU');
    failed = 'download';
    const { World3D, rasterLabel, bakePicture, bakeRoomImages, modelFiles } = await preload3d();
    failed = 'start';
    if (gone()) return { failed };
    const world = new World3D({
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
    try {
      drawOnce(world, renderer);
    } catch (err) {
      // Half made, it may not come apart either: the reason it failed is the one to tell.
      try { world.destroy(); } catch { /* what is left of it is lost */ }
      throw err;
    }
    return world;
  } catch (err) {
    if (!gone()) console.warn('[3d] could not start the 3D table', err);
    return { failed };
  }
}

/** Draw the bare table and the room, while its failure can still be told. Throws
 *  when that fails, and only warns of a WebGL error that leaves a picture. Nobody sees this
 *  picture: the app draws its own before the next one is shown. (WebGPU reports a bad shader
 *  only later, so there only what throws is caught.) */
function drawOnce(world: WorldRenderer, renderer: Renderer): void {
  const viewport = { w: renderer.screen.width, h: renderer.screen.height };
  world.setCamera({ preset: camera(TABLE_VIEW, viewport) }, viewport);
  world.setFurniture({ shapes: [], labels: [], placardShapes: [], placardLabels: [] });
  world.frame(0);
  const gl = renderer.type === RendererType.WEBGL ? (renderer as WebGLRenderer).gl : undefined;
  if (gl !== undefined) glErrors(gl);   // whatever went before is not ours
  // In a container of its own, because Pixi treats what it is told to draw as a root from
  // then on.
  const stage = new Container();
  stage.addChild(world.view);
  try {
    renderer.render({ container: stage });
  } finally {
    stage.removeChild(world.view);
    stage.destroy();
  }
  if (gl === undefined) return;
  const errors = glErrors(gl);
  if (errors.length === 0) return;
  const what = `WebGL errors in the first frame: ${errors.map(code => `0x${code.toString(16)}`).join(', ')}`;
  // Pixi only logs a shader that does not compile. What it then draws is refused, as an
  // invalid operation. The other kinds skip one call or, as a lost context, pass.
  const broken: number[] = [gl.INVALID_OPERATION, gl.INVALID_FRAMEBUFFER_OPERATION, gl.OUT_OF_MEMORY];
  if (errors.some(code => broken.includes(code))) throw new Error(what);
  console.warn(`[3d] ${what}`);
}

/** The errors WebGL has noted since it was last asked. It notes one of each kind, and asking
 *  takes one away; there are fewer kinds than the limit here. */
function glErrors(gl: WebGL2RenderingContext): number[] {
  const errors: number[] = [];
  for (let code = gl.getError(); code !== gl.NO_ERROR && errors.length < 8; code = gl.getError()) errors.push(code);
  return errors;
}

/** Pixi itself makes do with WebGL 1 or a plain canvas; the 3D library does not. */
function canDraw3d(renderer: Renderer): boolean {
  if (renderer.type === RendererType.WEBGL) return (renderer as WebGLRenderer).context.webGLVersion === 2;
  return renderer.type === RendererType.WEBGPU;
}

/** The same of a browser whose renderer did not get made. */
async function browserDraws3d(): Promise<boolean> {
  try {
    const gl = DOMAdapter.get().createCanvas().getContext('webgl2');
    gl?.getExtension('WEBGL_lose_context')?.loseContext();   // there are only so many
    return gl !== null || await isWebGPUSupported();
  } catch {
    return false;
  }
}
