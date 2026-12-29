// The Tidy control in the Table menu. Called as a plain function: the unit tier
// has no DOM.

import { beforeEach, expect, it, vi } from 'vitest';

const tidy = vi.hoisted(() => vi.fn(() => Promise.resolve()));
vi.mock('zustand', () => ({
  useStore: <S, T>(store: { getState(): S }, select: (s: S) => T): T => select(store.getState()),
}));
vi.mock('../src/app', async () => {
  const { createStores } = await import('@night/core/stores');
  const { memoryKV } = await import('@night/core/stores/storage');
  return { appStores: createStores(memoryKV()), appActions: { tidy } };
});

import type { Prompt } from '@night/core';
import { appStores } from '../src/app';
import { TidyItem } from '../src/chrome/TurnControls';
import { fourSeats } from './helpers';

beforeEach(() => { tidy.mockClear(); });

const item = (pending?: object) => {
  appStores.prompt.setState({ pending: pending as Prompt | undefined });
  return TidyItem({ state: fourSeats() }).props;
};

it('tidies when cards can move, and a refusal goes unshown', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  tidy.mockReturnValueOnce(Promise.reject(new Error('no')));
  const props = item();
  expect([props['data-table'], props.disabled]).toEqual(['tidy', false]);
  props.onClick();
  await Promise.resolve();
  await Promise.resolve();
  expect(tidy).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});

it('is off while something else is asked', () => {
  expect(item({ kind: 'priority' }).disabled).toBe(false);
  expect(item({ kind: 'payMana' }).disabled).toBe(true);
});
