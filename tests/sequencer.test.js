import { describe, it, expect, beforeEach, vi } from 'vitest';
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

function runSteps(n) {
  for (let i = 0; i < n; i++) {
    app.__test.nextNoteTime = ctx.currentTime;
    app.schedule();
  }
}

function startedSources() {
  return ctx.sources.filter((s) => s.startCalls.length > 0);
}

function loadPadSamples() {
  app.__test.samples[0] = fakeBuffer(1, 88200, 44100, () => 0.5);
  app.__test.samples[1] = fakeBuffer(1, 88200, 44100, () => -0.5);
}

describe('pad triggering and effects', () => {
  it('reports empty pads without creating buffer sources', () => {
    app.triggerPad(3);
    expect(ctx.sources).toHaveLength(0);
    expect(app.document.getElementById('status').textContent).toBe('Pad 4 empty — double-click to load');
  });

  it('plays a loaded sample using trim offsets and durations', () => {
    loadPadSamples();
    app.setTrimPoint(0, 'start', 0.25);
    app.setTrimPoint(0, 'end', 0.75);

    app.triggerPad(0);

    expect(ctx.sources).toHaveLength(1);
    const src = ctx.sources[0];
    expect(src.buffer).toBe(app.__test.samples[0]);
    expect(src.startCalls).toEqual([[0, 0.5, 1]]);
    expect(app.document.querySelectorAll('.pad')[0].classList.contains('active')).toBe(true);
  });

  it('builds the effects chain and runs bitcrusher quantization when enabled', () => {
    loadPadSamples();
    app.document.getElementById('crush').value = '100';
    app.document.getElementById('chorusRate').value = '50';
    app.document.getElementById('flangerRate').value = '50';
    app.document.getElementById('reverbSize').value = '50';
    app.document.getElementById('delayTime').value = '50';

    app.triggerPad(0);

    expect(ctx.oscillators).toHaveLength(2);
    expect(ctx.oscillators.every((o) => o.startCalls.length === 1)).toBe(true);
    expect(ctx.processors).toHaveLength(1);
    const crusher = ctx.processors[0];
    expect(crusher.bufferSize).toBe(4096);
    expect(typeof crusher.onaudioprocess).toBe('function');

    const input = new Float32Array(4096);
    const output = new Float32Array(4096);
    [0.1, 0.13, 0.2, -0.1, -0.13, -0.2, 0.6, -0.6].forEach((v, i) => { input[i] = v; });
    crusher.onaudioprocess({
      inputBuffer: { getChannelData: () => input },
      outputBuffer: { getChannelData: () => output },
    });
    expect([...output.slice(0, 8)]).toEqual([0, 0.25, 0.25, 0, -0.25, -0.25, 0.5, -0.5]);
  });

  it('bypasses bitcrusher node creation when crush is zero', () => {
    loadPadSamples();
    app.document.getElementById('crush').value = '0';
    app.triggerPad(0);
    expect(ctx.processors).toHaveLength(0);
    expect(ctx.sources).toHaveLength(1);
  });

  it('stops LFOs and disconnects bitcrusher and effect chain after pad playback ends', () => {
    vi.useFakeTimers();
    try {
      loadPadSamples();
      app.document.getElementById('crush').value = '100';
      app.document.getElementById('chorusRate').value = '50';
      app.document.getElementById('flangerRate').value = '50';

      app.triggerPad(0);
      app.triggerPad(0);

      expect(ctx.oscillators).toHaveLength(4);
      expect(ctx.processors).toHaveLength(2);
      ctx.oscillators.forEach((o) => vi.spyOn(o, 'disconnect'));
      ctx.processors.forEach((p) => vi.spyOn(p, 'disconnect'));

      ctx.sources.forEach((s) => {
        expect(typeof s.onended).toBe('function');
        s.onended();
      });
      vi.advanceTimersByTime(14999);

      expect(ctx.oscillators.every((o) => o.stopCalls.length === 0)).toBe(true);

      vi.advanceTimersByTime(1);

      ctx.oscillators.forEach((o) => {
        expect(o.stopCalls).toHaveLength(1);
        expect(o.disconnect).toHaveBeenCalledTimes(1);
      });
      ctx.processors.forEach((p) => {
        expect(p.disconnect).toHaveBeenCalledTimes(1);
        expect(p.onaudioprocess).toBeNull();
      });

      ctx.sources.forEach((s) => s.onended());
      vi.advanceTimersByTime(20000);
      ctx.oscillators.forEach((o) => expect(o.stopCalls).toHaveLength(1));
    } finally {
      vi.useRealTimers();
    }
  });

  it('disconnects non-crush effect chain output after scheduled pad ends', () => {
    vi.useFakeTimers();
    try {
      loadPadSamples();
      app.document.getElementById('crush').value = '0';
      app.document.getElementById('chorusRate').value = '50';
      app.document.getElementById('delayTime').value = '40';

      const disconnectSpy = vi.spyOn(Object.getPrototypeOf(ctx.destination), 'disconnect');
      app.playScheduledPad(0, 0);

      expect(ctx.processors).toHaveLength(0);
      expect(ctx.oscillators).toHaveLength(1);
      disconnectSpy.mockClear();

      ctx.sources[0].onended();
      vi.advanceTimersByTime(15000);

      expect(ctx.oscillators[0].stopCalls).toHaveLength(1);
      expect(disconnectSpy).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('sequencer mute and solo scheduling', () => {
  it('schedules active steps on tracks 1 and 2 to pads 0 and 1', () => {
    loadPadSamples();
    app.__test.bpm = 120;
    app.__test.sequencer[0] = true;
    app.__test.sequencer2[0] = true;
    app.__test.currentStep = 0;

    runSteps(1);

    const sources = startedSources();
    expect(sources).toHaveLength(2);
    expect(sources[0].buffer).toBe(app.__test.samples[0]);
    expect(sources[1].buffer).toBe(app.__test.samples[1]);
    expect(app.__test.currentStep).toBe(1);
  });

  it('applies mute and solo combinations to scheduled playback', () => {
    loadPadSamples();
    app.__test.bpm = 120;
    app.__test.sequencer.fill(true);
    app.__test.sequencer2.fill(true);

    const cases = [
      { mute1: false, mute2: false, solo1: false, solo2: false, pads: [0, 1] },
      { mute1: true, mute2: false, solo1: false, solo2: false, pads: [1] },
      { mute1: false, mute2: true, solo1: false, solo2: false, pads: [0] },
      { mute1: false, mute2: false, solo1: true, solo2: false, pads: [0] },
      { mute1: false, mute2: false, solo1: false, solo2: true, pads: [1] },
      { mute1: true, mute2: true, solo1: true, solo2: false, pads: [0] },
    ];

    for (const c of cases) {
      app.__test.track1Mute = c.mute1;
      app.__test.track2Mute = c.mute2;
      app.__test.track1Solo = c.solo1;
      app.__test.track2Solo = c.solo2;
      app.__test.currentStep = 0;
      ctx.sources.length = 0;

      runSteps(1);

      const buffers = startedSources().map((s) => s.buffer);
      const expected = c.pads.map((p) => app.__test.samples[p]);
      expect(buffers).toEqual(expected);
    }
  });

  it('mute and solo buttons update state and active styling', () => {
    const mute1 = app.document.getElementById('mute1');
    const solo2 = app.document.getElementById('solo2');

    mute1.click();
    solo2.click();
    expect(app.__test.track1Mute).toBe(true);
    expect(app.__test.track2Solo).toBe(true);
    expect(mute1.classList.contains('active')).toBe(true);
    expect(solo2.classList.contains('active')).toBe(true);

    mute1.click();
    solo2.click();
    expect(mute1.classList.contains('active')).toBe(false);
    expect(solo2.classList.contains('active')).toBe(false);
  });

  it('uses a safe tempo even if bpm state becomes non-positive', () => {
    loadPadSamples();
    app.__test.sequencer.fill(true);
    app.__test.currentStep = 0;
    app.__test.bpm = -10;

    runSteps(1);

    expect(startedSources().length).toBeGreaterThanOrEqual(1);
  });
});

describe('song mode and song chains', () => {
  it('advances one bank per completed bar and does not re-advance on idle frames', () => {
    loadPadSamples();
    app.switchBank('A');
    app.__test.bpm = 120;
    app.toggleSongMode();
    app.addToSong();
    app.switchBank('B');
    app.addToSong();
    app.switchBank('C');
    app.addToSong();
    app.switchBank('A');
    app.__test.songChain = ['A', 'B', 'C'];
    app.__test.currentSongStep = 0;
    app.__test.currentStep = 0;

    expect(app.document.getElementById('song-section').style.display).toBe('flex');

    runSteps(15);
    expect(app.__test.currentStep).toBe(15);
    expect(app.__test.currentBank).toBe('A');
    expect(app.__test.currentSongStep).toBe(0);

    runSteps(1);
    expect(app.__test.currentStep).toBe(0);
    expect(app.__test.currentBank).toBe('B');
    expect(app.__test.currentSongStep).toBe(1);

    for (let i = 0; i < 4; i++) {
      app.__test.nextNoteTime = ctx.currentTime + 0.2;
      app.schedule();
      expect(app.__test.currentBank).toBe('B');
      expect(app.__test.currentSongStep).toBe(1);
    }

    app.__test.banks.B.sequencer[0] = true;
    app.__test.sequencer[0] = true;
    ctx.sources.length = 0;
    runSteps(1);
    expect(startedSources().map((s) => s.buffer)).toEqual([app.__test.samples[0]]);
    expect(app.__test.currentStep).toBe(1);

    runSteps(15);
    expect(app.__test.currentBank).toBe('C');
    expect(app.__test.currentSongStep).toBe(2);
    expect(app.__test.currentStep).toBe(0);

    runSteps(16);
    expect(app.__test.currentBank).toBe('A');
    expect(app.__test.currentSongStep).toBe(0);
  });

  it('handles single-bank and empty chains without leaving valid banks', () => {
    app.switchBank('B');
    app.toggleSongMode();
    app.__test.songChain = ['B'];
    app.__test.bpm = 120;
    app.__test.currentStep = 0;

    runSteps(32);
    expect(app.__test.currentBank).toBe('B');
    expect(app.__test.currentSongStep).toBe(0);

    app.__test.songChain = [];
    runSteps(16);
    expect(app.__test.currentBank).toBe('B');
  });

  it('resets to the first song bank and bar start when playback begins in song mode', () => {
    loadPadSamples();
    app.__test.banks.B.sequencer[0] = true;
    app.switchBank('A');
    app.__test.songChain = ['B', 'A'];
    app.toggleSongMode();
    app.__test.currentStep = 9;

    let rafId = 55;
    app.requestAnimationFrame = () => rafId;
    let cancelledId = null;
    app.cancelAnimationFrame = (id) => { cancelledId = id; };

    app.document.getElementById('playBtn').click();

    expect(app.__test.isPlaying).toBe(true);
    expect(app.document.getElementById('playBtn').textContent).toBe('⏹ STOP');
    expect(app.__test.currentBank).toBe('B');
    expect(app.__test.currentSongStep).toBe(0);
    expect(app.__test.currentStep).toBe(1);
    expect(startedSources().map((s) => s.buffer)).toEqual([app.__test.samples[0]]);

    app.document.getElementById('playBtn').click();

    expect(app.__test.isPlaying).toBe(false);
    expect(app.document.getElementById('playBtn').textContent).toBe('▶ PLAY');
    expect(cancelledId).toBe(rafId);
    expect(app.document.querySelectorAll('.step.current')).toHaveLength(0);
  });

  it('toggles song mode UI and exits song mode when picking a bank button', () => {
    const songBtn = app.document.getElementById('songModeBtn');
    songBtn.click();
    expect(app.__test.songMode).toBe(true);
    expect(songBtn.classList.contains('song-mode')).toBe(true);

    app.document.querySelector('.bank-btn[data-bank="D"]').click();
    expect(app.__test.songMode).toBe(false);
    expect(app.__test.currentBank).toBe('D');
    expect(songBtn.classList.contains('song-mode')).toBe(false);
    expect(app.document.getElementById('song-section').style.display).toBe('none');
  });

  it('switches bank when clicking a song step while stopped, but not while playing', () => {
    app.switchBank('A');
    app.addToSong();
    app.switchBank('B');
    app.addToSong();
    app.switchBank('A');

    const steps = app.document.querySelectorAll('#song-chain .song-step');
    expect(steps).toHaveLength(2);

    steps[1].click();
    expect(app.__test.currentBank).toBe('B');
    expect(app.__test.currentSongStep).toBe(1);

    steps[0].click();
    expect(app.__test.currentBank).toBe('A');
    expect(app.__test.currentSongStep).toBe(0);

    app.__test.isPlaying = true;
    steps[1].click();
    expect(app.__test.currentBank).toBe('A');
    app.__test.isPlaying = false;
  });

  it('removes steps via the remove badge without triggering the step click handler', () => {
    app.switchBank('A');
    app.addToSong();
    app.switchBank('B');
    app.addToSong();
    app.switchBank('C');
    app.addToSong();
    app.switchBank('A');

    const removeBadge = app.document.querySelectorAll('#song-chain .song-step')[2].querySelector('.remove');
    removeBadge.click();

    expect(app.__test.songChain).toEqual(['A', 'B']);
    expect(app.__test.currentBank).toBe('A');
  });

  it('keeps currentSongStep aligned when removing earlier, current, or last steps', () => {
    app.__test.songChain = ['A', 'B', 'C', 'D'];
    app.__test.currentSongStep = 2;
    app.removeFromSong(0);
    expect(app.__test.songChain).toEqual(['B', 'C', 'D']);
    expect(app.__test.currentSongStep).toBe(1);

    app.__test.songChain = ['A', 'B', 'C'];
    app.__test.currentSongStep = 1;
    app.removeFromSong(1);
    expect(app.__test.songChain).toEqual(['A', 'C']);
    expect(app.__test.currentSongStep).toBe(0);
    expect(app.__test.songChain[(app.__test.currentSongStep + 1) % app.__test.songChain.length]).toBe('C');

    app.__test.songChain = ['A', 'B'];
    app.__test.currentSongStep = 1;
    app.removeFromSong(1);
    expect(app.__test.songChain).toEqual(['A']);
    expect(app.__test.currentSongStep).toBe(0);

    app.removeFromSong(0);
    expect(app.__test.songChain).toEqual([]);
    expect(app.__test.currentSongStep).toBe(0);
  });

  it('ignores invalid removal indices and invalid bank names, and clears the chain', () => {
    app.__test.songChain = ['A', 'B'];
    app.__test.currentSongStep = 0;
    app.removeFromSong(-1);
    app.removeFromSong(2);
    app.removeFromSong(0.5);
    expect(app.__test.songChain).toEqual(['A', 'B']);

    app.switchBank('B');
    app.switchBank('Z');
    expect(app.__test.currentBank).toBe('B');

    app.clearSong();
    expect(app.__test.songChain).toEqual([]);
    expect(app.__test.currentSongStep).toBe(0);
    expect(app.document.querySelectorAll('#song-chain .song-step')).toHaveLength(0);
    expect(app.document.getElementById('status').textContent).toBe('Song chain cleared');
  });
});

describe('song persistence', () => {
  it('handles corrupt and non-object song storage safely', () => {
    expect(app.getSongs()).toEqual({});
    app.localStorage.setItem('tapeloop_songs', '{bad');
    expect(app.getSongs()).toEqual({});
    for (const raw of ['null', '[]', '"x"', '5']) {
      app.localStorage.setItem('tapeloop_songs', raw);
      expect(app.getSongs()).toEqual({});
    }
  });

  it('saves named songs and populates the song selector unless prompt is cancelled', () => {
    app.switchBank('C');
    app.__test.bpm = 135;
    app.addToSong();

    app.prompt = () => null;
    app.document.getElementById('saveSongBtn').click();
    expect(app.getSongs()).toEqual({});

    app.prompt = () => 'set1';
    app.document.getElementById('saveSongBtn').click();
    expect(app.getSongs()).toEqual({ set1: { chain: ['C'], bpm: 135 } });
    expect(app.document.getElementById('status').textContent).toBe('Saved song: set1');
    const values = [...app.document.querySelectorAll('#songSelect option')].map((o) => o.value);
    expect(values).toContain('set1');
  });

  it('loads saved songs into state and reports missing or invalid entries', () => {
    app.switchBank('D');
    app.__test.bpm = 130;
    app.__test.songChain = ['D', 'A'];
    app.saveSongs({ mySong: { chain: ['D', 'A'], bpm: 130 } });
    app.updateSongSelect();

    app.switchBank('B');
    app.__test.songChain = ['B'];
    app.__test.bpm = 90;
    app.__test.currentStep = 7;

    const select = app.document.getElementById('songSelect');
    select.value = '';
    app.document.getElementById('loadSongBtn').click();
    expect(app.document.getElementById('status').textContent).toBe('Select a song first');

    select.value = 'mySong';
    app.document.getElementById('loadSongBtn').click();
    expect(app.__test.songChain).toEqual(['D', 'A']);
    expect(app.__test.bpm).toBe(130);
    expect(app.__test.currentBank).toBe('D');
    expect(app.__test.currentSongStep).toBe(0);
    expect(app.__test.currentStep).toBe(0);
    expect(app.document.getElementById('bpmSlider').value).toBe('130');
    expect(app.document.getElementById('status').textContent).toBe('Loaded song: mySong');

    const ghost = app.document.createElement('option');
    ghost.value = 'ghost';
    select.appendChild(ghost);
    select.value = 'ghost';
    app.document.getElementById('loadSongBtn').click();
    expect(app.document.getElementById('status').textContent).toBe('Song not found');

    app.saveSongs({
      broken: { bpm: 100 },
      partial: { chain: ['A', 'BOGUS', 'C'], bpm: -20 },
    });
    app.updateSongSelect();

    select.value = 'broken';
    app.document.getElementById('loadSongBtn').click();
    expect(app.document.getElementById('status').textContent).toBe('Invalid song');
    expect(app.__test.songChain).toEqual(['D', 'A']);

    select.value = 'partial';
    app.document.getElementById('loadSongBtn').click();
    expect(app.__test.songChain).toEqual(['A', 'C']);
    expect(app.__test.bpm).toBe(60);
    expect(app.__test.currentBank).toBe('A');
    expect(app.document.getElementById('status').textContent).toBe('Loaded song: partial');
  });

  it('round-trips songs named __proto__ and treats inherited keys as missing', () => {
    app.__test.songChain = ['A', 'B'];
    app.__test.bpm = 125;
    app.prompt = () => '__proto__';
    app.document.getElementById('saveSongBtn').click();

    const songs = app.getSongs();
    expect(Object.prototype.hasOwnProperty.call(songs, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(songs)).toBe(app.Object.prototype);
    expect(songs['__proto__'].chain).toEqual(['A', 'B']);

    app.updateSongSelect();
    const select = app.document.getElementById('songSelect');
    select.value = '__proto__';
    app.__test.songChain = [];
    app.document.getElementById('loadSongBtn').click();
    expect(app.__test.songChain).toEqual(['A', 'B']);

    const ghost = app.document.createElement('option');
    ghost.value = 'toString';
    select.appendChild(ghost);
    select.value = 'toString';
    app.document.getElementById('loadSongBtn').click();
    expect(app.document.getElementById('status').textContent).toBe('Song not found');
  });
});
