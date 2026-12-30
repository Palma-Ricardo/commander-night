// The panel that takes the place of a table that cannot start. Called as a plain function,
// or rendered to a string: the unit tier has no DOM.

import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { TableFailed } from '../src/chrome/TableFailed';

afterEach(() => { vi.unstubAllGlobals(); });

it.each([
  ['download', "Couldn't download the 3D table. Reloading usually fixes this."],
  ['unsupported', "This browser can't draw the table: it needs WebGL 2 or WebGPU."],
  ['start', "The table couldn't start."],
] as const)('says why, for %s, and offers to reload', (cause, sentence) => {
  const html = renderToStaticMarkup(<TableFailed cause={cause} />).replaceAll('&#x27;', "'");
  expect(html).toContain(`<p>${sentence}</p>`);
  expect(html).toContain('>Reload</button>');
  expect(html).toContain('role="alert"');
});

it('reloads the page', () => {
  const reload = vi.fn();
  vi.stubGlobal('location', { reload });
  const panel = TableFailed({ cause: 'start' }) as React.JSX.Element;
  const find = (el: React.JSX.Element): React.JSX.Element | undefined =>
    el?.type === 'button' ? el : [el?.props?.children].flat().map(c => (c?.props ? find(c) : undefined)).find(Boolean);
  find(panel)!.props.onClick();
  expect(reload).toHaveBeenCalledTimes(1);
});
