import { describe, expect, it } from 'vitest';
import { inviteUrl, parseJoinHash } from '../src/deeplink';

describe('deep link', () => {
  it('parses #/join/<CODE> and uppercases', () => {
    expect(parseJoinHash('#/join/XKCD42')).toBe('XKCD42');
    expect(parseJoinHash('#/join/ab12cd')).toBe('AB12CD');
  });

  it('rejects everything else', () => {
    expect(parseJoinHash('')).toBeNull();
    expect(parseJoinHash('#/join/')).toBeNull();
    expect(parseJoinHash('#/join/with spaces')).toBeNull();
    expect(parseJoinHash('#/other/XKCD42')).toBeNull();
    expect(parseJoinHash('#/join/WAY-TOO-LONG-FOR-A-CODE')).toBeNull();
  });

  it('builds the invite URL the Home screen parses back', () => {
    const url = inviteUrl('https://night.example.com/', 'XKCD42');
    expect(url).toBe('https://night.example.com/#/join/XKCD42');
    expect(parseJoinHash(new URL(url).hash)).toBe('XKCD42');
  });
});

describe('scenario deep link', () => {
  it('reads ?scenario=<name>', async () => {
    const { parseScenarioQuery } = await import('../src/deeplink');
    expect(parseScenarioQuery('?scenario=creature-type-choice')).toBe('creature-type-choice');
    expect(parseScenarioQuery('?debug&scenario=turn_two')).toBe('turn_two');
  });

  it('is null for anything that is not a plain scenario file name', async () => {
    const { parseScenarioQuery } = await import('../src/deeplink');
    expect(parseScenarioQuery('')).toBeNull();
    expect(parseScenarioQuery('?demo')).toBeNull();
    expect(parseScenarioQuery('?scenario=')).toBeNull();
    expect(parseScenarioQuery('?scenario=../etc/passwd')).toBeNull();
    expect(parseScenarioQuery('?scenario=has space')).toBeNull();
  });
});
