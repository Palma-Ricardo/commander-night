// Shown while Full Control is on (latched or held): nothing is passed, paid or
// ordered for this seat. Clicking it turns Full Control off, however it was
// turned on: a hold can outlive its keys if their release is lost.

import { useStore } from 'zustand';
import { isFullControl } from '@night/core/stores/controls';
import { appActions, appStores } from '../app';

export function FullControlBadge() {
  const on = useStore(appStores.controls, isFullControl);
  if (!on) return null;
  return (
    <button className="full-control" data-table="full-control" title="Turn Full Control off"
      onMouseDown={e => e.preventDefault()}
      onClick={() => appActions.setFullControl({ fullControlLatched: false, fullControlHeld: false })}>
      Full Control
    </button>
  );
}
