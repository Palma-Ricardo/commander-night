import { freshGame, type GameStoreState } from '@night/core/stores/game';
import { describe, expect, it, vi } from 'vitest';
import { createSoundBoard, paintCues } from '../src/audio/sound-board';
import { demoKeyframe } from '../src/fixtures/keyframe';
import { PING_SOUND_GAP_MS } from '../src/tuning';

const board = () => {
  const play = vi.fn<(name: string, volume: number) => void>();
  const clock = { now: 0 };
  return { play, clock, board: createSoundBoard({ play }, () => clock.now) };
};

describe('sound board', () => {
  it('plays the next variant of a cue', () => {
    const t = board();
    t.board.play('cast');
    t.board.play('cast');
    expect(t.play.mock.calls.map(([name]) => name)).toEqual(['cast-1', 'cast-2']);
  });

  it('passes the volume through', () => {
    const t = board();
    t.board.setVolume(0.25);
    t.board.play('ping');
    expect(t.play).toHaveBeenCalledWith('ping', 0.25);
  });

  it('plays at most one ping per gap, and holds no other cue back', () => {
    const t = board();
    t.board.play('ping');
    t.clock.now = PING_SOUND_GAP_MS - 1;
    t.board.play('ping');
    t.board.play('turn');
    t.board.play('turn');
    expect(t.play.mock.calls.map(([name]) => name)).toEqual(['ping', 'turn', 'turn']);
    t.clock.now = PING_SOUND_GAP_MS;   // from the ping that played, not the one dropped
    t.board.play('ping');
    expect(t.play).toHaveBeenCalledTimes(4);
  });

  it('never calls the player while muted, and restores the volume on unmute', () => {
    const t = board();
    t.board.setVolume(0.25);
    t.board.setMuted(true);
    t.board.play('turn');
    t.board.play('tap');
    expect(t.play).not.toHaveBeenCalled();
    t.board.setMuted(false);
    t.board.play('turn');
    expect(t.play).toHaveBeenCalledExactlyOnceWith('turn', 0.25);
  });
});

describe('cues for a paint', () => {
  const patched: GameStoreState = {
    ...freshGame(),
    state: demoKeyframe.state,
    lastAppliedWasPatch: true,
    lastEvents: [{ k: 'shuffle', playerId: 'p1' }],
  };

  it('are the cues of the events a patch carried', () => {
    expect(paintCues(patched, false)).toEqual(['shuffle']);
  });

  it('are none on the first paint after mount', () => {
    expect(paintCues(patched, true)).toEqual([]);
  });

  it('are none for a keyframe, as after a resume', () => {
    expect(paintCues({ ...patched, lastAppliedWasPatch: false }, false)).toEqual([]);
  });
});
