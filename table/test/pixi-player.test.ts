// The adapter's one rule of its own: a sound that cannot play now is dropped.
// The library is mocked, since it needs a browser.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SoundPlayer } from '../src/audio/sound-board';

const clip = { isPlayable: true, play: vi.fn() };
const context = { state: 'suspended', resume: vi.fn(async () => {}) };
vi.mock('@pixi/sound', () => ({
  sound: { add: vi.fn(), find: () => clip, context: { audioContext: context } },
}));

const page = { addEventListener: vi.fn(), removeEventListener: vi.fn() };
let player: SoundPlayer;

beforeAll(async () => {
  vi.stubGlobal('window', page);
  player = (await import('../src/audio/pixi-player')).pixiPlayer;
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  clip.play.mockClear();
  clip.isPlayable = true;
  context.state = 'running';
});

describe('pixi player', () => {
  it('plays at the given volume', () => {
    player.play('ping', 0.25);
    expect(clip.play).toHaveBeenCalledExactlyOnceWith({ volume: 0.25 });
  });

  it('drops a sound while audio is locked', () => {
    context.state = 'suspended';
    player.play('ping', 1);
    expect(clip.play).not.toHaveBeenCalled();
  });

  it('drops a sound whose file has not loaded', () => {
    clip.isPlayable = false;
    player.play('ping', 1);
    expect(clip.play).not.toHaveBeenCalled();
  });

  it('keeps listening, and says nothing, when a key press fails to unlock', async () => {
    const [, unlock] = page.addEventListener.mock.calls[0] as [string, () => void];
    context.resume.mockRejectedValueOnce(new Error('not allowed'));
    unlock();
    await new Promise(setImmediate);   // an unhandled rejection would fail the run here
    expect(page.removeEventListener).not.toHaveBeenCalled();
  });

  it('unlocks on a key press, then stops listening', async () => {
    const [type, unlock] = page.addEventListener.mock.calls[0] as [string, () => void];
    expect(type).toBe('keydown');
    unlock();
    await Promise.resolve();
    expect(context.resume).toHaveBeenCalled();
    expect(page.removeEventListener).toHaveBeenCalledWith('keydown', unlock, true);
  });
});
