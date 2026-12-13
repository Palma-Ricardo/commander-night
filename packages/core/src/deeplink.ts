// The one hash deep link (design §1/§10): #/join/<CODE> — the whole invite UX.

export function parseJoinHash(hash: string): string | null {
  const m = /^#\/join\/([A-Za-z0-9]{1,12})$/.exec(hash);
  return m ? m[1]!.toUpperCase() : null;
}

/** The scenario harness's deep link: `?scenario=<name>` (development only —
 *  docs/plans/2026-12-12-scenario-harness.md §6). The name is a scenario file's
 *  base name, so anything that isn't a plain file name is not a scenario link. */
export function parseScenarioQuery(search: string): string | null {
  const name = new URLSearchParams(search).get('scenario');
  return name !== null && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name) ? name : null;
}

export function inviteUrl(base: string, code: string): string {
  return `${base}#/join/${code}`;
}
