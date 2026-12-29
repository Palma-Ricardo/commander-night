// The `?renderer=3d` switch and the lazy load of the 3D library. `@pixi/3d` adds
// its backend to Pixi's list of renderer loaders as it is imported, and Pixi runs
// that list once, inside `app.init()`: so the import has to finish first.
//
// Only types may be imported from `@pixi/3d` here. This module is in the main
// bundle; the library must stay in its own chunk.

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

/** TEMPORARY (E4a task 1): loads and mounts the 3D probe, and returns its teardown.
 *  When it can't start, warns and calls `fallBack` instead. */
export async function startProbe(host: HTMLElement, fallBack: () => void): Promise<(() => void) | undefined> {
  try {
    const { mountProbe } = await import('./probe');
    return await mountProbe(host);
  } catch (err) {
    console.warn('[3d] could not start the 3D probe, using the 2D table', err);
    fallBack();
    return undefined;
  }
}
