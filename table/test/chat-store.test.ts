// The chat panel's open flag: closed by default, flipped by T and the toggle.

import { beforeEach, describe, expect, it } from 'vitest';
import { chatStore, closeChat, toggleChat } from '../src/chrome/chat-store';

beforeEach(() => { chatStore.setState(chatStore.getInitialState()); });

describe('chat store', () => {
  it('starts closed', () => {
    expect(chatStore.getState().open).toBe(false);
  });

  it('opens on one toggle and closes on the next', () => {
    toggleChat();
    expect(chatStore.getState().open).toBe(true);
    toggleChat();
    expect(chatStore.getState().open).toBe(false);
  });

  it('closes, and stays closed on a second close', () => {
    toggleChat();
    closeChat();
    closeChat();
    expect(chatStore.getState().open).toBe(false);
  });
});
