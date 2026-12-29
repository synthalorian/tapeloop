import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { freshBoot, fakeBuffer } from './setup.js';

let app;
beforeEach(() => {
  app = freshBoot();
  app.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MIDI map', () => {
  it('default map assigns notes 36-43 to pads 0-7', () => {
    const map = app.getDefaultMidiMap();
    expect(Object.keys(map)).toHaveLength(8);
    for (let i = 0; i < 8; i++) {
      expect(map[String(36 + i)]).toBe(i);
    }
  });

  it('falls back to defaults when storage is empty', () => {
    app.loadMidiMap();
    expect(app.__test.midiMap).toEqual(app.getDefaultMidiMap());
    app.updateMidiDisplay();
    const pads = app.document.querySelectorAll('.pad');
    expect(pads[0].querySelector('.midi-note').textContent).toBe('MIDI:36');
    expect(pads[7].querySelector('.midi-note').textContent).toBe('MIDI:43');
  });

  it('round-trips a custom map through localStorage', () => {
    app.loadMidiMap();
    const custom = { 60: 3, 61: 4 };
    app.localStorage.setItem('tapeloop_midi_map', JSON.stringify(custom));
    app.loadMidiMap();
    expect(app.__test.midiMap).toEqual(custom);
    app.saveMidiMap();
    const stored = JSON.parse(app.localStorage.getItem('tapeloop_midi_map'));
    expect(stored).toEqual(custom);
  });

  it('recovers to defaults on corrupt JSON', () => {
    app.localStorage.setItem('tapeloop_midi_map', '{not valid json!!!');
    app.loadMidiMap();
    expect(app.__test.midiMap).toEqual(app.getDefaultMidiMap());
  });

  it.each(['null', '[]', '"notes"', '42', 'true'])(
    'falls back to defaults when stored JSON is not an object (%s)',
    (raw) => {
      app.localStorage.setItem('tapeloop_midi_map', raw);
      expect(() => {
        app.loadMidiMap();
        app.updateMidiDisplay();
      }).not.toThrow();
      expect(app.__test.midiMap).toEqual(app.getDefaultMidiMap());
      const pad0Note = app.document.querySelectorAll('.pad')[0].querySelector('.midi-note');
      expect(pad0Note.textContent).toBe('MIDI:36');
    }
  );

  it('updateMidiDisplay writes MIDI note labels onto pads', () => {
    app.localStorage.setItem('tapeloop_midi_map', JSON.stringify({ 36: 0, 37: 1 }));
    app.loadMidiMap();
    app.updateMidiDisplay();

    const pads = app.document.querySelectorAll('.pad');
    expect(pads.length).toBeGreaterThanOrEqual(8);
    const pad0Note = pads[0].querySelector('.midi-note');
    const pad1Note = pads[1].querySelector('.midi-note');
    const pad2Note = pads[2].querySelector('.midi-note');
    expect(pad0Note.textContent).toContain('36');
    expect(pad1Note.textContent).toContain('37');
    expect(pad2Note.textContent).toBe('');
  });
});

describe('MIDI messages, learn, CC, and device lifecycle', () => {
  function enableLearnButton() {
    const btn = app.document.getElementById('midiLearnBtn');
    btn.disabled = false;
    return btn;
  }

  it('flags unsupported Web MIDI on default jsdom boot', () => {
    const status = app.document.getElementById('midi-status');
    expect(status.textContent).toBe('MIDI: not supported in this browser');
    expect(status.className).toBe('error');
    expect(app.document.getElementById('midiLearnBtn').disabled).toBe(true);
  });

  it('triggers mapped pads on note-on and ignores note-off, velocity zero, and unmapped notes', () => {
    const ctx = app.__test.audioCtx;
    app.__test.samples[2] = fakeBuffer(1, 4410, 44100, () => 0.5);
    app.localStorage.setItem('tapeloop_midi_map', JSON.stringify({ 40: 2 }));
    app.loadMidiMap();

    app.onMidiMessage({ data: new Uint8Array([0x90, 40, 100]) });
    expect(ctx.sources).toHaveLength(1);
    expect(ctx.sources[0].buffer).toBe(app.__test.samples[2]);
    expect(ctx.sources[0].startCalls).toHaveLength(1);

    app.onMidiMessage({ data: [0x80, 40, 64] });
    app.onMidiMessage({ data: [0x90, 40, 0] });
    app.onMidiMessage({ data: [0x90, 99, 100] });
    expect(ctx.sources).toHaveLength(1);
  });

  it('learns a note onto the selected pad, saves it, and does not trigger the pad', () => {
    const ctx = app.__test.audioCtx;
    app.__test.samples[3] = fakeBuffer(1, 4410, 44100, () => 0.5);
    const pads = app.document.querySelectorAll('.pad');
    pads[3].click();
    expect(app.__test.selectedPad).toBe(3);

    const btn = enableLearnButton();
    btn.click();
    expect(app.__test.midiLearnMode).toBe(true);
    expect(btn.classList.contains('active-learn')).toBe(true);
    expect(app.document.getElementById('status').textContent).toBe('MIDI Learn: Play a note to assign to Pad 4...');

    const sourcesBeforeLearn = ctx.sources.length;
    app.onMidiMessage({ data: [0x90, 64, 120] });

    expect(app.__test.midiLearnMode).toBe(false);
    expect(btn.classList.contains('active-learn')).toBe(false);
    expect(app.__test.midiMap[64]).toBe(3);
    expect(JSON.parse(app.localStorage.getItem('tapeloop_midi_map'))).toMatchObject({ 64: 3 });
    expect(app.document.getElementById('status').textContent).toBe('MIDI Learn: Note 64 → Pad 4');
    expect(pads[3].querySelector('.midi-note').textContent).toContain('64');
    expect(ctx.sources).toHaveLength(sourcesBeforeLearn);

    app.onMidiMessage({ data: [0x90, 65, 120] });
    expect(app.__test.midiMap[65]).toBeUndefined();
  });

  it('cancels MIDI learn on repeat click or 10s timeout', () => {
    vi.useFakeTimers();
    try {
      const btn = enableLearnButton();
      btn.click();
      expect(app.__test.midiLearnMode).toBe(true);
      btn.click();
      expect(app.__test.midiLearnMode).toBe(false);
      expect(app.document.getElementById('status').textContent).toBe('MIDI Learn cancelled');

      vi.advanceTimersByTime(10001);
      expect(app.document.getElementById('status').textContent).toBe('MIDI Learn cancelled');

      btn.click();
      vi.advanceTimersByTime(10000);
      expect(app.__test.midiLearnMode).toBe(false);
      expect(btn.classList.contains('active-learn')).toBe(false);
      expect(app.document.getElementById('status').textContent).toBe('MIDI Learn timed out');
    } finally {
      vi.useRealTimers();
    }
  });

  it('maps CC74 to filter cutoff and CC71 to resonance', () => {
    const filter = app.document.getElementById('filter');
    const resonance = app.document.getElementById('resonance');

    app.handleMidiCC(74, 0);
    expect(filter.value).toBe('100');
    app.handleMidiCC(74, 127);
    expect(filter.value).toBe('5000');
    expect(app.document.getElementById('status').textContent).toBe('MIDI CC74: Filter cutoff 5000Hz');

    app.handleMidiCC(71, 127);
    expect(resonance.value).toBe('30');
    expect(app.document.getElementById('status').textContent).toBe('MIDI CC71: Resonance 30.0');
    app.handleMidiCC(71, 0);
    expect(resonance.value).toBe('0');
    expect(app.document.getElementById('status').textContent).toBe('MIDI CC71: Resonance 0.0');

    app.handleMidiCC(10, 64);
    expect(filter.value).toBe('5000');
    expect(resonance.value).toBe('0');

    app.onMidiMessage({ data: [0xB0, 74, 0] });
    expect(filter.value).toBe('100');
  });

  it('resets mapping to defaults only when confirmed', () => {
    app.localStorage.setItem('tapeloop_midi_map', JSON.stringify({ 60: 2 }));
    app.loadMidiMap();
    app.updateMidiDisplay();

    app.confirm = () => false;
    app.document.getElementById('midiResetBtn').click();
    expect(app.__test.midiMap).toEqual({ 60: 2 });

    app.confirm = () => true;
    app.document.getElementById('midiResetBtn').click();
    expect(app.__test.midiMap).toEqual(app.getDefaultMidiMap());
    expect(JSON.parse(app.localStorage.getItem('tapeloop_midi_map'))).toEqual(app.getDefaultMidiMap());
    expect(app.document.getElementById('status').textContent).toBe('MIDI mapping reset to defaults');
  });

  it('attaches to MIDI inputs and reacts to device state changes when supported', async () => {
    const inputA = { name: 'Keys A', onmidimessage: null };
    const inputB = { name: 'Keys B', onmidimessage: null };
    const fakeAccess = {
      inputs: new Map([[1, inputA], [2, inputB]]),
      onstatechange: null,
    };
    const requestMIDIAccess = vi.fn(() => Promise.resolve(fakeAccess));
    Object.defineProperty(app.navigator, 'requestMIDIAccess', { value: requestMIDIAccess, configurable: true });

    app.initMidi();
    const status = app.document.getElementById('midi-status');
    await vi.waitFor(() => {
      if (status.textContent !== 'MIDI: 2 device(s) connected') throw new Error('pending');
    });

    expect(requestMIDIAccess).toHaveBeenCalledWith({ sysex: false });
    expect(status.className).toBe('connected');
    expect(inputA.onmidimessage).toBe(app.onMidiMessage);
    expect(inputB.onmidimessage).toBe(app.onMidiMessage);

    const port = { type: 'input', state: 'connected', name: 'Pads', onmidimessage: null };
    fakeAccess.onstatechange({ port });
    expect(port.onmidimessage).toBe(app.onMidiMessage);
    expect(status.textContent).toBe('MIDI: Pads connected');

    port.state = 'disconnected';
    fakeAccess.onstatechange({ port });
    expect(status.textContent).toBe('MIDI: Pads disconnected');

    fakeAccess.onstatechange({ port: { type: 'output', state: 'connected', name: 'Out' } });
    expect(status.textContent).toBe('MIDI: Pads disconnected');
  });

  it('reports Web MIDI access rejection as an error status', async () => {
    Object.defineProperty(app.navigator, 'requestMIDIAccess', {
      value: () => Promise.reject(new Error('Permission denied')),
      configurable: true,
    });

    app.initMidi();
    const status = app.document.getElementById('midi-status');
    await vi.waitFor(() => {
      if (status.textContent !== 'MIDI: Permission denied') throw new Error('pending');
    });
    expect(status.className).toBe('error');
  });

  it('MIDI learn exits learn mode and syncs pad labels when storage write fails', () => {
    app.__test.midiMap = { 36: 0 };
    app.updateMidiDisplay();

    const pads = app.document.querySelectorAll('.pad');
    pads[3].click();
    const btn = enableLearnButton();
    btn.click();
    expect(app.__test.midiLearnMode).toBe(true);

    vi.spyOn(app.Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    expect(() => app.onMidiMessage({ data: [0x90, 64, 120] })).not.toThrow();

    expect(app.__test.midiLearnMode).toBe(false);
    expect(btn.classList.contains('active-learn')).toBe(false);
    expect(app.__test.midiMap[64]).toBe(3);
    expect(pads[3].querySelector('.midi-note').textContent).toContain('64');
    expect(app.document.getElementById('status').textContent).toContain('storage unavailable');

    app.onMidiMessage({ data: [0x90, 65, 120] });
    expect(app.__test.midiMap[65]).toBeUndefined();
  });

  it('MIDI reset refreshes pad labels and reports storage failure when write fails', () => {
    app.localStorage.setItem('tapeloop_midi_map', JSON.stringify({ 60: 2 }));
    app.loadMidiMap();
    app.updateMidiDisplay();

    const pads = app.document.querySelectorAll('.pad');
    expect(pads[2].querySelector('.midi-note').textContent).toContain('60');

    app.confirm = () => true;
    vi.spyOn(app.Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    const resetBtn = app.document.getElementById('midiResetBtn');
    expect(() => resetBtn.onclick()).not.toThrow();

    expect(app.__test.midiMap).toEqual(app.getDefaultMidiMap());
    expect(pads[0].querySelector('.midi-note').textContent).toBe('MIDI:36');
    expect(pads[2].querySelector('.midi-note').textContent).toBe('MIDI:38');
    expect(app.document.getElementById('status').textContent).toContain('storage unavailable');
  });
});
