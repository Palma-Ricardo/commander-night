// Destroy options for display trees the render layer owns outright.
//
// Pixi v8 frees a Graphics' own GraphicsContext on a bare `destroy()`, but as soon
// as an options object is passed it wants `context: true` spelled out. With only
// `{ children: true }` the shape data stays registered with the renderer until its
// idle GC gets there. No Graphics here shares its context, so it is always safe.

import type { DestroyOptions } from 'pixi.js';

/** Free a tree and its shapes. Leaves textures alone: the caches own those. */
export const FREE_TREE = { children: true, context: true } as const satisfies DestroyOptions;
