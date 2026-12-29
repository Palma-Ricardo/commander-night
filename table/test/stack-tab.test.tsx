// The tab that hides and shows the stack pile. Called as a plain function, or rendered
// to a string: the unit tier has no DOM.

import { renderToStaticMarkup } from 'react-dom/server';
import type { Prompt } from '@night/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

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

import { appActions, appStores } from '../src/app';
import { countPulses, StackTab } from '../src/chrome/StackTab';
import { mkCard, mkPlayer, mkState } from './helpers';

const stackOf = (...ids: string[]): void => appStores.game.setState({
  state: mkState([mkPlayer('p1', 'You')], 'p1', {
    stack: ids.map(id => ({
      id: `stk-${id}`, controllerId: 'p1', kind: 'spell' as const, text: [], card: mkCard(id, ['INSTANT'], { id }),
    })),
  }),
});
const ask = (...candidates: string[]): void => appStores.prompt.setState({
  pending: { kind: 'chooseTargets', promptId: 1, message: '', min: 1, max: 1, required: true, candidates } as unknown as Prompt,
});
const hidden = (): boolean => appStores.settings.getState().stackHidden;
const text = (): string => renderToStaticMarkup(<StackTab />).replace(/<[^>]*>/g, '');
const props = () => StackTab()!.props;

beforeEach(() => {
  appActions.setSetting('stackHidden', false);
  appStores.prompt.setState({ pending: undefined });
  stackOf('shock', 'growth');
});

describe('the stack tab', () => {
  it('is there only while something is on the stack', () => {
    expect(props()['data-table']).toBe('stack-tab');
    stackOf();
    expect(StackTab()).toBeNull();
  });

  it('says what a click will do, and the click does it', () => {
    expect(text()).toBe('Stack · 2 Hide');
    expect(props()['aria-pressed']).toBe(true);
    props().onClick();
    expect(hidden()).toBe(true);
    expect(text()).toBe('Stack · 2 Show');
    expect(props()['aria-pressed']).toBe(false);
    props().onClick();
    expect(hidden()).toBe(false);
  });

  it('is disabled while a prompt holds the pile open', () => {
    appActions.setSetting('stackHidden', true);
    ask('elsewhere');
    expect(props().disabled).toBe(false);
    ask('shock');
    expect(props().disabled).toBe(true);
    expect(props()['aria-pressed']).toBe(true);
    expect(text()).toBe('Stack · 2');
  });
});

it('the tab is disabled while a prompt wants an ability by its own id, not its source\'s', () => {
  const card = mkCard('Wolf', ['CREATURE'], { id: 'wolf' });
  appStores.game.setState({
    state: mkState([mkPlayer('p1', 'You')], 'p1', {
      stack: [{ id: 'howl', controllerId: 'p1', kind: 'ability', text: [], card }],
    }),
  });
  appActions.setSetting('stackHidden', true);
  ask('howl');
  expect(props().disabled).toBe(true);
  expect(text()).toBe('Stack · 1');
});

it.each([
  ['priority', { kind: 'priority', canPass: true, playable: { shock: [{ kind: 'ability', text: 'Zap' }] } }],
  ['payMana', { kind: 'payMana', remaining: '{1}', sources: ['shock'], canCancel: true }],
])('the tab still works on %s, though a usable permanent has an ability on the stack', (_name, pending) => {
  appStores.prompt.setState({ pending: { promptId: 1, message: '', ...pending } as unknown as Prompt });
  for (const word of ['Hide', 'Show']) {
    expect(props().disabled).toBe(false);
    expect(text()).toBe(`Stack · 2 ${word}`);
    props().onClick();
  }
});

describe('the pulse', () => {
  it('beats once each time the stack grows while hidden', () => {
    let p = countPulses({ n: 0, beats: 0 }, 1, true);
    expect(p.beats).toBe(1);
    expect(countPulses(p, 1, true)).toBe(p);
    p = countPulses(p, 3, true);
    expect(p.beats).toBe(2);
    p = countPulses(p, 2, true);
    expect(p.beats).toBe(2);
    p = countPulses(p, 3, false);
    expect(p.beats).toBe(2);
    expect(countPulses(p, 3, true).beats).toBe(2);   // hiding is not growth
  });

  it('is drawn for the first spell on a hidden stack, not on a shown one', () => {
    expect(renderToStaticMarkup(<StackTab />)).not.toContain('stack-tab-pulse');
    appActions.setSetting('stackHidden', true);
    expect(renderToStaticMarkup(<StackTab />)).toContain('stack-tab-pulse');
  });
});
