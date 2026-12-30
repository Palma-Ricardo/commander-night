// What the inspect sheet says about a card's counters, rendered to markup: the unit tier
// has no DOM.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('zustand', () => ({
  useStore: <S, T>(store: { getState(): S }, select: (s: S) => T = s => s as unknown as T): T => select(store.getState()),
}));
vi.mock('../src/app', async () => {
  const { createStores } = await import('@night/core/stores');
  const { memoryKV } = await import('@night/core/stores/storage');
  const { createStore } = await import('zustand/vanilla');
  return {
    appStores: createStores(memoryKV()),
    appScryfall: { store: createStore(() => ({ images: {} })), keyOf: () => 'key', resolve: () => {} },
  };
});

import type { Card } from '@night/core';
import { counterNote } from '@night/core/state/counter-notes';
import { appStores } from '../src/app';
import { closeInspect, inspectCard } from '../src/chrome/inspect-store';
import { InspectSheet } from '../src/chrome/InspectSheet';
import { mkCreature, mkPerm, mkPlayer, mkState } from './helpers';

const show = (counters?: Card['counters']): void => {
  const bear = { ...mkPerm('p1', { ...mkCreature('Bear'), id: 'bear' }), ...(counters && { counters }) };
  appStores.game.setState({ state: mkState([mkPlayer('p1', 'You', { battlefield: [bear] })], 'p1') });
};
const render = () => renderToStaticMarkup(createElement(InspectSheet));
const lines = () => [...render().matchAll(/<li class="inspect-counter">(.*?)<\/li>/g)]
  .map(([, line]) => line!.replace(/<[^>]*>/g, '|').split('|').filter(part => part !== ''));

beforeEach(() => { closeInspect(); });

it('lists each kind of counter under the name, with a note for those it knows', () => {
  show([{ name: '+1/+1', count: 2 }, { name: 'oil', count: 3 }, { name: 'stun', count: 1 }, { name: 'charge', count: 0 }]);
  inspectCard('bear');
  expect(lines()).toEqual([
    ['2 × +1/+1', counterNote('+1/+1')], ['3 × oil'], ['1 × stun', counterNote('stun')],
  ]);
  const markup = render();
  expect(markup.indexOf('inspect-name')).toBeLessThan(markup.indexOf('inspect-counters'));
});

it('follows the live state', () => {
  show([{ name: 'oil', count: 3 }]);
  inspectCard('bear');
  show([{ name: 'oil', count: 1 }]);
  expect(lines()).toEqual([['1 × oil']]);
});

it('has no list for a card without counters', () => {
  show();
  inspectCard('bear');
  expect(render()).toContain('inspect-name');
  expect(render()).not.toContain('inspect-counters');
});
