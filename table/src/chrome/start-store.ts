// Why the table could not start, if it could not. TableCanvas sets it; its panel and the
// test harness read it. View state, so it lives with the chrome's other small stores.

import { createStore } from 'zustand/vanilla';
import type { StartFailure } from '../render/world3d/load';

export const startStore = createStore<{ failed?: StartFailure }>(() => ({}));
