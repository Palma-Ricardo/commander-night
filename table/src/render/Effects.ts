// The effects on the table itself (design §9): everything there that is *not* a
// persistent card actor — dust rings, mana pips, damage numbers, impact flashes,
// combat arrows, trigger ribbons + ghosts. TableScene spawns them from the §7.1
// events through the world renderer, and each is torn down when its lifetime runs
// out. They sit above the cards and keystone with the felt: each effect re-projects
// its own anchor every frame. The ones that cover the screen are in ScreenEffects.
//
// Deterministic where it matters (no Math.random on anything that must be stable
// across frames); the small spawn jitter here is per-effect and one-shot, so a plain
// counter-seeded value is fine.

import {
  Container, Graphics, Rectangle, Sprite, Text, TextStyle, Texture, type TextureSource, PerspectiveMesh,
} from 'pixi.js';
import type { Point } from '../layout/types';
import type { Projector } from '../scene/interaction';
import { PING_MS, PING_RADIUS, PING_WIDTH } from '../tuning';
import { FREE_TREE } from './free';
import type { WorldEffects } from './world/WorldRenderer';

/** One live effect. `render` positions its node(s) for the current camera. */
interface Fx {
  readonly node: Container;
  /** The cached card texture this effect draws, borrowed: the cache must not evict it. */
  readonly source?: TextureSource;
  /** The node's textures are this effect's own cuts of `source`, freed along with it. */
  readonly ownsTextures?: boolean;
  update(dtMs: number): boolean;   // false ⇒ finished, node destroyed
  render(proj: Projector): void;
}

const DUST = 0xd8c9a0;      // warm felt dust
const CHALK = 0xf0ead6;     // combat arrow
const DMG = 0xff5a48;       // damage number

const ease = (t: number): number => 1 - (1 - t) ** 3;
const clamp01 = (t: number): number => (t < 0 ? 0 : t > 1 ? 1 : t);

/** Destroy an effect's node. A shard's `Texture` listens on the card's shared source,
 *  so it has to be destroyed too, but never the source itself: the card owns that. */
function freeFx(fx: Fx): void {
  fx.node.destroy(fx.ownsTextures === true ? { ...FREE_TREE, texture: true, textureSource: false } : FREE_TREE);
}

export class Effects implements WorldEffects {
  readonly worldFx = new Container();
  private readonly list: Fx[] = [];
  private seed = 0;   // one-shot jitter source (never used for frame-stable values)

  /** `faced`: a card's effects turn with it. The 2D table draws every card upright. */
  constructor(private readonly faced = false) {
    this.worldFx.eventMode = 'none';
  }

  private add(fx: Fx): void {
    this.worldFx.addChild(fx.node);
    this.list.push(fx);
  }

  /** Advance every effect; drop the finished ones. */
  update(dtMs: number): void {
    for (let i = this.list.length - 1; i >= 0; i--) {
      if (!this.list[i]!.update(dtMs)) {
        freeFx(this.list[i]!);
        this.list.splice(i, 1);
      }
    }
  }

  /** The card textures live effects are drawing, for the cache's eviction check. */
  *sources(): Iterable<TextureSource> {
    for (const fx of this.list) if (fx.source !== undefined) yield fx.source;
  }

  /** Project every effect for this frame's camera. One with any point behind the eye is
   *  not drawn: it has no shape there. */
  render(proj: Projector): void {
    for (const fx of this.list) {
      let seen = true;
      fx.render({
        scaleAt: p => proj.scaleAt(p),
        toScreen: p => {
          if (proj.scaleAt(p) > 0) return proj.toScreen(p);
          seen = false;
          return { x: 0, y: 0 };
        },
      });
      fx.node.visible = seen;
    }
  }

  /** The corners of a card lying at `at` with its half extents, as a mesh takes them. */
  private lay(mesh: PerspectiveMesh, proj: Projector, at: Point, hw: number, hh: number, facing: number): void {
    const cos = this.faced ? Math.cos(facing) : 1;
    const sin = this.faced ? Math.sin(facing) : 0;
    const c = (dx: number, dy: number): Point =>
      proj.toScreen({ x: at.x + dx * hw * cos - dy * hh * sin, y: at.y + dx * hw * sin + dy * hh * cos });
    const tl = c(-1, -1); const tr = c(1, -1); const br = c(1, 1); const bl = c(-1, 1);
    mesh.setCorners(tl.x, tl.y, tr.x, tr.y, br.x, br.y, bl.x, bl.y);
  }

  /** Whether any effect is on screen, and so needs re-rendering every frame. */
  get active(): boolean { return this.list.length > 0; }

  // ── spawns (design §9) ───────────────────────────────────────────────────────

  /** Landing dust (resolve / play): an expanding, fading ring on the felt. */
  dustRing(world: Point, scale = 1): void {
    const g = new Graphics();
    let t = 0;
    const ttl = 380;
    this.add({
      node: g,
      update: dt => (t += dt) < ttl,
      render: proj => {
        const k = clamp01(t / ttl);
        const s = proj.scaleAt(world) * scale;
        const c = proj.toScreen(world);
        const r = (14 + 40 * ease(k)) * s;
        g.clear().position.set(c.x, c.y);
        g.circle(0, 0, r).stroke({ width: 3 * s, color: DUST, alpha: 0.5 * (1 - k) });
      },
    });
  }

  /** A player's ping (protocol §10.1): one expanding ring in their seat color. */
  pingRipple(world: Point, color: string): void {
    const g = new Graphics();
    let t = 0;
    this.add({
      node: g,
      update: dt => (t += dt) < PING_MS,
      render: proj => {
        const k = clamp01(t / PING_MS);
        const s = proj.scaleAt(world);
        const c = proj.toScreen(world);
        const r = (PING_RADIUS.from + (PING_RADIUS.to - PING_RADIUS.from) * ease(k)) * s;
        g.clear().position.set(c.x, c.y);
        g.circle(0, 0, r).stroke({ width: PING_WIDTH * s, color, alpha: 1 - k });
      },
    });
  }

  /** A mana-coloured pip that darts from a tapped source toward the seat's pool. */
  manaPip(from: Point, to: Point, color: number): void {
    const g = new Graphics();
    let t = 0;
    const ttl = 520;
    this.add({
      node: g,
      update: dt => (t += dt) < ttl,
      render: proj => {
        const k = ease(clamp01(t / ttl));
        const w = { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k - 30 * Math.sin(Math.PI * k) };
        const s = proj.scaleAt(w);
        const c = proj.toScreen(w);
        g.clear().position.set(c.x, c.y);
        g.circle(0, 0, 6 * s).fill({ color, alpha: 1 - clamp01((t - ttl * 0.6) / (ttl * 0.4)) });
      },
    });
  }

  /** A damage number that arcs up off the target and fades (design §9). */
  damageNumber(world: Point, amount: number, combat: boolean): void {
    const label = new Text({
      text: `-${amount}`,
      style: new TextStyle({
        fontFamily: 'Georgia, serif', fontSize: 34, fontWeight: '800',
        fill: combat ? DMG : 0xf0c04a, stroke: { color: 0x1a0a08, width: 4 },
      }),
    });
    label.anchor.set(0.5, 0.5);
    let t = 0;
    const ttl = 900;
    this.add({
      node: label,
      update: dt => (t += dt) < ttl,
      render: proj => {
        const k = clamp01(t / ttl);
        const w = { x: world.x, y: world.y - 90 * ease(k) };
        const c = proj.toScreen(w);
        label.position.set(c.x, c.y);
        label.scale.set(proj.scaleAt(w) * (1 + 0.3 * (1 - k)));
        label.alpha = 1 - clamp01((k - 0.5) / 0.5);
      },
    });
  }

  /** A small floating label that rises and fades — life swings, counter pops
   *  (design §9). Lighter than a damage number: no stroke slab, gentler rise. */
  pip(world: Point, text: string, color: number): void {
    const label = new Text({
      text,
      style: new TextStyle({
        fontFamily: 'ui-monospace, monospace', fontSize: 22, fontWeight: '700',
        fill: color, stroke: { color: 0x120a06, width: 3 },
      }),
    });
    label.anchor.set(0.5, 0.5);
    let t = 0;
    const ttl = 720;
    this.add({
      node: label,
      update: dt => (t += dt) < ttl,
      render: proj => {
        const k = clamp01(t / ttl);
        const w = { x: world.x, y: world.y - 46 * ease(k) };
        const c = proj.toScreen(w);
        label.position.set(c.x, c.y);
        const bounce = k < 0.25 ? 1 + 0.5 * (1 - k / 0.25) : 1;
        label.scale.set(proj.scaleAt(w) * bounce);
        label.alpha = 1 - clamp01((k - 0.55) / 0.45);
      },
    });
  }

  /** A white impact flash on a target permanent (design §9). */
  impactFlash(world: Point, scale = 1): void {
    const g = new Graphics();
    let t = 0;
    const ttl = 200;
    this.add({
      node: g,
      update: dt => (t += dt) < ttl,
      render: proj => {
        const k = clamp01(t / ttl);
        const s = proj.scaleAt(world) * scale;
        const c = proj.toScreen(world);
        g.clear().position.set(c.x, c.y);
        g.circle(0, 0, (30 + 30 * k) * s).fill({ color: 0xffffff, alpha: 0.7 * (1 - k) });
      },
    });
  }

  /** A chalk combat arrow on the felt from attacker to defender (design §9). Lives
   *  long enough to read the swing, then fades — the state itself keeps combat. */
  attackArrow(from: Point, to: Point, color = CHALK): void {
    const g = new Graphics();
    let t = 0;
    const grow = 220;
    const ttl = 1500;
    this.add({
      node: g,
      update: dt => (t += dt) < ttl,
      render: proj => {
        const draw = ease(clamp01(t / grow));
        const fade = 1 - clamp01((t - (ttl - 400)) / 400);
        const a = proj.toScreen(from);
        const bWorld = { x: from.x + (to.x - from.x) * draw, y: from.y + (to.y - from.y) * draw };
        const b = proj.toScreen(bWorld);
        const s = proj.scaleAt(to);
        g.clear().position.set(0, 0);
        g.moveTo(a.x, a.y).lineTo(b.x, b.y).stroke({ width: 4 * s, color, alpha: 0.8 * fade });
        // arrowhead once the shaft has drawn
        if (draw > 0.98) {
          const ang = Math.atan2(b.y - a.y, b.x - a.x);
          const h = 16 * s;
          for (const d of [2.6, -2.6]) {
            g.moveTo(b.x, b.y).lineTo(b.x + Math.cos(ang + d) * h, b.y + Math.sin(ang + d) * h)
              .stroke({ width: 4 * s, color, alpha: 0.8 * fade });
          }
        }
      },
    });
  }

  /** A ribbon streak from a trigger source toward the stack (design §9). */
  triggerRibbon(from: Point, to: Point, color: number): void {
    const g = new Graphics();
    let t = 0;
    const ttl = 620;
    this.add({
      node: g,
      update: dt => (t += dt) < ttl,
      render: proj => {
        const k = clamp01(t / ttl);
        const head = ease(k);
        const tail = ease(clamp01((t - 160) / ttl));
        const at = (u: number): Point => proj.toScreen({
          x: from.x + (to.x - from.x) * u,
          y: from.y + (to.y - from.y) * u - 60 * Math.sin(Math.PI * u),
        });
        const s = proj.scaleAt(to);
        const a = at(tail); const b = at(head);
        g.clear().moveTo(a.x, a.y).lineTo(b.x, b.y)
          .stroke({ width: 5 * s, color, alpha: 0.85 * (1 - k) });
      },
    });
  }

  /** An ephemeral ghost of a permanent that flies to the stack and fades — a
   *  triggered/activated ability, so the real card never moves (design §9).
   *  `facing` is the permanent's. */
  ghost(texture: Texture, from: Point, to: Point, scale: number, facing = 0): void {
    const mesh = new PerspectiveMesh({ texture, verticesX: 4, verticesY: 4 });
    let t = 0;
    const ttl = 640;
    const hw = texture.width * scale / 2;
    const hh = texture.height * scale / 2;
    this.add({
      node: mesh, source: texture.source,
      update: dt => (t += dt) < ttl,
      render: proj => {
        const k = ease(clamp01(t / ttl));
        const w = { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k - 50 * Math.sin(Math.PI * k) };
        const sc = 1 - 0.35 * k;
        this.lay(mesh, proj, w, hw * sc, hh * sc, facing);
        mesh.alpha = 0.7 * (1 - clamp01((k - 0.4) / 0.6));
        mesh.tint = 0xbfd0ff;   // faint cold ghost tint
      },
    });
  }

  /** A face-down card flying into a hand (design §9 draw, Issues.txt #16). Unlike
   *  `ghost` this one *arrives*: it holds full opacity for the flight and dissolves
   *  only in the last fifth, where the fan it joins is already drawn — so it reads
   *  as a card being taken, not as a spirit passing through. Used for an opponent's
   *  draw when their fan is at the #11 cap and gains no back of its own. `facing` is
   *  that of the fan. */
  flyIn(texture: Texture, from: Point, to: Point, scale: number, ttl = 420, facing = 0): void {
    const mesh = new PerspectiveMesh({ texture, verticesX: 4, verticesY: 4 });
    let t = 0;
    const hw = texture.width * scale / 2;
    const hh = texture.height * scale / 2;
    this.add({
      node: mesh, source: texture.source,
      update: dt => (t += dt) < ttl,
      render: proj => {
        const k = ease(clamp01(t / ttl));
        const w = {
          x: from.x + (to.x - from.x) * k,
          y: from.y + (to.y - from.y) * k - 44 * Math.sin(Math.PI * k),
        };
        this.lay(mesh, proj, w, hw, hh, facing);
        mesh.alpha = 1 - clamp01((k - 0.8) / 0.2);
      },
    });
  }

  /** A countered spell shatters instead of resolving (design §9): the card face
   *  splits into a grid of shards that burst outward, tumble under gravity, and
   *  fade — spawned where the stack card was. `scale` is the card's world scale
   *  (world units per texture px), so the assembled shards start card-sized. */
  shatter(texture: Texture, world: Point, scale: number): void {
    const cols = 4;
    const rows = 5;
    const node = new Container();
    const fw = texture.width / cols;
    const fh = texture.height / rows;
    interface Shard { sp: Sprite; wx: number; wy: number; vx: number; vy: number; rot: number; vr: number }
    const shards: Shard[] = [];
    for (let cx = 0; cx < cols; cx++) {
      for (let cy = 0; cy < rows; cy++) {
        const frame = new Rectangle(texture.frame.x + cx * fw, texture.frame.y + cy * fh, fw, fh);
        const sp = new Sprite(new Texture({ source: texture.source, frame }));
        sp.anchor.set(0.5, 0.5);
        node.addChild(sp);
        // burst radially: out through the shard's own offset from the card centre,
        // with an upward kick; per-shard one-shot jitter off the counter seed.
        this.seed += 1;
        const jitter = ((this.seed * 7919) % 97) / 97;
        const ox = (cx + 0.5 - cols / 2) * fw * scale;
        const oy = (cy + 0.5 - rows / 2) * fh * scale;
        shards.push({
          sp, wx: world.x + ox, wy: world.y + oy,
          vx: ox * (3 + 2 * jitter), vy: oy * 3 - (140 + 160 * jitter),
          rot: 0, vr: (jitter - 0.5) * 11,
        });
      }
    }
    let t = 0;
    const ttl = 780;
    this.add({
      node, source: texture.source, ownsTextures: true,
      update: dt => {
        const d = dt / 1000;
        for (const s of shards) {
          s.vy += 1000 * d;   // gravity, world units/s²
          s.wx += s.vx * d;
          s.wy += s.vy * d;
          s.rot += s.vr * d;
        }
        return (t += dt) < ttl;
      },
      render: proj => {
        const k = clamp01(t / ttl);
        const alpha = 1 - clamp01((k - 0.35) / 0.65);
        for (const s of shards) {
          const w = { x: s.wx, y: s.wy };
          const c = proj.toScreen(w);
          s.sp.position.set(c.x, c.y);
          s.sp.rotation = s.rot;
          s.sp.scale.set(scale * proj.scaleAt(w));
          s.sp.alpha = alpha;
        }
      },
    });
  }

  /** A sacrifice's self-consuming implosion (design §9): a ring collapses *into*
   *  the card and a bright core swallows it — no attacker, no outward impact; the
   *  card did this to itself. Distinct from both the dust ring and the flash. */
  implosion(world: Point, color = 0xffb45e): void {
    const g = new Graphics();
    let t = 0;
    const ttl = 420;
    this.add({
      node: g,
      update: dt => (t += dt) < ttl,
      render: proj => {
        const k = clamp01(t / ttl);
        const s = proj.scaleAt(world);
        const c = proj.toScreen(world);
        g.clear().position.set(c.x, c.y);
        const r = (58 * (1 - ease(k)) + 6) * s;
        g.circle(0, 0, r).stroke({ width: 3.5 * s, color, alpha: 0.85 * (1 - 0.4 * k) });
        if (k > 0.45) {
          const kk = (k - 0.45) / 0.55;
          g.circle(0, 0, 26 * s * (1 - kk)).fill({ color: 0xfff3d6, alpha: 0.8 * (1 - kk) });
        }
      },
    });
  }

  clear(): void {
    for (const fx of this.list) freeFx(fx);
    this.list.length = 0;
  }
}
