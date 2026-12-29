// The tab at the right edge that hides and shows the stack pile (settings.stackHidden).
// It is there only while something is on the stack. While a prompt holds the pile open
// there is nothing to toggle, so it only counts.

import { useState } from 'react';
import { useStore } from 'zustand';
import { appActions, appStores } from '../app';
import { promptWantsStack } from '../scene/prompt-objects';

export function StackTab() {
  const stack = useStore(appStores.game, s => s.state?.stack);
  const hidden = useStore(appStores.settings, s => s.stackHidden);
  const forced = useStore(appStores.prompt, p => promptWantsStack(p, stack ?? []));
  if (stack === undefined || stack.length === 0) return null;
  const shown = forced || !hidden;
  return (
    <button className="stack-tab" data-table="stack-tab" aria-pressed={shown} disabled={forced}
      onMouseDown={e => e.preventDefault() /* keep focus, or Space would press it again */}
      onClick={() => appActions.setSetting('stackHidden', !hidden)}>
      Stack · {stack.length}{!forced && <> <b>{hidden ? 'Show' : 'Hide'}</b></>}
      <Pulse n={stack.length} hidden={!shown} />
    </button>
  );
}

interface Pulses { n: number; beats: number }

/** One more beat when the stack grew to `n` items while the pile is hidden. */
export function countPulses(prev: Pulses, n: number, hidden: boolean): Pulses {
  if (n === prev.n) return prev;
  return { n, beats: prev.beats + (hidden && n > prev.n ? 1 : 0) };
}

/** Flashes the tab once per beat: a new key restarts the CSS animation. The tab appears
 *  with the first item on the stack, so appearing counts as growth from none. */
function Pulse({ n, hidden }: { n: number; hidden: boolean }) {
  const [pulses, setPulses] = useState(() => countPulses({ n: 0, beats: 0 }, n, hidden));
  const next = countPulses(pulses, n, hidden);
  if (next !== pulses) setPulses(next);
  return next.beats > 0 ? <span key={next.beats} className="stack-tab-pulse" aria-hidden="true" /> : null;
}
