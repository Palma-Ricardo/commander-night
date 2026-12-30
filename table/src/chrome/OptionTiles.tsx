// chooseOption's surface (prompts-on-the-table §5.4): pick one *string* —
// modes, colors, creature types, numbers-as-choices, often with no card at
// all. Large screen-space tiles, centred; when `causeId` resolves to a card
// this seat can see, it renders beside the tiles for context (the resolving
// object whose mode-text the options usually are). Card-per-option is
// explicitly not the design — the options are strings. Decline (when
// `required:false`) lives in the corner cluster.
//
// A long list (the creature-type pick: 415 strings) becomes a searchable column:
// XMage's in-play suggestions pinned on top, the rest alphabetical under a
// filter box (option-list.ts). Short lists render as XMage sent them.

import { useState } from 'react';
import { useStore } from 'zustand';
import { appActions, appStores } from '../app';
import { findObject } from '@night/core/state/selectors';
import { CardView } from './CardView';
import { ManaText } from './ManaSymbols';
import { SEARCHABLE_MIN, groupOptions } from './option-list';

export function OptionTiles() {
  const prompt = useStore(appStores.prompt);
  const state = useStore(appStores.game, s => s.state);
  const p = prompt.pending;
  if (p?.kind !== 'chooseOption') return null;

  const busy = prompt.inflight;
  const context = state !== undefined && prompt.causeId !== undefined
    ? findObject(state, prompt.causeId) : undefined;
  const pick = (key: string) => void appActions.answerPrompt(p.promptId, { type: 'option', key });

  return (
    <div className="option-tiles">
      {context !== undefined && (
        <div className="option-context">
          <CardView card={context} size="small" interactive={false} />
        </div>
      )}
      {p.options.length >= SEARCHABLE_MIN
        ? <SearchableOptions key={p.promptId} options={p.options} busy={busy} pick={pick} />
        : (
          <div className={`option-tile-list${p.options.length > 4 ? ' option-tile-col' : ''}`}>
            {p.options.map(o => <Tile key={o.key} o={o} busy={busy} pick={pick} />)}
          </div>
        )}
    </div>
  );
}

type Opt = { key: string; text: string };

function Tile({ o, busy, pick, pinned }: { o: Opt; busy: boolean; pick: (k: string) => void; pinned?: boolean }) {
  return (
    <button className={`option-tile${pinned === true ? ' option-tile-pinned' : ''}`} data-option-key={o.key}
      disabled={busy} onClick={() => pick(o.key)}>
      <ManaText text={o.text} />
    </button>
  );
}

// Keyed on promptId by the caller, so the filter resets with each new ask.
function SearchableOptions({ options, busy, pick }: { options: Opt[]; busy: boolean; pick: (k: string) => void }) {
  const [filter, setFilter] = useState('');
  const { pinned, rest } = groupOptions(options, filter);
  // Focus the box only where the main pointer is a mouse or the like: with a touch screen
  // as the main one, focus can raise an on-screen keyboard over the list being filtered.
  const [autoFocus] = useState(() => window.matchMedia?.('(pointer: fine)').matches ?? false);

  return (
    <div className="option-search">
      <input className="option-filter" type="search" placeholder={`Filter ${options.length} options…`}
        value={filter} autoFocus={autoFocus} disabled={busy}
        onChange={e => setFilter(e.target.value)}
        onKeyDown={e => {
          // Enter takes the first match below the pins — the one you were typing toward.
          if (e.key === 'Enter' && filter.trim() !== '' && rest.length > 0) { e.preventDefault(); pick(rest[0]!.key); }
          if (e.key === 'Escape') { e.preventDefault(); setFilter(''); }
        }} />
      <div className="option-tile-list option-tile-col">
        {pinned.map(o => <Tile key={o.key} o={o} busy={busy} pick={pick} pinned />)}
        {pinned.length > 0 && rest.length > 0 && <hr className="option-divider" />}
        {rest.map(o => <Tile key={o.key} o={o} busy={busy} pick={pick} />)}
        {rest.length === 0 && filter.trim() !== '' && <div className="option-empty">No match for "{filter.trim()}"</div>}
      </div>
    </div>
  );
}
