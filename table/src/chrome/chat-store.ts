// Whether the chat panel is open. Hidden by default and not persisted:
// ephemeral view state, like the inspect store.

import { createStore } from 'zustand/vanilla';

export const chatStore = createStore<{ open: boolean }>(() => ({ open: false }));

export const toggleChat = (): void => { chatStore.setState(s => ({ open: !s.open })); };
export const closeChat = (): void => { chatStore.setState({ open: false }); };
