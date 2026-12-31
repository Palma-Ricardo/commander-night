// Keyboard wiring (design §7, §7.3). Three layers on the document key listeners,
// suspended while a text input (chat, the carousel filter, concede) has focus
// — since T9 deleted the modals, focus is the *only* suspension (§8).
//
//  • Carousel / hand seek — ArrowLeft/Right push the open carousel strip by one
//    card, else the hand fan (#8: both scroll continuously, neither pages); Esc
//    closes an open *browse* fan (a prompt-mode fan is the prompt UI and lives
//    exactly as long as its ask).
//  • Game shortcuts — the shared pure resolver (state/shortcuts.ts): Space pass,
//    Enter primary or Pass Until Response, Shift+Enter/F4/F6 skips, Z takes a cast back,
//    L phase strip, Esc decline a declinable prompt.
//  • Tab — ping the card or table point under the pointer (protocol §10.1), also
//    after the game is over, when the resolver above answers nothing.
//  • T — show or hide the chat panel, likewise still live after the game.
//  • Look — W A S D by position fly the 3D table's camera, ahead of anything below or
//    above, also after the game. Nothing else is bound to them.
//  • Camera — table-client-only: 1–4 pin a seat, ` (or 0) frames the whole table,
//    Esc releases the free camera or the manual pin back to following the active player.
//
// Ctrl and Q (double tap: Float All Mana; hold: Quick Tap) are read over whole
// press sequences (chrome/modifier-keys.ts). While Full Control is held (Shift+Ctrl
// down) all the keys above still work, unshifted.
//
// Esc precedence: the free camera (leaving it must not cost a cast) → a card
// being moved → an open browse fan (the thing visually on top) → an armed Pass Until
// Response → a declinable pending prompt (declining is the more consequential intent,
// and the game shortcut already fences it on promptId) → the camera pin. Digits,
// backtick and arrows are never game shortcuts, so they can't steal a prompt.

import { useEffect } from 'react';
import { appActions, appStores } from '../app';
import { resolveShortcut } from '@night/core/state/shortcuts';
import { getActiveScene } from '../scene/TableScene';
import { carouselContent } from '../layout/carousel';
import { carouselStore, closeBrowse } from '../scene/carousel-store';
import {
  createCtrlTracker, createQTracker, shortcutMods, Q_HOLD_MS, type CtrlOutput, type QOutput,
} from './modifier-keys';
import { closeChat, toggleChat } from './chat-store';

export function isTextInput(target: EventTarget | null): boolean {
  // By shape, not `instanceof`: the unit tier has no DOM.
  const el = target as Partial<HTMLElement> | null;
  return el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA'
    || el?.tagName === 'SELECT' || el?.isContentEditable === true;
}

/** The listeners behind useShortcuts, apart from React and the document. */
export function createKeyHandlers() {
  let ctrl = createCtrlTracker();
  let q = createQTracker(() => performance.now());
  let qTimer: ReturnType<typeof setTimeout> | undefined;

  const onCtrl = (out: CtrlOutput): void => {
    if (out === 'toggleLatch') {
      appActions.setFullControl({ fullControlLatched: !appStores.controls.getState().fullControlLatched });
    } else if (out !== undefined) {
      appActions.setFullControl({ fullControlHeld: out === 'holdStart' });
    }
  };

  const onQ = (out: QOutput): void => {
    if (out === 'floatAll') appActions.floatAllMana();
    else if (out === 'quickTapStart') getActiveScene()?.beginQuickTapSelect();
    else if (out === 'quickTapEnd') appActions.quickTap(getActiveScene()?.endQuickTapSelect() ?? []);
  };

  /** Let go of whatever is held and forget half-finished sequences: the
   *  releases are going somewhere we will not hear them. */
  const release = (): void => {
    clearTimeout(qTimer);
    ctrl({ type: 'pointer', ctrl: true });   // or the release below would read as a tap
    onCtrl(ctrl({ type: 'up', key: 'Control', shift: false, ctrl: false }));
    // Not a release over the table, so drop the Quick Tap selection untapped.
    if (q({ type: 'up', repeat: false }) === 'quickTapEnd') getActiveScene()?.endQuickTapSelect();
    ctrl = createCtrlTracker();
    q = createQTracker(() => performance.now());
    getActiveScene()?.releaseLookKeys();
  };

  /** Tab, T and the camera's keys are live wherever a game is, over or not. A browser shortcut is
   *  not ours: Ctrl counts only as part of a held Full Control. */
  const isTableKey = (e: KeyboardEvent): boolean =>
    !e.altKey && !e.metaKey && (!e.ctrlKey || appStores.controls.getState().fullControlHeld)
    && appStores.game.getState().state !== undefined;

  /** Kept from the browser on every press, or it would move the focus off the
   *  table. A held Tab is one ping. */
  const onTab = (e: KeyboardEvent): void => {
    if (!isTableKey(e)) return;
    e.preventDefault();
    const target = e.repeat ? undefined : getActiveScene()?.pingTargetAtPointer();
    if (target !== undefined) void appActions.ping(target).catch(err => console.warn('[ping]', err));
  };

  /** Kept from the browser, or the letter would land in the chat input that
   *  opening focuses. A held T toggles once. Plain T only: Shift counts, like
   *  Ctrl, only as part of a held Full Control. */
  const onChatKey = (e: KeyboardEvent): void => {
    if (!isTableKey(e) || (e.shiftKey && !appStores.controls.getState().fullControlHeld)) return;
    e.preventDefault();
    if (!e.repeat) toggleChat();
  };

  const onShortcut = (e: KeyboardEvent) => {
    const mods = shortcutMods(e, isTextInput(e.target), appStores.controls.getState().fullControlHeld);
    if (mods === undefined) return;

    const game = appStores.game.getState();
    if (game.state === undefined) return;
    const scene = getActiveScene();

    // Camera keys first — never game shortcuts, so they cannot steal a prompt.
    // By physical key: Shift, down while Full Control is held, changes `e.key`.
    // With NumLock off, numpad 4 is an arrow and falls through to seeking.
    const digit = e.key.startsWith('Arrow') ? undefined : /^(?:Digit|Numpad)([0-4])$/.exec(e.code)?.[1];
    if (digit !== undefined && digit !== '0') { e.preventDefault(); scene?.focusSeat(Number(digit) - 1); return; }
    if (e.code === 'Backquote' || digit === '0') { e.preventDefault(); scene?.showTable(); return; }
    if (e.key === 'Escape' && scene?.leaveFreeCamera() === true) { e.preventDefault(); return; }

    // Seeking (§4.4): arrows push the open carousel's strip by one card, else the
    // hand fan (#8 — both scroll now; the scene owns the clamp, since only it
    // knows the viewport). A hand that fits swallows nothing.
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const delta = e.key === 'ArrowRight' ? 1 : -1;
      const ui = carouselStore.getState();
      const content = carouselContent(
        appStores.prompt.getState(), game.state, ui.browse, ui.filter, ui.viewKey);
      if (content !== undefined) {
        e.preventDefault();
        scene?.scrollCarouselBy(delta);
        return;
      }
      if (scene?.scrollHandBy(delta) === true) e.preventDefault();
      return;
    }

    // Esc drops a card being moved back where it was, else closes an open browse
    // fan — the surface visually on top. (Prompt mode has no close; the ask owns it.)
    if (e.key === 'Escape') {
      if (scene?.cancelCardMove() === true) { e.preventDefault(); return; }
      const ui = carouselStore.getState();
      const content = carouselContent(appStores.prompt.getState(), game.state, ui.browse, ui.filter);
      if (content?.mode === 'browse') { e.preventDefault(); closeBrowse(); return; }
    }

    const passUntilArmed = appStores.controls.getState().passUntil !== undefined;
    const eff = resolveShortcut(
      e.key, appStores.prompt.getState(), game.over !== undefined, { ...mods, passUntilArmed });
    if (eff !== undefined) {
      e.preventDefault();
      switch (eff.do) {
        case 'answer':
          void appActions.answerPrompt(eff.promptId, eff.answer);
          return;
        case 'action':
          void appActions.sendGameAction(eff.action).catch(err => console.warn('[action]', err));
          return;
        case 'control':
          if (eff.control === 'passUntilResponse') appActions.passUntilResponse();
          else appActions.setSetting('phaseStrip', !appStores.settings.getState().phaseStrip);
          return;
      }
    }

    // Esc with nothing to decline releases the manual camera pin.
    if (e.key === 'Escape') { e.preventDefault(); scene?.releaseCamera(); }
  };

  return {
    keydown(e: KeyboardEvent): void {
      if (isTextInput(e.target)) { release(); return; }
      onCtrl(ctrl({ type: 'down', key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey }));
      if (!isTableKey(e)) getActiveScene()?.releaseLookKeys();   // Ctrl, Alt or Meta is down
      else if (getActiveScene()?.lookKey(e.code, true) === true) { e.preventDefault(); return; }
      const { fullControlHeld } = appStores.controls.getState();
      if (e.key.toLowerCase() === 'q' && (!e.ctrlKey || fullControlHeld) && !e.metaKey && !e.altKey) {
        if (e.ctrlKey) e.preventDefault();   // a browser shortcut with Ctrl down
        onQ(q({ type: 'down', repeat: e.repeat }));
        if (!e.repeat) {
          clearTimeout(qTimer);
          // Key repeat starts late and can be off, so end the hold window ourselves
          // (a little after it, as browser timers may fire a shade early).
          qTimer = setTimeout(() => onQ(q({ type: 'down', repeat: true })), Q_HOLD_MS + 10);
        }
      }
      if (e.key === 'Tab') onTab(e);
      else if (e.key.toLowerCase() === 't') onChatKey(e);
      else onShortcut(e);
    },
    keyup(e: KeyboardEvent): void {
      getActiveScene()?.lookKey(e.code, false);   // wherever it lands, or the key would stay down
      if (isTextInput(e.target)) { release(); return; }
      onCtrl(ctrl({ type: 'up', key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey }));
      if (e.key.toLowerCase() === 'q') {
        clearTimeout(qTimer);
        onQ(q({ type: 'up', repeat: false }));
      }
    },
    /** The camera does not fly on while one types, with a key down since before. */
    focusin(e: { target: EventTarget | null }): void {
      if (isTextInput(e.target)) getActiveScene()?.releaseLookKeys();
    },
    /** A click or wheel: Ctrl+click and Ctrl+wheel zoom are not Ctrl taps. */
    pointer(e: { ctrlKey: boolean }): void {
      onCtrl(ctrl({ type: 'pointer', ctrl: e.ctrlKey }));
    },
    blur: release,
  };
}

/** Listen on the document. Returns the undo, for when the game overlay goes. */
export function attachShortcuts(): () => void {
  const keys = createKeyHandlers();
  document.addEventListener('keydown', keys.keydown);
  document.addEventListener('keyup', keys.keyup);
  document.addEventListener('focusin', keys.focusin);
  window.addEventListener('blur', keys.blur);
  // Capture, so nothing on the table can swallow these first.
  const pointerOpts = { capture: true, passive: true };
  document.addEventListener('pointerdown', keys.pointer, pointerOpts);
  document.addEventListener('wheel', keys.pointer, pointerOpts);
  return () => {
    document.removeEventListener('keydown', keys.keydown);
    document.removeEventListener('keyup', keys.keyup);
    document.removeEventListener('focusin', keys.focusin);
    window.removeEventListener('blur', keys.blur);
    document.removeEventListener('pointerdown', keys.pointer, pointerOpts);
    document.removeEventListener('wheel', keys.pointer, pointerOpts);
    keys.blur();
    closeChat();   // or its input would take the next game's keys
  };
}

/** Mounted by the game overlay — shortcuts exist only where a game does. */
export function useShortcuts(): void {
  useEffect(attachShortcuts, []);
}
