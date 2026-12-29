// The chat panel (design §6.2): a panel of its own, hidden until T or its toggle
// opens it, with the unread marker on the toggle while it is hidden. It renders
// only the game.log echo (§4 — never a local copy) and stays live through
// post-game teardown grace (§10).

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from 'zustand';
import { appActions, appStores } from '../app';
import type { GameState } from '@night/core/protocol/protocol';
import { playerName } from '@night/core/state/selectors';
import { chatStore, closeChat, toggleChat } from './chat-store';
import { LogText } from './LogPanel';

export function ChatPanel({ state }: { state: GameState }) {
  const open = useStore(chatStore, s => s.open);
  const unread = useStore(appStores.log, s => s.unreadChat);
  return (
    <>
      <button
        className="chat-toggle"
        data-table="chat-toggle"
        aria-expanded={open}
        title="Show/hide chat (T)"
        onMouseDown={e => e.preventDefault() /* keep focus, or Space would press it again */}
        onClick={toggleChat}
      >
        Chat
        {!open && unread > 0 && <span className="chat-unread">{unread}</span>}
      </button>
      {open && <ChatWindow state={state} />}
    </>
  );
}

/** Mounted only while open, so mounting is "opened": it takes the focus, and
 *  whatever arrives while it is up counts as read. */
function ChatWindow({ state }: { state: GameState }) {
  const entries = useStore(appStores.log, s => s.entries);
  const unread = useStore(appStores.log, s => s.unreadChat);
  const listRef = useRef<HTMLOListElement>(null);
  const stickBottom = useRef(true);
  const lines = entries.filter(e => e.kind === 'chat');

  useEffect(() => {
    const el = listRef.current;
    if (el !== null && stickBottom.current) el.scrollTop = el.scrollHeight;
  }, [lines.length]);

  useEffect(() => {
    if (unread > 0) appActions.markChatRead();
  }, [unread]);

  const onScroll = () => {
    const el = listRef.current;
    if (el !== null) stickBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  return (
    <section className="chat-panel" data-table="chat" aria-label="Table chat">
      <ol ref={listRef} onScroll={onScroll} className="log-entries">
        {lines.map(e => (
          <li key={e.seq} className="log-chat">
            {e.turn !== undefined && <span className="log-turn">{e.turn}</span>}
            <b className="log-speaker">{playerName(state, e.playerId)}: </b>
            <LogText entry={e} state={state} />
          </li>
        ))}
      </ol>
      <ChatInput />
    </section>
  );
}

function ChatInput() {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const send = () => {
    const t = text.trim();
    if (t === '') return;
    setText('');
    setError(null);
    appActions.sendChat(t).catch((e: Error) => setError(e.message));
  };

  // The focused input suspends the game's keys, so it answers its own.
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') send();
    else if (e.key === 'Escape') { e.currentTarget.blur(); closeChat(); }
    // A T still held from opening the panel would otherwise type a run of t's.
    else if (e.repeat && text === '' && e.key.toLowerCase() === 't') e.preventDefault();
  };

  return (
    <div className="chat-input">
      <input
        ref={inputRef}
        value={text}
        maxLength={500}
        placeholder="table chat…"
        onChange={e => setText(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <button disabled={text.trim() === ''} onClick={send}>Send</button>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
