// The Pixi host: a React component that owns one <canvas> filling the viewport
// (design §10 — Pixi owns the world, React the chrome above it). It creates the
// TableScene, drives it from the stores, and wires the scene's semantic
// interaction callbacks into the shared @night/core logic:
//
//  • game store  → director.present(state, events)   (T2, gated on applied seq)
//  • sound board ← patch events and pings (audio/)
//  • prompt store → scene.setPrompt(...)             (T3 board affordances + §6.4/§14)
//  • scene click  → interact.objectClick(prompt, id) (the same router the DOM uses)
//  • scene hover  → the hover store, anchored to the live actor (§9/§10)
//
// The scene is imperative Pixi; React only mounts and tears it down. Keyboard
// (camera + game shortcuts) is owned by chrome/shortcuts.ts, mounted by the game
// overlay — not here — so it exists only where a game does.

import { useEffect, useRef } from 'react';
import { appActions, appScryfall, appStores } from '../app';
import { pendingTaps } from '@night/core/state/quicktap';
import { findObject } from '@night/core/state/selectors';
import { TableScene } from '../scene/TableScene';
import { toggleBrowse } from '../scene/carousel-store';
import { objectClick } from './interact';
import { hoverCard, hideHover, hoverStore, zoomPreview } from './hover';
import { setCameraHud } from './camera-store';
import { closeInspect, inspectCard } from './inspect-store';
import { followPings } from './pings';
import { pixiPlayer } from '../audio/pixi-player';
import { createSoundBoard, paintCues } from '../audio/sound-board';

export function TableCanvas(): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return;

    const scene = new TableScene();
    let disposed = false;
    const unsubs: (() => void)[] = [];
    let observer: ResizeObserver | undefined;

    void scene.mount(host, appScryfall).then(() => {
      if (disposed) return;   // the cleanup below already destroyed the scene

      // Clicks route through the pending prompt's affordance, exactly as a DOM
      // card click does — the felt and a modal grid mean the same thing (§7).
      scene.onObjectClick = (id) => { objectClick(appStores.prompt.getState(), id); };

      // A pointer-to-target release (§4.2/§4.3): an immediate target click when
      // the matching chooseTargets is already pending, else the buffered intent
      // the next prompt consumes or drops (core state/intent.ts).
      scene.onPointTarget = (id) => appActions.pointTarget(id);

      // A graveyard/exile pile click (top card or bare footprint) toggles the
      // §4.4 browse fan on that pile.
      scene.onPileOpen = (playerId, zone) => toggleBrowse({ playerId, zone });

      // Touch tap / long-press / right-click opens the inspect sheet (mobile plan
      // §3) — the phone's way to read a card and its deliberate Cast step.
      scene.onInspect = (id, card) => inspectCard(id, card);

      // Hover previews any face-up card, anchored beside the live actor (§9/§10).
      // The scene decides *when* to dismiss (it tracks the pointer against the card
      // and the preview rect), so undefined here is an immediate hide, not a timer.
      scene.onObjectHover = (id, anchor) => {
        if (id === undefined) { hideHover('scene'); return; }
        const card = findObject(appStores.game.getState().state!, id);
        if (card !== undefined) hoverCard(card, anchor, 'scene');
      };
      // The scene reads the preview's laid-out rect to hold it open while the
      // pointer is over the panel itself (published by HoverPreview).
      scene.getPreviewRect = () => hoverStore.getState().previewRect;
      scene.onZoomPreview = delta => zoomPreview(delta);   // wheel zooms the preview (#13)

      // The camera lives in the scene/director; mirror its view + follow-state
      // into a store so the compass minimap + override badge track it (§7.3).
      scene.onCameraView = (view, following) => setCameraHud(view, following);

      const sounds = createSoundBoard(pixiPlayer, () => performance.now());
      const syncSounds = (): void => {
        const { volume, muted } = appStores.settings.getState();
        sounds.setVolume(volume);
        sounds.setMuted(muted);
      };
      syncSounds();
      unsubs.push(appStores.settings.subscribe(syncSounds));

      // The director (§6.3) diffs consecutive states itself, so hand it the
      // authoritative state + the advisory events that rode on the transition
      // into it (game store `lastEvents`); it decides animate-vs-snap. Gate on
      // the applied seq: the game store also fires on non-transition updates
      // (game.over, the upstream-notice banner) that carry the same state and
      // now-stale events — presenting those would replay the last animation.
      let lastSeq = Number.NEGATIVE_INFINITY;
      let firstPaint = true;
      const paint = (): void => {
        const g = appStores.game.getState();
        if (g.state === undefined || g.lastAppliedSeq === lastSeq) return;
        lastSeq = g.lastAppliedSeq;
        scene.present(g.state, g.lastEvents);
        // Not the director's juice: reduced motion skips that, not sound.
        paintCues(g, firstPaint).forEach(sounds.play);
        firstPaint = false;
      };
      paint();
      unsubs.push(appStores.game.subscribe(paint));

      // Board affordances + the §6.4 flush / §14 pull-back key off the prompt.
      // Selection scratch (chooseTargets) also lives in this store, so a toggle
      // re-renders the highlight without a new promptId.
      const syncPrompt = (): void => scene.setPrompt(appStores.prompt.getState());
      syncPrompt();
      unsubs.push(appStores.prompt.subscribe(syncPrompt));

      // Queued mana taps look tapped at once, ahead of the asks that send them.
      const syncTaps = (): void => scene.setPendingTaps(pendingTaps(appStores.controls.getState()));
      syncTaps();
      unsubs.push(appStores.controls.subscribe(syncTaps));

      // Every seat's pings, our own echo included (protocol §10.1).
      unsubs.push(followPings(appStores.pings, ping => {
        const { state } = appStores.game.getState();
        if (state === undefined) return;
        scene.showPing(ping, state);
        sounds.play('ping');
      }));

      observer = new ResizeObserver(() => scene.resize());
      observer.observe(host);
    });

    return () => {
      disposed = true;
      closeInspect();
      for (const u of unsubs) u();
      observer?.disconnect();
      scene.destroy();
    };
  }, []);

  return <div className="table-canvas" ref={hostRef} />;
}
