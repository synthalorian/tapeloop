import { describe, it, expect, beforeEach } from 'vitest';
import { freshBoot } from './setup.js';

let app;
beforeEach(() => {
  app = freshBoot();
});

describe('trim points', () => {
  it('initializes full-range trim points for all 8 pads', () => {
    expect(app.__test.trimPoints).toHaveLength(8);
    for (const t of app.__test.trimPoints) {
      expect(t).toEqual({ start: 0, end: 1 });
    }
  });

  it('updates indicator geometry and labels for trimmed pads', () => {
    app.setTrimPoint(0, 'start', 0.25);
    app.setTrimPoint(0, 'end', 0.75);

    const pad = app.document.querySelectorAll('.pad')[0];
    const indicator = pad.querySelector('.trim-indicator');
    expect(indicator.style.left).toBe('25%');
    expect(indicator.style.width).toBe('50%');
    expect(app.document.getElementById('trimStart0Val').textContent).toBe('25%');
    expect(app.document.getElementById('trimEnd0Val').textContent).toBe('75%');
    expect(app.document.getElementById('trimStart0').value).toBe('25');
    expect(app.document.getElementById('trimEnd0').value).toBe('75');
  });

  it('keeps start and end separated by at least 0.01 and inside [0, 1]', () => {
    app.setTrimPoint(0, 'start', 0.8);
    app.setTrimPoint(0, 'end', 0.4);
    let t = app.__test.trimPoints[0];
    expect(t.start).toBe(0.8);
    expect(t.end).toBeCloseTo(0.81, 10);

    app.setTrimPoint(0, 'start', 0.95);
    t = app.__test.trimPoints[0];
    expect(t.start).toBeCloseTo(t.end - 0.01, 10);
    expect(t.end).toBeLessThanOrEqual(1);

    app.setTrimPoint(0, 'start', 5);
    t = app.__test.trimPoints[0];
    expect(t.start).toBeLessThanOrEqual(t.end - 0.01 + 1e-12);

    app.setTrimPoint(0, 'start', -3);
    app.setTrimPoint(0, 'end', -1);
    t = app.__test.trimPoints[0];
    expect(t.start).toBe(0);
    expect(t.end).toBeCloseTo(0.01, 10);
  });

  it('ignores non-finite values, unknown types, and invalid pad indices', () => {
    const before = JSON.parse(JSON.stringify(app.__test.trimPoints));
    app.setTrimPoint(0, 'start', NaN);
    app.setTrimPoint(0, 'end', Infinity);
    app.setTrimPoint(0, 'middle', 0.5);
    app.setTrimPoint(99, 'start', 0.5);
    expect(app.__test.trimPoints).toEqual(before);
  });

  it('wires trim range inputs to setTrimPoint for pads 1 and 2', () => {
    const startSlider = app.document.getElementById('trimStart1');
    startSlider.value = '40';
    startSlider.dispatchEvent(new app.Event('input'));

    const endSlider = app.document.getElementById('trimEnd1');
    endSlider.value = '60';
    endSlider.dispatchEvent(new app.Event('input'));

    expect(app.__test.trimPoints[1].start).toBeCloseTo(0.4, 10);
    expect(app.__test.trimPoints[1].end).toBeCloseTo(0.6, 10);
    expect(app.document.getElementById('trimStart1Val').textContent).toBe('40%');
    expect(app.document.getElementById('trimEnd1Val').textContent).toBe('60%');
  });

  it('preserves exact 1% trims produced by slider steps when loading a pattern', () => {
    for (const [startPct, endPct] of [[2, 3], [5, 6], [10, 11], [58, 59], [99, 100]]) {
      app.setTrimPoint(0, 'end', 1);
      app.setTrimPoint(0, 'start', 0);
      app.setTrimPoint(0, 'start', startPct / 100);
      app.setTrimPoint(0, 'end', endPct / 100);
      app.__test.bpm = 120;

      app.prompt = () => `trim-${startPct}`;
      app.document.getElementById('savePatternBtn').click();

      app.setTrimPoint(0, 'start', 0);
      app.setTrimPoint(0, 'end', 1);
      expect(app.__test.trimPoints[0]).toEqual({ start: 0, end: 1 });

      app.updatePatternSelect();
      app.document.getElementById('patternSelect').value = `trim-${startPct}`;
      app.document.getElementById('loadPatternBtn').click();

      const t = app.__test.trimPoints[0];
      expect(t.start).toBeCloseTo(startPct / 100, 10);
      expect(t.end).toBeCloseTo(endPct / 100, 10);
    }
  });

  it('still rejects inverted or zero-length trims on sanitize', () => {
    app.savePatterns({
      inverted: {
        sequencer: Array(16).fill(false),
        trimPoints: [{ start: 0.8, end: 0.2 }, { start: 0.4, end: 0.4 }],
      },
    });
    app.updatePatternSelect();
    app.document.getElementById('patternSelect').value = 'inverted';
    app.document.getElementById('loadPatternBtn').click();

    expect(app.__test.trimPoints[0]).toEqual({ start: 0, end: 1 });
    expect(app.__test.trimPoints[1]).toEqual({ start: 0, end: 1 });
  });

  it('syncs trim indicators for all pads after loading a pattern and on boot', () => {
    for (const pad of app.document.querySelectorAll('.pad')) {
      expect(pad.querySelector('.trim-indicator').style.width).toBe('100%');
    }

    const trims = Array.from({ length: 8 }, (_, i) => ({ start: 0, end: 1 }));
    trims[2] = { start: 0.25, end: 0.75 };
    trims[7] = { start: 0.1, end: 0.4 };
    app.savePatterns({
      fullTrim: { sequencer: Array(16).fill(false), trimPoints: trims },
    });
    app.updatePatternSelect();
    app.document.getElementById('patternSelect').value = 'fullTrim';
    app.document.getElementById('loadPatternBtn').click();

    const pads = app.document.querySelectorAll('.pad');
    expect(pads[2].querySelector('.trim-indicator').style.left).toBe('25%');
    expect(pads[2].querySelector('.trim-indicator').style.width).toBe('50%');
    expect(parseFloat(pads[7].querySelector('.trim-indicator').style.left)).toBeCloseTo(10, 10);
    expect(parseFloat(pads[7].querySelector('.trim-indicator').style.width)).toBeCloseTo(30, 10);
  });
});
