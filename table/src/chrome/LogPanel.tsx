// Log panel (§8): seq-ordered game lines with kind styling; `refs` become hover
// links to card previews (when the object is still in visible state). Chat
// lines live in their own panel (ChatPanel).

import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { appStores } from '../app';
import type { GameState, LogEntry } from '@night/core/protocol/protocol';
import { findObject, rematchCode } from '@night/core/state/selectors';
import { getActiveScene } from '../scene/TableScene';
import { hoverCard, hideHover } from './hover';
import { inspectCard } from './inspect-store';
import { isCompact, useCompact } from './compact';
import { ManaText } from './ManaSymbols';
import { startStore } from './start-store';

const COLLAPSE_KEY = 'night.table.logCollapsed';
const readCollapsed = (): boolean => {
  try { return localStorage.getItem(COLLAPSE_KEY) === '1'; } catch { return false; }
};

/** Calls `apply` now, and again each frame until there is a table for it to tell, or it is known
 *  that there will be none. Returns what stops it. */
export function untilTableStarts(apply: () => void): () => void {
  let raf = 0;
  const tick = (): void => {
    apply();
    if (getActiveScene() === null && startStore.getState().failed === undefined) raf = requestAnimationFrame(tick);
  };
  tick();
  return () => cancelAnimationFrame(raf);
}

export function LogPanel({ state }: { state: GameState }) {
  const entries = useStore(appStores.log, s => s.entries);
  const compact = useCompact();
  // A small window always opens the game with the log folded — it would cover a third
  // of the felt — whatever the saved preference says.
  const [collapsed, setCollapsed] = useState(() => isCompact() || readCollapsed());
  const listRef = useRef<HTMLOListElement>(null);
  const asideRef = useRef<HTMLElement>(null);
  const stickBottom = useRef(true);

  const setCollapsedPersist = (v: boolean): void => {
    setCollapsed(v);
    if (isCompact()) return;   // in a small window open/close is momentary, not a preference
    try { localStorage.setItem(COLLAPSE_KEY, v ? '1' : '0'); } catch { /* private mode */ }
  };

  // The right-edge reservations, kept in step with the sidebar's open/collapsed
  // state (§8). --rail-w is a *screen-space* gutter: the compass and prompt dock
  // read it so they sit left of the sidebar (open → its width; collapsed → the
  // slim reopen tab). setLogInset is the *camera* gutter, framing the felt clear
  // of the open panel — 0 when collapsed, so the felt spreads back under the thin
  // tab; --log-inset is the same number for CSS. Re-measured on resize; retries for
  // the async scene mount.
  //
  // Compact: the open log is an *overlay drawer*, not a rail — it reserves
  // nothing, so the felt and the chrome stay where they are underneath it and
  // nothing re-frames when you peek at the log.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const root = document.documentElement;
    const apply = (): void => {
      const el = collapsed || compact ? null : asideRef.current;
      const width = el === null ? 0 : el.getBoundingClientRect().width;
      root.style.setProperty('--rail-w', collapsed || compact ? '2.1rem' : `${Math.round(width)}px`);
      const inset = el === null ? 0 : Math.max(0, window.innerWidth - el.getBoundingClientRect().left);
      root.style.setProperty('--log-inset', `${inset}px`);
      getActiveScene()?.setLogInset(inset);
    };
    let stop = (): void => {};
    if (collapsed || compact) apply(); else stop = untilTableStarts(apply);
    window.addEventListener('resize', apply);
    return () => {
      stop();
      window.removeEventListener('resize', apply);
      root.style.setProperty('--rail-w', '0px');
      root.style.setProperty('--log-inset', '0px');
      getActiveScene()?.setLogInset(0);
    };
  }, [collapsed, compact]);

  const shown = entries.filter(e => e.kind !== 'chat');

  useEffect(() => {
    const el = listRef.current;
    if (el !== null && stickBottom.current) el.scrollTop = el.scrollHeight;
  }, [shown.length]);

  const onScroll = () => {
    const el = listRef.current;
    if (el !== null) stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  // Collapsed: the panel covered the right of the board, so it folds to a small
  // handle.
  if (collapsed) {
    return (
      <button className="log-reopen" title="show log" onClick={() => setCollapsedPersist(false)}>
        Log
      </button>
    );
  }

  return (
    <aside className="log-panel" ref={asideRef}>
      <div className="log-head">
        <h3>Log</h3>
        <button className="log-collapse" title="hide (frees the board)" onClick={() => setCollapsedPersist(true)}>
          ›
        </button>
      </div>
      <ol ref={listRef} onScroll={onScroll} className="log-entries">
        {shown.map(e => (
          <li key={e.seq} className={`log-${e.kind}`}>
            {e.turn !== undefined && <span className="log-turn">{e.turn}</span>}
            {e.kind === 'personal' && <span title="only you see this">🕵 </span>}
            <LogText entry={e} state={state} />
          </li>
        ))}
      </ol>
    </aside>
  );
}

/** Over-banner affordance data (§10): the latest rematch invite in chat. */
export function useRematchCode(): string | undefined {
  return useStore(appStores.log, s => rematchCode(s.entries));
}

/** Wrap each ref's first occurrence in the line as a hover link (§8); mana tokens
 *  in the surrounding text render as pips (ManaText), not raw "{G}". */
export function LogText({ entry, state }: { entry: LogEntry; state: GameState }) {
  const refs = entry.refs ?? [];
  if (refs.length === 0) return <ManaText text={entry.text} />;

  const marks: { start: number; end: number; objectId: string; name: string }[] = [];
  for (const r of refs) {
    if (r.name === '') continue;
    const i = entry.text.indexOf(r.name);
    if (i >= 0) marks.push({ start: i, end: i + r.name.length, objectId: r.objectId, name: r.name });
  }
  marks.sort((a, b) => a.start - b.start);

  const nodes: ReactNode[] = [];
  let pos = 0;
  for (const m of marks) {
    if (m.start < pos) continue;   // overlapping/duplicate refs
    if (m.start > pos) nodes.push(<ManaText key={`t${pos}`} text={entry.text.slice(pos, m.start)} />);
    const card = findObject(state, m.objectId);
    nodes.push(
      <span
        key={`${m.objectId}-${m.start}`}
        className="log-ref"
        onMouseEnter={card !== undefined ? (e: ReactMouseEvent<HTMLSpanElement>) => {
          const r = e.currentTarget.getBoundingClientRect();
          hoverCard(card, { left: r.left, top: r.top, width: r.width, height: r.height });
        } : undefined}
        onMouseLeave={card !== undefined ? () => hideHover('dom') : undefined}
        // A tap has no hover: open the card in the inspect sheet instead (mobile §4).
        onClick={card !== undefined ? () => { hideHover('dom'); inspectCard(card.id, card); } : undefined}
      >
        {m.name}
      </span>,
    );
    pos = m.end;
  }
  if (pos < entry.text.length) nodes.push(<ManaText key={`t${pos}`} text={entry.text.slice(pos)} />);
  return <>{nodes}</>;
}
