// scenario store — the scenario harness's client state (protocol §5 "Scenario
// lobbies", docs/plans/2026-12-12-scenario-harness.md). Development only: it
// stays empty unless the page was opened with `?scenario=<name>`.
//
// `name` is set the moment the deep link asks for a scenario; `ready` flips on
// the bridge's scenario.ready. Between the two the bridge sends no game traffic
// at all (it is building the board), so the shell shows a setup screen instead
// of an empty lobby. Written by net/actions (start, failure) and net/route (ready).

import { createStore } from 'zustand/vanilla';

export interface ScenarioState {
  /** the scenario this page asked for; undefined = not a scenario session */
  name?: string;
  ready: boolean;
  /** requested cards that did not land, or a setup failure (scenario.ready) */
  problems: string[];
  /** the bridge refused to start it (not enabled, unknown name, bad file, …) */
  error?: string;
}

export const noScenario = (): ScenarioState => ({ name: undefined, ready: false, problems: [], error: undefined });

export const createScenarioStore = () => createStore<ScenarioState>(() => noScenario());
