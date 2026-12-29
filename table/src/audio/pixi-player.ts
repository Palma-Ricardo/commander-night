// The only module that touches @pixi/sound. It needs a browser.

import { sound } from '@pixi/sound';
import type { SoundPlayer } from './sound-board';
import { VARIANTS } from './variants';

// A turn or a ping matters most to a player who is in another window.
sound.disableAutoPause = true;

for (const name of Object.values(VARIANTS).flat()) {
  sound.add(name, { url: `/sounds/${name}.ogg`, preload: true });
}

const context = sound.context.audioContext;

// The library unlocks audio on a click or touch, but not on a key press.
if (context.state !== 'running') {
  const unlock = (): void => {
    void context.resume()
      .then(() => window.removeEventListener('keydown', unlock, true))
      .catch(() => {});   // still locked: the next key press tries again
  };
  window.addEventListener('keydown', unlock, true);
}

export const pixiPlayer: SoundPlayer = {
  play(name, volume) {
    const clip = sound.find(name);
    // The library would hold a sound that is early (locked audio, file still
    // loading) and play it later, all at once. Drop it instead.
    if (context.state !== 'running' || !clip.isPlayable) return;
    void clip.play({ volume });
  },
};
