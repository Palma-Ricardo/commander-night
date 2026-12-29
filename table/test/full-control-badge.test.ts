// The Full Control badge is the visible way out, whichever way it was turned on.
// Called as a plain function: the unit tier has no DOM.

import { expect, it, vi } from 'vitest';

vi.mock('zustand', () => ({
  useStore: <S, T>(store: { getState(): S }, select: (s: S) => T): T => select(store.getState()),
}));
vi.mock('../src/app', async () => {
  const { createActions } = await import('@night/core/net/actions');
  const { createStores } = await import('@night/core/stores');
  const { memoryKV } = await import('@night/core/stores/storage');
  const kv = memoryKV();
  const appStores = createStores(kv);
  return { appStores, appActions: createActions(appStores, {} as never, kv) };
});

import { isFullControl } from '@night/core/stores/controls';
import { appStores } from '../src/app';
import { FullControlBadge } from '../src/chrome/FullControlBadge';

it.each([
  { fullControlLatched: true, fullControlHeld: false },
  { fullControlLatched: false, fullControlHeld: true },
  { fullControlLatched: true, fullControlHeld: true },
])('a click turns Full Control off: %o', controls => {
  appStores.controls.setState(controls);
  FullControlBadge()!.props.onClick();
  expect(isFullControl(appStores.controls.getState())).toBe(false);
  expect(FullControlBadge()).toBeNull();
});
