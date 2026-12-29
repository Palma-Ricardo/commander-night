// The retained furniture labels: what a refresh keeps, updates in place and frees.
// Pixi measures text through a canvas, so node gets a stand-in whose glyphs are all
// half an em wide; nothing here renders.

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { BrowserAdapter, CanvasTextMetrics, DOMAdapter } from 'pixi.js';
import type { ICanvas } from 'pixi.js';
import { camera } from '../src/camera/camera';
import { FurnitureLabels, labelWidth, measureLabel, type LabelSpec } from '../src/scene/FurnitureLabels';

beforeAll(() => {
  const ctx = {
    font: '',
    measureText(t: string) {
      const em = Number(/([\d.]+)px/.exec(this.font)?.[1] ?? 10);
      const width = t.length * em * 0.5;
      return { width, actualBoundingBoxLeft: 0, actualBoundingBoxRight: width, actualBoundingBoxAscent: em * 0.8, actualBoundingBoxDescent: em * 0.2 };
    },
  };
  DOMAdapter.set({
    ...BrowserAdapter,
    createCanvas: () => ({ width: 0, height: 0, getContext: () => ctx }) as unknown as ICanvas,
    getCanvasRenderingContext2D: () => class {} as never,
  });
});

const spec = (text: string, over: Partial<LabelSpec> = {}): LabelSpec => ({
  text, style: { fontFamily: 'serif', fontSize: 20, fill: 0xffffff }, ax: 0, ay: 0.5, anchor: { x: 0, y: 0 }, ...over,
});

function refresh(labels: FurnitureLabels, specs: [string, LabelSpec][]) {
  labels.begin();
  const out = specs.map(([k, s]) => labels.put(k, s).node);
  labels.end();
  return out;
}

describe('FurnitureLabels', () => {
  it('leaves an unchanged label alone, even when it moves', () => {
    const labels = new FurnitureLabels();
    const [a] = refresh(labels, [['a', spec('40')]]);
    const key = a!.styleKey;
    const [b] = refresh(labels, [['a', spec('40', { anchor: { x: 50, y: 9 } })]]);
    expect(b).toBe(a);
    expect(b!.styleKey).toBe(key);   // Pixi re-rasters when this changes
  });

  it('updates changed text and style in place', () => {
    const labels = new FurnitureLabels();
    const [a] = refresh(labels, [['a', spec('40')]]);
    const [b] = refresh(labels, [['a', spec('39', { style: { fontFamily: 'serif', fontSize: 20, fill: 0xff0000 } })]]);
    expect(b).toBe(a);
    expect(b!.text).toBe('39');
    expect(b!.style.fill).toBe(0xff0000);
  });

  it('frees a label the refresh no longer names', () => {
    const labels = new FurnitureLabels();
    const [, gone] = refresh(labels, [['a', spec('a')], ['b', spec('b')]]);
    refresh(labels, [['a', spec('a')]]);
    expect(gone!.destroyed).toBe(true);
    expect(labels.view.children).toHaveLength(1);
  });

  it('draws in put order whatever came and went', () => {
    const labels = new FurnitureLabels();
    refresh(labels, [['a', spec('a')], ['b', spec('b')], ['c', spec('c')]]);
    const nodes = refresh(labels, [['c', spec('c')], ['new', spec('n')], ['a', spec('a')]]);
    expect(labels.view.children).toEqual(nodes);
  });

  it('gives a repeated key its own label', () => {
    const labels = new FurnitureLabels();
    const first = refresh(labels, [['dup', spec('5')], ['dup', spec('9')]]);
    expect(first[0]).not.toBe(first[1]);
    expect(refresh(labels, [['dup', spec('5')], ['dup', spec('9')]])).toEqual(first);
  });

  it('measures and fits in world px after a projection has scaled the node', () => {
    const labels = new FurnitureLabels();
    const name = "Atraxa, Praetors' Voice";
    const [a] = refresh(labels, [['a', spec(name, { maxWidth: 1000 })]]);
    const width = labelWidth(a!);
    labels.project(camera({ kind: 'table' }, { w: 640, h: 360 }));
    expect(a!.scale.x).not.toBe(1);
    expect(labelWidth(a!)).toBe(width);

    // Shortened when the room shrinks, and whole again once it returns.
    refresh(labels, [['a', spec(name, { maxWidth: 100 })]]);
    expect(a!.text).toBe('Atraxa');
    refresh(labels, [['a', spec(name, { maxWidth: 1000 })]]);
    expect(a!.text).toBe(name);
  });
});

it('measureLabel keeps one style per look, so Pixi can reuse what it measured', () => {
  const measure = vi.spyOn(CanvasTextMetrics, 'measureText');
  for (const fontSize of [20, 20, 21]) measureLabel('40', { fontFamily: 'serif', fontSize });
  const [a, b, c] = measure.mock.calls.map(call => call[1]);
  expect(b).toBe(a);
  expect(c).not.toBe(a);
  measure.mockRestore();
});
