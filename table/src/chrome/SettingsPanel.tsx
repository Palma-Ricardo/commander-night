// The settings pop-panel behind the turn controls' gear: the toggles, the
// sound controls and the fixed keybinds. Not a modal — Esc or an outside click closes it.

import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { appActions, appStores } from '../app';

const TOGGLES = [
  { key: 'autoTap', label: 'Auto Tap (for Mana)' },
  { key: 'autoOrderTriggers', label: 'Auto Order Triggered Abilities' },
  { key: 'autoReplacement', label: 'Auto Choose Replacement Effects' },
  { key: 'autoPass', label: 'Auto Pass (Priority)' },
  { key: 'stackHidden', label: 'Hide the Stack' },
] as const;

const KEYBINDS: readonly (readonly [key: string, action: string])[] = [
  ['W A S D', 'Move the camera (Esc returns)'],
  ['Wheel', 'Move the camera closer or away'],
  ['L', 'Show/hide the phase strip'],
  ['T', 'Show/hide chat'],
  ['Tab', 'Ping what is under the cursor'],
  ['Ctrl (tap)', 'Toggle Full Control'],
  ['Shift+Ctrl (hold)', 'Full Control while held'],
  ['Space', 'Pass priority once'],
  ['Enter', 'Pass Until Response'],
  ['Shift+Enter', 'Pass Turn'],
  ['Z', 'Take back a cast in progress'],
  ['Q, Q', 'Float All Mana'],
  ['Q (hold)', 'Quick Tap'],
];

export function SettingsControl() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const settings = useStore(appStores.settings);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent): void => {
      if (rootRef.current !== null && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    // Capture on window, so this Esc never reaches the game's shortcuts.
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); }
    };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <span className="menu-root" ref={rootRef}>
      <button data-table="settings" aria-label="Settings" title="Settings" aria-expanded={open}
        onMouseDown={e => e.preventDefault() /* keep focus, or Space would press it again */}
        onClick={() => setOpen(o => !o)}>
        ⚙
      </button>
      {open && (
        <div className="menu-pop settings-pop" role="dialog" aria-label="Settings">
          {TOGGLES.map(t => (
            <label key={t.key}>
              <input type="checkbox" checked={settings[t.key]}
                onChange={e => {
                  // A focused input suspends the game's shortcuts.
                  e.target.blur();
                  appActions.setSetting(t.key, e.target.checked);
                }} />
              {t.label}
            </label>
          ))}
          <h4>Sound</h4>
          <label>
            Volume
            <input type="range" min={0} max={100} data-table="volume"
              value={Math.round(settings.volume * 100)}
              onChange={e => appActions.setSetting('volume', Number(e.target.value) / 100)}
              // A focused input suspends the game's shortcuts.
              onPointerUp={e => e.currentTarget.blur()} />
          </label>
          <label>
            <input type="checkbox" data-table="mute" checked={settings.muted}
              onChange={e => {
                e.target.blur();
                appActions.setSetting('muted', e.target.checked);
              }} />
            Mute
          </label>
          <h4>Keys</h4>
          <dl>
            {KEYBINDS.map(([key, action]) => (
              <div key={key}><dt><kbd>{key}</kbd></dt><dd>{action}</dd></div>
            ))}
          </dl>
        </div>
      )}
    </span>
  );
}
