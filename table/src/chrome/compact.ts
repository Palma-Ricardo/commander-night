// The chrome of a small window. One media query, mirrored by the pure
// `isCompactViewport` the canvas layout uses (layout/screen.ts), so the DOM chrome
// and the felt flip to their compact forms at the same width/height.

import { useSyncExternalStore } from 'react';
import { COMPACT_MAX_H, COMPACT_MAX_W } from '../layout/screen';

export const COMPACT_QUERY = `(max-width: ${COMPACT_MAX_W}px), (max-height: ${COMPACT_MAX_H}px)`;

const media = (): MediaQueryList | undefined =>
  typeof window === 'undefined' || window.matchMedia === undefined ? undefined : window.matchMedia(COMPACT_QUERY);

export function isCompact(): boolean {
  return media()?.matches === true;
}

/** Live: re-renders when the window resizes across the breakpoint. */
export function useCompact(): boolean {
  return useSyncExternalStore(
    cb => {
      const m = media();
      m?.addEventListener('change', cb);
      return () => m?.removeEventListener('change', cb);
    },
    isCompact,
    () => false,
  );
}
