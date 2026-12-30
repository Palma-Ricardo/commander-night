// The log's measuring of itself while the table starts. The unit tier has no DOM, so the
// frames are counted here and the panel is not rendered.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const scene = vi.hoisted(() => ({ active: null as object | null }));
vi.mock('zustand', () => ({ useStore: () => undefined }));
vi.mock('../src/app', () => ({ appStores: {} }));
vi.mock('../src/scene/TableScene', () => ({ getActiveScene: () => scene.active }));

import { untilTableStarts } from '../src/chrome/LogPanel';
import { startStore } from '../src/chrome/start-store';

let frames: Map<number, () => void>;
const nextFrame = (): void => {
  const due = [...frames.values()];
  frames.clear();
  due.forEach(f => f());
};

beforeEach(() => {
  let id = 0;
  frames = new Map();
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => { frames.set(++id, f); return id; });
  vi.stubGlobal('cancelAnimationFrame', (n: number) => { frames.delete(n); });
  scene.active = null;
  startStore.setState({ failed: undefined });
});
afterEach(() => { vi.unstubAllGlobals(); startStore.setState({ failed: undefined }); });

it('measures each frame until there is a table to tell, that time included', () => {
  const apply = vi.fn();
  untilTableStarts(apply);
  nextFrame();
  expect(apply).toHaveBeenCalledTimes(2);
  scene.active = {};
  nextFrame();
  expect(apply).toHaveBeenCalledTimes(3);
  expect(frames.size).toBe(0);
});

it('stops when the table could not start', () => {
  const apply = vi.fn();
  untilTableStarts(apply);
  nextFrame();
  startStore.setState({ failed: 'download' });
  nextFrame();
  expect(frames.size).toBe(0);
});

it('measures once for a log opened after that', () => {
  startStore.setState({ failed: 'start' });
  const apply = vi.fn();
  untilTableStarts(apply);
  expect(apply).toHaveBeenCalledTimes(1);
  expect(frames.size).toBe(0);
});

it('stops when it is told to', () => {
  untilTableStarts(vi.fn())();
  expect(frames.size).toBe(0);
});
