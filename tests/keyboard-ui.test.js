import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { freshBoot, fakeBuffer } from './setup.js';

let app;

beforeEach(() => {
  app = freshBoot();
  app.localStorage.clear();
  app.requestAnimationFrame = () => 1;
  app.cancelAnimationFrame = () => {};
});

afterEach(() => {
  vi.restoreAllMocks();
});

function pressKey(key, extra = {}) {
  let prevented = false;
  app.document.onkeydown({
    key,
    target: { tagName: 'BODY' },
    preventDefault() { prevented = true; },
    ...extra,
  });
  return prevented;
}

describe('keyboard shortcut handling', () => {
  it('does not hijack browser or OS shortcuts with Ctrl, Cmd, or Alt modifiers', () => {
    app.__test.samples[0] = fakeBuffer(1, 100, 44100, () => 0.1);
    const ctx = app.__test.audioCtx;

    for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      for (const key of ['1', ' ', 'r', 's', 'l', 'e', 'S', 'R']) {
        const prevented = pressKey(key, mod);
        expect(prevented).toBe(false);
      }
    }

    expect(app.__test.isPlaying).toBe(false);
    expect(ctx.sources).toHaveLength(0);
  });

  it('ignores auto-repeated keydown events for toggle and action shortcuts', () => {
    const playBtn = app.document.getElementById('playBtn');
    const playClick = vi.spyOn(playBtn, 'click');
    const recBtn = app.document.getElementById('recBtn');
    const recClick = vi.spyOn(recBtn, 'click');

    pressKey(' ', { repeat: false });
    expect(playClick).toHaveBeenCalledTimes(1);
    pressKey(' ', { repeat: true });
    pressKey(' ', { repeat: true });
    expect(playClick).toHaveBeenCalledTimes(1);

    pressKey('r', { repeat: true });
    pressKey('s', { repeat: true });
    pressKey('l', { repeat: true });
    pressKey('e', { repeat: true });
    expect(recClick).not.toHaveBeenCalled();
  });

  it('ignores typing targets, contenteditable, and missing target safely', () => {
    app.__test.samples[2] = fakeBuffer(1, 100, 44100, () => 0.1);
    const ctx = app.__test.audioCtx;

    for (const tagName of ['INPUT', 'SELECT', 'TEXTAREA']) {
      expect(pressKey('3', { target: { tagName } })).toBe(false);
      expect(pressKey(' ', { target: { tagName } })).toBe(false);
    }
    expect(pressKey('3', { target: { tagName: 'DIV', isContentEditable: true } })).toBe(false);
    expect(pressKey('3', { target: null })).toBe(true);
    expect(ctx.sources).toHaveLength(1);
    app.__test.isPlaying = false;
    pressKey(' ', { target: { tagName: 'BODY' } });
    expect(app.__test.isPlaying).toBe(true);
    app.document.getElementById('playBtn').click();
  });
});

describe('loadSample async state and error handling', () => {
  function stubFileReaderAndDecode() {
    const reads = [];
    const decodes = [];
    const RealFileReader = app.FileReader;
    app.FileReader = class {
      readAsArrayBuffer(file) {
        reads.push({ file, reader: this });
      }
    };
    app.__test.audioCtx.decodeAudioData = (data, ok, err) => {
      decodes.push({ data, ok, err });
    };
    return {
      reads,
      decodes,
      finishRead(i, content = 'bytes') {
        const entry = reads[i];
        entry.reader.onload({ target: { result: content } });
      },
      restore() {
        app.FileReader = RealFileReader;
      },
    };
  }

  it('reports decode failures without replacing an existing sample or marking pad loaded', () => {
    const ctx = app.__test.audioCtx;
    const existing = fakeBuffer(1, 100, 44100, () => 0.5);
    app.__test.samples[2] = existing;
    app.__test.sampleNames[2] = 'good.wav';
    const padName = app.document.querySelectorAll('.pad')[2].querySelector('.pad-name');
    padName.textContent = 'good.wav';

    const harness = stubFileReaderAndDecode();
    try {
      const file = new app.File(['bad'], 'broken.wav', { type: 'audio/wav' });
      app.loadSample(2, file);
      expect(harness.reads).toHaveLength(1);
      harness.finishRead(0, new ArrayBuffer(3));
      expect(harness.decodes).toHaveLength(1);

      harness.decodes[0].err(new app.Error('invalid data'));

      expect(app.__test.samples[2]).toBe(existing);
      expect(app.__test.sampleNames[2]).toBe('good.wav');
      expect(padName.textContent).toBe('good.wav');
      expect(app.document.querySelectorAll('.pad')[2].classList.contains('loaded')).toBe(false);
      expect(app.document.getElementById('status').textContent).toMatch(/Failed to (load|decode)/);
    } finally {
      harness.restore();
    }
  });

  it('keeps the most recent file when an earlier slow decode finishes later', () => {
    const harness = stubFileReaderAndDecode();
    try {
      const slowFile = new app.File(['slow'], 'slow.wav', { type: 'audio/wav' });
      const fastFile = new app.File(['fast'], 'fast.wav', { type: 'audio/wav' });

      app.loadSample(4, slowFile);
      app.loadSample(4, fastFile);
      harness.finishRead(0, new ArrayBuffer(4));
      harness.finishRead(1, new ArrayBuffer(8));

      expect(harness.decodes).toHaveLength(2);
      const fastBuf = fakeBuffer(1, 800, 44100, () => 0.2);
      const slowBuf = fakeBuffer(1, 400, 44100, () => 0.9);

      harness.decodes[1].ok(fastBuf);
      harness.decodes[0].ok(slowBuf);

      expect(app.__test.samples[4]).toBe(fastBuf);
      expect(app.__test.sampleNames[4]).toBe('fast.wav');
      expect(app.document.querySelectorAll('.pad')[4].querySelector('.pad-name').textContent).toBe('fast.wav');
    } finally {
      harness.restore();
    }
  });

  it('ignores missing files and out-of-range pad indices without throwing', () => {
    const harness = stubFileReaderAndDecode();
    try {
      const file = new app.File(['x'], 'x.wav', { type: 'audio/wav' });
      expect(() => {
        app.loadSample(2, null);
        app.loadSample(-1, file);
        app.loadSample(8, file);
        app.loadSample(99, file);
      }).not.toThrow();
      expect(harness.reads).toHaveLength(0);
    } finally {
      harness.restore();
    }
  });
});
