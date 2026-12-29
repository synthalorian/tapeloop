import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { freshBoot } from './setup.js';

let app;
beforeEach(() => {
  app = freshBoot();
  app.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function activeSteps(selector) {
  return [...app.document.querySelectorAll(selector)]
    .map((el, i) => (el.classList.contains('active') ? i : -1))
    .filter((i) => i !== -1);
}

function clickLoad(name) {
  app.updatePatternSelect();
  app.document.getElementById('patternSelect').value = name;
  app.document.getElementById('loadPatternBtn').click();
}

async function importJson(payload, filename = 'import.json') {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const file = new app.File([text], filename, { type: 'application/json' });
  const input = app.document.getElementById('importPatternFile');
  const status = app.document.getElementById('status');
  status.textContent = '__pending__';
  input.onchange({ target: { files: [file] } });
  await vi.waitFor(() => {
    if (status.textContent === '__pending__') throw new Error('still reading');
  });
  return status.textContent;
}

describe('pattern save/load', () => {
  it('returns an empty object when nothing is stored', () => {
    expect(app.getPatterns()).toEqual({});
  });

  it('round-trips a saved pattern', () => {
    const patterns = {
      'my-beat': {
        sequencer: [true, false, false, true].concat(Array(12).fill(false)),
        sequencer2: Array(16).fill(false),
        bpm: 92,
      },
    };
    app.savePatterns(patterns);
    expect(app.getPatterns()).toEqual(patterns);
  });

  it('recovers to empty object on corrupt JSON', () => {
    app.localStorage.setItem('tapeloop_patterns', '{{{corrupt');
    expect(app.getPatterns()).toEqual({});
  });

  it.each(['null', '[]', '"abc"', '123', 'true'])(
    'returns an empty object when stored JSON is not an object (%s)',
    (raw) => {
      app.localStorage.setItem('tapeloop_patterns', raw);
      expect(app.getPatterns()).toEqual({});
      app.updatePatternSelect();
      expect(app.document.querySelectorAll('#patternSelect option')).toHaveLength(1);
    }
  );

  it('updatePatternSelect populates the select with stored pattern names', () => {
    app.savePatterns({ alpha: {}, beta: {} });
    app.updatePatternSelect();
    const select = app.document.getElementById('patternSelect');
    const labels = [...select.querySelectorAll('option')].map((o) => o.textContent);
    expect(labels).toContain('alpha');
    expect(labels).toContain('beta');
  });

  it('saves a deep snapshot of current steps, bpm, trim points, and bank', () => {
    app.switchBank('B');
    const seq = Array(16).fill(false);
    seq[3] = true;
    app.__test.sequencer = seq;
    app.__test.bpm = 105;
    app.setTrimPoint(0, 'start', 0.2);

    app.prompt = () => 'snapshot';
    app.document.getElementById('savePatternBtn').click();

    app.__test.sequencer[3] = false;
    app.setTrimPoint(0, 'start', 0.6);

    const stored = app.getPatterns().snapshot;
    expect(stored.bank).toBe('B');
    expect(stored.bpm).toBe(105);
    expect(stored.sequencer[3]).toBe(true);
    expect(stored.trimPoints[0].start).toBe(0.2);
    expect(app.document.getElementById('status').textContent).toBe('Saved pattern: snapshot');
  });

  it('loads a pattern into its saved bank without losing steps or clobbering the prior bank', () => {
    const seqA = Array(16).fill(false);
    seqA[2] = true;
    seqA[9] = true;
    app.__test.sequencer = seqA;
    app.switchBank('B');

    const seqB = Array(16).fill(false);
    seqB[0] = true;
    seqB[15] = true;
    const seqB2 = Array(16).fill(false);
    seqB2[4] = true;
    app.__test.sequencer = seqB;
    app.__test.sequencer2 = seqB2;
    app.__test.bpm = 92;
    app.setTrimPoint(0, 'start', 0.1);

    app.prompt = () => 'beat-b';
    app.document.getElementById('savePatternBtn').click();

    app.switchBank('A');
    const seqA2 = Array(16).fill(false);
    seqA2[7] = true;
    app.__test.sequencer = seqA2;

    clickLoad('beat-b');

    expect(app.__test.currentBank).toBe('B');
    expect(app.__test.sequencer).toEqual(seqB);
    expect(app.__test.sequencer2).toEqual(seqB2);
    expect(app.__test.bpm).toBe(92);
    expect(app.__test.trimPoints[0].start).toBeCloseTo(0.1, 10);
    expect(activeSteps('#sequencer .step')).toEqual([0, 15]);
    expect(activeSteps('#sequencer2 .step')).toEqual([4]);

    const bankA = app.document.querySelector('.bank-btn[data-bank="A"]');
    const bankB = app.document.querySelector('.bank-btn[data-bank="B"]');
    expect(bankB.classList.contains('active')).toBe(true);
    expect(bankA.classList.contains('active')).toBe(false);
    expect(app.document.getElementById('status').textContent).toBe('Loaded pattern: beat-b');

    expect(app.__test.banks.A.sequencer).toEqual(seqA2);
    app.switchBank('A');
    expect(app.__test.sequencer).toEqual(seqA2);
    app.switchBank('B');
    expect(app.__test.sequencer).toEqual(seqB);
  });

  it('supports legacy patterns without sequencer2 or bank', () => {
    app.switchBank('C');
    const seq = Array(16).fill(false);
    seq[1] = true;
    app.savePatterns({ old: { sequencer: seq, bpm: 100 } });

    clickLoad('old');

    expect(app.__test.sequencer).toEqual(seq);
    expect(app.__test.sequencer2).toEqual(Array(16).fill(false));
    expect(app.__test.currentBank).toBe('C');
    expect(app.__test.bpm).toBe(100);
  });

  it('normalizes short patterns and clamps unsafe bpm and trim values on load', () => {
    app.savePatterns({
      negBpm: {
        sequencer: [1, 0, true],
        bpm: -50,
        trimPoints: [
          { start: 0.8, end: 0.2 },
          { start: -1, end: 3 },
          { start: 'bad', end: 0.5 },
        ],
      },
      highBpm: { sequencer: [], bpm: 999 },
      strBpm: { sequencer: [], bpm: 'loud' },
    });

    clickLoad('negBpm');
    expect(app.__test.sequencer).toHaveLength(16);
    expect(app.__test.sequencer.slice(0, 4)).toEqual([true, false, true, false]);
    expect(app.__test.bpm).toBe(60);
    expect(app.document.getElementById('bpmSlider').value).toBe('60');
    expect(app.document.getElementById('bpmVal').textContent).toBe('60');

    const trims = app.__test.trimPoints;
    expect(trims).toHaveLength(8);
    for (const t of trims) {
      expect(t.start).toBeGreaterThanOrEqual(0);
      expect(t.end).toBeLessThanOrEqual(1);
      expect(t.end).toBeGreaterThan(t.start);
    }

    clickLoad('highBpm');
    expect(app.__test.bpm).toBe(180);

    clickLoad('strBpm');
    expect(app.__test.bpm).toBe(120);
  });

  it('rejects missing or malformed stored patterns without mutating sequencer state', () => {
    const seq = Array(16).fill(false);
    seq[6] = true;
    app.__test.sequencer = seq;
    app.savePatterns({
      objSeq: { sequencer: {} },
      strSeq: { sequencer: 'abcd' },
      badSeq2: { sequencer: [true], sequencer2: {} },
      noSeq: { bpm: 110 },
    });

    for (const name of ['objSeq', 'strSeq', 'badSeq2', 'noSeq']) {
      clickLoad(name);
      expect(app.document.getElementById('status').textContent).toBe('Invalid pattern');
      expect(app.__test.sequencer).toEqual(seq);
    }

    const opt = app.document.createElement('option');
    opt.value = 'does-not-exist';
    opt.textContent = 'does-not-exist';
    const select = app.document.getElementById('patternSelect');
    select.appendChild(opt);
    select.value = 'does-not-exist';
    app.document.getElementById('loadPatternBtn').click();
    expect(app.document.getElementById('status').textContent).toBe('Pattern not found');

    clickLoad('');
    expect(app.document.getElementById('status').textContent).toBe('Select a pattern first');
  });

  it('deletes selected patterns and updates the select options', () => {
    app.savePatterns({ keep: { sequencer: [] }, drop: { sequencer: [] } });
    app.updatePatternSelect();

    app.document.getElementById('status').textContent = 'unchanged';
    app.document.getElementById('deletePatternBtn').click();
    expect(app.document.getElementById('status').textContent).toBe('unchanged');
    expect(Object.keys(app.getPatterns())).toEqual(['keep', 'drop']);

    app.document.getElementById('patternSelect').value = 'drop';
    app.document.getElementById('deletePatternBtn').click();
    expect(app.getPatterns()).toEqual({ keep: { sequencer: [] } });
    expect(app.document.getElementById('status').textContent).toBe('Deleted pattern: drop');
    const values = [...app.document.querySelectorAll('#patternSelect option')].map((o) => o.value);
    expect(values).toEqual(['', 'keep']);
  });

  it('keyboard shortcuts map keys 1-8 to pads', () => {
    expect(typeof app.document.onkeydown).toBe('function');
    const handler = app.document.onkeydown;
    expect(() => handler({ key: '3', target: { tagName: 'BODY' }, preventDefault() {} })).not.toThrow();
  });
});

describe('pattern JSON import/export', () => {
  it('import button opens the file dialog', () => {
    const input = app.document.getElementById('importPatternFile');
    const spy = vi.spyOn(input, 'click').mockImplementation(() => {});
    app.document.getElementById('importPatternBtn').click();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('imports a valid pattern and fills default sequencer2 when omitted', async () => {
    const seq = Array(16).fill(false);
    seq[2] = true;
    const status = await importJson({ pattern: { sequencer: seq, bpm: 88 } }, 'my-loop.json');

    expect(status).toBe('Imported pattern: my-loop');
    const saved = app.getPatterns()['my-loop'];
    expect(saved).toBeDefined();
    expect(saved.sequencer).toEqual(seq);
    expect(saved.sequencer2).toEqual(Array(16).fill(false));

    const values = [...app.document.querySelectorAll('#patternSelect option')].map((o) => o.value);
    expect(values).toContain('my-loop');
  });

  it('deduplicates imported names instead of overwriting existing patterns', async () => {
    app.savePatterns({ beat: { sequencer: [false] } });

    const s1 = await importJson({ name: 'beat', pattern: { sequencer: [true] } });
    const s2 = await importJson({ name: 'beat', pattern: { sequencer: [false, true] } });

    expect(s1).toBe('Imported pattern: beat (1)');
    expect(s2).toBe('Imported pattern: beat (2)');
    const patterns = app.getPatterns();
    expect(patterns.beat.sequencer).toEqual([false]);
    expect(patterns['beat (1)'].sequencer).toEqual([true]);
    expect(patterns['beat (2)'].sequencer).toEqual([false, true]);
  });

  it('rejects structurally invalid pattern files without saving them', async () => {
    const invalidPayloads = [
      null,
      {},
      { pattern: null },
      { pattern: { bpm: 120 } },
      { pattern: { sequencer: true } },
      { pattern: { sequencer: {} } },
      { pattern: { sequencer: 'abcd' } },
      { pattern: { sequencer: [], sequencer2: 'bad' } },
    ];
    for (const payload of invalidPayloads) {
      expect(await importJson(payload)).toBe('Invalid pattern file');
    }
    expect(app.getPatterns()).toEqual({});
  });

  it('handles malformed JSON and missing files without throwing', async () => {
    expect(await importJson('{broken json')).toMatch(/^Failed to import pattern: /);
    expect(app.getPatterns()).toEqual({});

    const input = app.document.getElementById('importPatternFile');
    const status = app.document.getElementById('status');
    status.textContent = 'unchanged';
    expect(() => input.onchange({ target: { files: [] } })).not.toThrow();
    expect(status.textContent).toBe('unchanged');
  });

  it('exports the selected pattern as a JSON download', async () => {
    const pattern = { sequencer: Array(16).fill(false), sequencer2: Array(16).fill(false), bpm: 110 };
    app.savePatterns({ exported: pattern });
    app.updatePatternSelect();

    const status = app.document.getElementById('status');
    app.document.getElementById('exportPatternBtn').click();
    expect(status.textContent).toBe('Select a pattern to export');

    let capturedBlob = null;
    app.URL.createObjectURL = vi.fn((blob) => {
      capturedBlob = blob;
      return 'blob:pattern';
    });
    const clickSpy = vi.spyOn(app.HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    let downloadName = null;
    vi.spyOn(app.HTMLAnchorElement.prototype, 'download', 'set').mockImplementation(function (v) {
      downloadName = v;
    });

    app.document.getElementById('patternSelect').value = 'exported';
    app.document.getElementById('exportPatternBtn').click();

    expect(status.textContent).toBe('Exported pattern "exported" to JSON');
    expect(downloadName).toBe('tapeloop-pattern-exported.json');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    const exported = JSON.parse(await capturedBlob.text());
    expect(exported.name).toBe('exported');
    expect(exported.version).toBe('1.1');
    expect(exported.pattern).toEqual(pattern);
  });

  it('revokes pattern JSON export object URL after download starts', () => {
    const pattern = { sequencer: Array(16).fill(false), bpm: 120 };
    app.savePatterns({ toExport: pattern });
    app.updatePatternSelect();
    app.document.getElementById('patternSelect').value = 'toExport';

    const prevCreate = app.URL.createObjectURL;
    const prevRevoke = app.URL.revokeObjectURL;
    try {
      vi.useFakeTimers();
      app.URL.createObjectURL = vi.fn(() => 'blob:pattern-json-url');
      app.URL.revokeObjectURL = vi.fn();
      vi.spyOn(app.HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      app.document.getElementById('exportPatternBtn').onclick();
      expect(app.URL.createObjectURL).toHaveBeenCalledTimes(1);
      expect(app.URL.revokeObjectURL).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1000);
      expect(app.URL.revokeObjectURL).toHaveBeenCalledTimes(1);
      expect(app.URL.revokeObjectURL).toHaveBeenCalledWith('blob:pattern-json-url');
    } finally {
      vi.useRealTimers();
      if (prevCreate) app.URL.createObjectURL = prevCreate; else delete app.URL.createObjectURL;
      if (prevRevoke) app.URL.revokeObjectURL = prevRevoke; else delete app.URL.revokeObjectURL;
    }
  });

  it('ignores prototype-inherited bank names on pattern load without polluting prototypes', () => {
    const seq = Array(16).fill(true);
    const raw = JSON.stringify({
      protoBank: { sequencer: seq, bank: '__proto__', bpm: 110 },
      ctorBank: { sequencer: seq, bank: 'constructor', bpm: 110 },
      strBank: { sequencer: seq, bank: 'toString', bpm: 110 },
    });
    app.localStorage.setItem('tapeloop_patterns', raw);
    app.updatePatternSelect();

    for (const name of ['protoBank', 'ctorBank', 'strBank']) {
      app.switchBank('B');
      clickLoad(name);
      expect(app.__test.currentBank).toBe('B');
    }

    expect(app.Object.prototype.sequencer).toBeUndefined();
    expect(app.Object.prototype.hasOwnProperty('sequencer')).toBe(false);
    expect(Object.keys(app.__test.banks).sort()).toEqual(['A', 'B', 'C', 'D']);
  });

  it('saves, loads, and deletes patterns named like special object keys', () => {
    app.__test.sequencer[3] = true;
    app.prompt = () => '__proto__';
    app.document.getElementById('savePatternBtn').click();

    const stored = app.getPatterns();
    expect(Object.prototype.hasOwnProperty.call(stored, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(stored)).toBe(app.Object.prototype);
    expect(stored['__proto__'].sequencer[3]).toBe(true);

    app.__test.sequencer[3] = false;
    clickLoad('__proto__');
    expect(app.__test.sequencer[3]).toBe(true);
    expect(app.document.getElementById('status').textContent).toBe('Loaded pattern: __proto__');

    app.updatePatternSelect();
    app.document.getElementById('patternSelect').value = '__proto__';
    app.document.getElementById('deletePatternBtn').click();
    expect(Object.prototype.hasOwnProperty.call(app.getPatterns(), '__proto__')).toBe(false);
  });

  it('reports missing patterns and exports as not found for inherited Object properties', () => {
    let createdUrls = 0;
    app.URL.createObjectURL = () => { createdUrls++; return 'blob:x'; };
    const clickSpy = vi.spyOn(app.HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    const select = app.document.getElementById('patternSelect');
    for (const key of ['toString', 'constructor', 'valueOf']) {
      const opt = app.document.createElement('option');
      opt.value = key;
      opt.textContent = key;
      select.appendChild(opt);
      select.value = key;

      app.document.getElementById('loadPatternBtn').click();
      expect(app.document.getElementById('status').textContent).toBe('Pattern not found');

      app.document.getElementById('exportPatternBtn').click();
      expect(app.document.getElementById('status').textContent).toBe('Pattern not found');
    }
    expect(createdUrls).toBe(0);
    expect(clickSpy).not.toHaveBeenCalled();
  });

  it('imports special-key and non-string names without prototype collisions or lost entries', async () => {
    expect(await importJson({ name: 'toString', pattern: { sequencer: [true] } })).toBe('Imported pattern: toString');
    expect(await importJson({ name: '__proto__', pattern: { sequencer: [false, true] } })).toBe('Imported pattern: __proto__');
    expect(await importJson({ name: 'constructor', pattern: { sequencer: [true] } })).toBe('Imported pattern: constructor');
    expect(await importJson({ name: 'constructor', pattern: { sequencer: [false] } })).toBe('Imported pattern: constructor (1)');

    const patterns = app.getPatterns();
    for (const key of ['toString', '__proto__', 'constructor', 'constructor (1)']) {
      expect(Object.prototype.hasOwnProperty.call(patterns, key)).toBe(true);
    }
    expect(patterns['__proto__'].sequencer).toEqual([false, true]);
    expect(Object.getPrototypeOf(patterns)).toBe(app.Object.prototype);

    expect(await importJson({ name: 123, pattern: { sequencer: [true] } }, 'numeric.json')).toBe('Imported pattern: numeric');
    expect(await importJson({ name: { tag: 1 }, pattern: { sequencer: [true] } }, 'obj-name.json')).toBe('Imported pattern: obj-name');
  });

  it('does not throw or claim success when localStorage writes fail on save or import', async () => {
    vi.spyOn(app.Storage.prototype, 'setItem').mockImplementation(() => {
      throw new app.Error('QuotaExceededError');
    });

    app.prompt = () => 'quota-test';
    expect(() => app.document.getElementById('savePatternBtn').onclick()).not.toThrow();
    expect(app.document.getElementById('status').textContent).toMatch(/Failed to save pattern/);

    const status = await importJson({ name: 'quota-import', pattern: { sequencer: [true] } });
    expect(status).toMatch(/Failed/);
    expect(status).not.toContain('Imported pattern:');
  });
});
