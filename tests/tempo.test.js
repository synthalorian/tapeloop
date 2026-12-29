import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { freshBoot, fakeBuffer } from './setup.js';

let app;
let ctx;

beforeEach(() => {
  app = freshBoot();
  app.localStorage.clear();
  app.requestAnimationFrame = () => 1;
  app.cancelAnimationFrame = () => {};
  ctx = app.__test.audioCtx;
});

afterEach(() => {
  vi.restoreAllMocks();
  delete app.URL.createObjectURL;
});

describe('BPM slider and tap tempo boundaries', () => {
  it('keeps bpm finite and within slider range for invalid slider values', () => {
    const slider = app.document.getElementById('bpmSlider');

    for (const bad of ['', 'abc', 'NaN']) {
      slider.value = bad;
      slider.oninput({ target: { value: bad } });
      expect(Number.isFinite(app.__test.bpm)).toBe(true);
      expect(app.__test.bpm).toBeGreaterThanOrEqual(60);
      expect(app.__test.bpm).toBeLessThanOrEqual(180);
      expect(app.document.getElementById('bpmVal').textContent).toBe(String(app.__test.bpm));
    }

    slider.oninput({ target: { value: '0' } });
    expect(app.__test.bpm).toBe(60);
    slider.oninput({ target: { value: '999' } });
    expect(app.__test.bpm).toBe(180);
    slider.oninput({ target: { value: '128' } });
    expect(app.__test.bpm).toBe(128);
    expect(app.document.getElementById('bpmVal').textContent).toBe('128');
  });

  it('resets tap tempo history after a long pause so new taps are not skewed', () => {
    let now = 1000;
    vi.spyOn(app.Date, 'now').mockImplementation(() => now);

    app.document.getElementById('tapBtn').click();
    now = 1500;
    app.document.getElementById('tapBtn').click();
    expect(app.__test.bpm).toBe(120);

    now = 12000;
    app.document.getElementById('tapBtn').click();
    expect(app.__test.bpm).toBe(120);

    now = 12400;
    app.document.getElementById('tapBtn').click();
    expect(app.__test.bpm).toBe(150);
    expect(app.document.getElementById('bpmSlider').value).toBe('150');
    expect(app.document.getElementById('bpmVal').textContent).toBe('150');
  });

  it('ignores out-of-range and zero-interval tap tempos without corrupting bpm', () => {
    let now = 1000;
    vi.spyOn(app.Date, 'now').mockImplementation(() => now);

    app.document.getElementById('tapBtn').click();
    now = 1300;
    app.document.getElementById('tapBtn').click();
    expect(app.__test.bpm).toBe(120);

    app.document.getElementById('tapBtn').click();
    expect(app.__test.bpm).toBe(120);
    expect(Number.isFinite(app.__test.bpm)).toBe(true);

    now = 5000;
    app.document.getElementById('tapBtn').click();
    now = 5400;
    app.document.getElementById('tapBtn').click();
    expect(app.__test.bpm).toBe(150);
  });
});

describe('scheduler stall recovery and timing', () => {
  it('skips missed steps after a long stall instead of scheduling notes in the past', () => {
    app.__test.samples[0] = fakeBuffer(1, 44100, 44100, () => 0.5);
    app.__test.sequencer.fill(true);
    app.__test.bpm = 120;
    app.__test.currentStep = 0;

    ctx.currentTime = 0;
    app.__test.nextNoteTime = 0.05;
    app.schedule();
    const initialCount = ctx.sources.filter((s) => s.startCalls.length > 0).length;
    expect(initialCount).toBeGreaterThanOrEqual(1);

    ctx.sources.length = 0;
    ctx.currentTime = 30;
    app.schedule();

    const scheduled = ctx.sources.filter((s) => s.startCalls.length > 0);
    expect(scheduled.length).toBeLessThanOrEqual(2);
    for (const src of scheduled) {
      expect(src.startCalls[0][0]).toBeGreaterThanOrEqual(ctx.currentTime);
    }
    expect(app.__test.nextNoteTime).toBeGreaterThanOrEqual(ctx.currentTime);
    expect(app.__test.currentStep).toBeGreaterThanOrEqual(0);
    expect(app.__test.currentStep).toBeLessThan(16);
  });
});

describe('WAV export tempo and render error handling', () => {
  function captureDownloads() {
    const anchors = [];
    app.URL.createObjectURL = vi.fn(() => 'blob:wav');
    vi.spyOn(app.HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      anchors.push(this);
    });
    return anchors;
  }

  it('renders safely even if bpm state is non-finite or non-positive', async () => {
    const anchors = captureDownloads();
    app.__test.samples[0] = fakeBuffer(1, 44100, 44100, () => 0.25);
    app.__test.sequencer[0] = true;

    for (const badBpm of [NaN, 0, -20, Infinity]) {
      app.__offlineContexts.length = 0;
      anchors.length = 0;
      app.__test.bpm = badBpm;

      await app.document.getElementById('exportWavBtn').onclick();

      expect(app.__offlineContexts).toHaveLength(1);
      const offline = app.__offlineContexts[0];
      expect(offline.rendered).toBe(true);
      expect(Number.isFinite(offline.length)).toBe(true);
      expect(offline.length).toBeGreaterThan(0);
      expect(anchors).toHaveLength(1);
      expect(app.document.getElementById('status').textContent).toBe('Exported WAV');
    }
  });

  it('reports render failures in status instead of rejecting with a stuck message', async () => {
    const anchors = captureDownloads();
    app.__test.samples[0] = fakeBuffer(1, 44100, 44100, () => 0.25);
    app.__test.bpm = 120;
    vi.spyOn(app.OfflineAudioContext.prototype, 'startRendering').mockRejectedValue(new Error('render boom'));

    await app.document.getElementById('exportWavBtn').onclick();

    expect(anchors).toHaveLength(0);
    expect(app.document.getElementById('status').textContent).toMatch(/render boom/);
    expect(app.document.getElementById('status').textContent).not.toBe('Rendering WAV...');
  });
});
