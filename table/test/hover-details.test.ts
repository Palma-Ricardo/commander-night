// The preview's details panel, rendered to markup: the unit tier has no DOM.

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';

vi.mock('zustand', () => ({
  useStore: <S, T>(store: { getState(): S }, select: (s: S) => T): T => select(store.getState()),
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

import type { Permanent } from '@night/core';
import { cardDetails } from '@night/core/state/card-details';
import { appStores } from '../src/app';
import { hoverCard, hoverStore } from '../src/chrome/hover';
import { HoverPreview } from '../src/chrome/HoverPreview';
import { mkCreature, mkPerm, mkPlayer, mkState } from './helpers';

const RECT = { left: 10, top: 20, width: 100, height: 140 };
const bear = (tapped: boolean): Permanent =>
  ({ ...mkPerm('p1', { ...mkCreature('Bear'), id: 'bear' }, tapped), counters: [{ name: '+1/+1', count: 2 }] });
const show = (tapped: boolean) => {
  const state = mkState([mkPlayer('p1', 'You', { battlefield: [bear(tapped)] })], 'p1');
  appStores.game.setState({ state });
  return state;
};
const render = () => renderToStaticMarkup(createElement(HoverPreview));
const details = () => [...(render().split('class="hover-details">')[1] ?? '').matchAll(/<p class="detail-(\w+)">([^<]*)<\/p>/g)]
  .map(([, kind, text]) => ({ kind, text }));

beforeEach(() => { hoverStore.setState({}, true); });

it('lists what cardDetails has to say about the object', () => {
  const state = show(true);
  hoverCard(bear(true), RECT, 'scene', 'bear');
  expect(details()).toEqual(cardDetails(state, 'bear'));
  expect(details()).toEqual(expect.arrayContaining([
    { kind: 'counter', text: '+1/+1 ×2' }, { kind: 'status', text: 'Tapped' },
  ]));
});

it('follows the live state without a new hover', () => {
  show(true);
  hoverCard(bear(true), RECT, 'scene', 'bear');
  expect(render()).toContain('Tapped');
  show(false);
  expect(render()).not.toContain('Tapped');
  expect(details()).toContainEqual({ kind: 'counter', text: '+1/+1 ×2' });
});

it('leaves a DOM-sourced preview as it was, even after one from the scene', () => {
  show(true);
  hoverCard(bear(true), RECT, 'scene', 'bear');
  hoverCard(bear(true), RECT);
  expect(render()).toContain('hover-preview');
  expect(render()).not.toContain('hover-details');
});
