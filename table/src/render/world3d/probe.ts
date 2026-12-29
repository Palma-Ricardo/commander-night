// TEMPORARY (E4a task 1): a static 3D table to judge `@pixi/3d` by before the scene
// is moved onto it, shown for `?renderer=3d&probe=1`. It answers three questions:
// are the colors right in every browser, does a full board hold its frame rate, and
// does a click pick the top card of a pile. Loaded lazily; nothing else uses it.

import { Container3D, CubeGeometry, FlatMaterial, Mesh3D, PlaneGeometry, View3D } from '@pixi/3d';
import type { Pointer3DEvent } from '@pixi/3d';
import type { Card, ScryfallResolver } from '@night/core';
import { Application, Matrix, PerspectiveMesh, Texture } from 'pixi.js';
import { demoKeyframe } from '../../fixtures/keyframe';
import { WORLD } from '../../layout/world';
import { TableScene } from '../../scene/TableScene';
import { CardTextures } from '../textures';

const UNIT = 0.01;   // table px → 3D units
const CARD = { w: 1.24, h: 1.14 } as const;    // an art box at the 2D board's scale
const BACK = { w: 0.84, h: 1.18 } as const;    // a pile card
const LIFT = 0.002;                             // height between one card and the next
const DECK_STEP = 0.012;                        // a deck card's thickness
const PER_SEAT = 25, COLUMNS = 7;
const TOKENS = 30, DECK = 60;
const FRAMES = 120;                             // the readout's window

/** What `scripts/probe-shoot.mjs` reads and aims with. */
export interface ProbeHandle {
  picked: string | undefined;
  /** Canvas position of a point on a card, `dx`/`dz` table units from its center. */
  screenOf(key: string, dx?: number, dz?: number): { x: number; y: number } | null;
  /** Over the last 120 frames; `seen` counts every frame since the start. */
  frameTimes(): { avg: number; worst: number; seen: number };
  gpu(): string;
}

/** No network art: every face stays the text frame, so a shot is repeatable. */
const NO_ART: ScryfallResolver = {
  store: { getState: () => ({ images: {} }) } as unknown as ScryfallResolver['store'],
  resolve: () => {},
  keyOf: () => '',
  misses: () => [],
  dispose: () => {},
};

/** The real table's felt. The bake is private to TableScene, which this task leaves
 *  alone, so it runs here against a stand-in that has the two fields it touches. */
function bakedFelt(app: Application): Texture {
  const feltMesh = new PerspectiveMesh({ texture: Texture.WHITE, verticesX: 2, verticesY: 2 });
  const stand = Object.assign(Object.create(TableScene.prototype) as object, { app, feltMesh });
  (stand as unknown as { rebuildFelt(): void }).rebuildFelt();
  const felt = feltMesh.texture;
  feltMesh.destroy();
  return felt;
}

/** Before the first upload: the mip chain is allocated with the texture. */
function sharpen(tex: Texture): Texture {
  tex.source.autoGenerateMipmaps = true;
  tex.source.style.mipmapFilter = 'linear';
  tex.source.style.maxAnisotropy = 16;
  tex.source.style.update();
  return tex;
}

/** Mounts the probe and returns its teardown. A failed start leaves nothing behind. */
export async function mountProbe(host: HTMLElement): Promise<() => void> {
  const undo: (() => void)[] = [];
  const stop = (): void => {
    while (undo.length > 0) undo.pop()!();
  };
  try {
    await build(host, undo);
  } catch (err) {
    stop();
    throw err;
  }
  return stop;
}

/** Each thing that needs undoing is pushed onto `undo` as soon as it exists. */
async function build(host: HTMLElement, undo: (() => void)[]): Promise<void> {
  const app = new Application();
  await app.init({
    background: 0x0d0b0a, antialias: true, resizeTo: host,
    resolution: Math.min(window.devicePixelRatio || 1, 2), autoDensity: true,
  });
  undo.push(() => app.destroy(true, { children: true }));
  host.appendChild(app.canvas);

  const textures = new CardTextures(app.renderer, NO_ART);
  undo.push(() => textures.destroy());
  await textures.loadCardBack();
  const felt = bakedFelt(app);
  undo.push(() => felt.destroy(true));

  const view = new View3D({ autoResize: true, toneMapping: 'none' });
  app.stage.addChild(view);
  view.camera.fov = 45;
  view.camera.near = 0.5;
  view.camera.far = 200;
  view.camera.position.set(0, 19, 13);
  view.camera.lookAt({ x: 0, y: 0, z: 0.6 });

  const flat = { x: -Math.PI / 2, y: 0, z: 0 };
  new Mesh3D({
    geometry: new PlaneGeometry({ width: WORLD.w * UNIT, height: WORLD.h * UNIT, flipV: true }),
    material: new FlatMaterial({ baseColorTexture: felt, alphaMode: 'mask' }),
    rotation: flat,
    parent: view.root,
  });

  // ── picking ──────────────────────────────────────────────────────────────────
  const label = document.createElement('div');
  label.style.cssText = 'position:absolute;left:12px;bottom:12px;z-index:50;padding:8px 12px;white-space:pre;'
    + 'pointer-events:none;border-radius:6px;background:rgba(0,0,0,.75);color:#fff;font:14px/1.4 monospace';
  host.appendChild(label);
  undo.push(() => label.remove());

  const nodes = new Map<string, Container3D>();
  const outline = new Mesh3D({ material: new FlatMaterial({ baseColor: 0xffe14a }) });
  outline.eventMode = 'none';
  // Under its own card but over the next one down.
  outline.position.set(0, 0, -LIFT / 2);
  const outlines = {
    card: new PlaneGeometry({ width: CARD.w + 0.12, height: CARD.h + 0.12 }),
    back: new PlaneGeometry({ width: BACK.w + 0.12, height: BACK.h + 0.12 }),
  };
  let picked: string | undefined;

  const place = (key: string, mesh: Mesh3D, shape: 'card' | 'back', x: number, y: number, z: number, facing = 0): void => {
    // The holder turns about the table's up axis; the mesh inside lies flat.
    const node = new Container3D({ position: { x, y, z }, rotation: { x: 0, y: facing, z: 0 }, parent: view.root });
    const card = new Container3D({ rotation: flat, eventMode: 'static', cursor: 'pointer', parent: node });
    card.addChild(mesh);
    card.on('pointertap', (e: Pointer3DEvent) => {
      if (e.button !== 0) return;
      picked = key;
      outline.geometry = outlines[shape];
      card.addChild(outline);
      write();
    });
    nodes.set(key, card);
  };

  // ── cards ────────────────────────────────────────────────────────────────────
  const { players, me } = demoKeyframe.state;
  const pool: Card[] = [...players.flatMap(p => [...p.battlefield, ...p.graveyard]), ...(me?.hand ?? [])];
  const token = pool.find(c => c.token === true)!;
  const cardGeometry = new PlaneGeometry({ width: CARD.w, height: CARD.h, flipV: true });
  const materials = new Map<Texture, FlatMaterial>();
  const faceUp = (card: Card): Mesh3D => {
    const tex = textures.face(card, 'artbox');
    let material = materials.get(tex);
    if (material === undefined) {
      material = new FlatMaterial({ baseColorTexture: sharpen(tex), alphaMode: 'mask' });
      materials.set(tex, material);
    }
    return new Mesh3D({ geometry: cardGeometry, material });
  };

  // A hundred cards, 25 to a quadrant; the two far seats' cards face their seats.
  [[-1, 1], [1, 1], [1, -1], [-1, -1]].forEach(([sx, sz], seat) => {
    for (let i = 0; i < PER_SEAT; i++) {
      const x = sx! * 6 + (i % COLUMNS - (COLUMNS - 1) / 2) * 1.45;
      const z = sz! * (1.95 + Math.floor(i / COLUMNS) * 1.35);
      place(`seat${seat}-${i}`, faceUp(pool[(seat * PER_SEAT + i) % pool.length]!), 'card', x, LIFT, z, sz! < 0 ? Math.PI : 0);
    }
  });
  // Three cards overlapping in a fan, the last one on top.
  for (let i = 0; i < 3; i++) place(`fan-${i}`, faceUp(pool[i * 7]!), 'card', -4 + i * 0.4, LIFT * (i + 1), i * 0.15);
  // Thirty tokens in exactly one spot.
  for (let i = 0; i < TOKENS; i++) place(`token-${i}`, faceUp(token), 'card', 0, LIFT * (i + 1), 0);
  // A sixty-card deck of real boxes. A box's faces take an image upside down.
  const deckGeometry = new CubeGeometry({ width: BACK.w, height: BACK.h, depth: DECK_STEP });
  const deckMaterial = new FlatMaterial({
    baseColorTexture: sharpen(textures.faceDown()), alphaMode: 'mask', uvTransform: new Matrix(1, 0, 0, -1, 0, 1),
  });
  for (let i = 0; i < DECK; i++) {
    place(`deck-${i}`, new Mesh3D({ geometry: deckGeometry, material: deckMaterial }), 'back', 4, DECK_STEP * (i + 0.5), 0);
  }

  // ── readout ──────────────────────────────────────────────────────────────────
  const frames: number[] = [];
  let seen = 0;
  const frameTimes = (): { avg: number; worst: number; seen: number } => ({
    avg: frames.reduce((a, b) => a + b, 0) / Math.max(1, frames.length),
    worst: Math.max(0, ...frames),
    seen,
  });
  const write = (): void => {
    const { avg, worst } = frameTimes();
    label.textContent = `picked: ${picked ?? '(click a card)'}\n`
      + `frame: avg ${avg.toFixed(1)} ms, worst ${worst.toFixed(1)} ms (last ${frames.length} frames)`;
  };
  app.ticker.add(t => {
    frames.push(t.elapsedMS);   // unlike deltaMS, not clamped on a slow frame
    if (frames.length > FRAMES) frames.shift();
    if (seen++ % 15 === 0) write();
  });

  const handle: ProbeHandle = {
    get picked() { return picked; },
    screenOf(key, dx = 0, dz = 0) {
      const at = nodes.get(key)?.getGlobalPosition();
      return at === undefined ? null : view.worldToScreen({ x: at.x + dx, y: at.y, z: at.z + dz });
    },
    frameTimes,
    gpu() {
      const { gl } = app.renderer as unknown as { gl: WebGL2RenderingContext };
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      return String(gl.getParameter(info === null ? gl.RENDERER : info.UNMASKED_RENDERER_WEBGL));
    },
  };
  (globalThis as { __probe?: ProbeHandle }).__probe = handle;
  undo.push(() => { delete (globalThis as { __probe?: ProbeHandle }).__probe; });
}
