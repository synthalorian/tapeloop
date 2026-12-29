import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { bootApp, fakeBuffer } from './setup.js';

let app;
beforeAll(() => { app = bootApp(); });
beforeEach(() => {
  app.__test.samples.fill(null);
  app.__test.sampleNames.fill('');
  app.__offlineContexts.length = 0;
  app.requestAnimationFrame = () => 1;
  app.document.getElementById('flangerRate').value = '0';
  app.document.getElementById('reverbSize').value = '0';
});
afterEach(() => {
  vi.restoreAllMocks();
  delete app.URL.createObjectURL;
});

async function blobToView(blob) {
  const ab = await blob.arrayBuffer();
  return new DataView(ab);
}

describe('audioBufferToWav', () => {
  it('writes a valid RIFF/WAVE/fmt/data header for mono', async () => {
    const buf = fakeBuffer(1, 100, 44100, () => 0);
    const blob = app.audioBufferToWav(buf);
    const v = await blobToView(blob);

    expect(String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3))).toBe('RIFF');
    expect(String.fromCharCode(v.getUint8(8), v.getUint8(9), v.getUint8(10), v.getUint8(11))).toBe('WAVE');
    expect(String.fromCharCode(v.getUint8(12), v.getUint8(13), v.getUint8(14), v.getUint8(15))).toBe('fmt ');
    expect(String.fromCharCode(v.getUint8(36), v.getUint8(37), v.getUint8(38), v.getUint8(39))).toBe('data');
    expect(v.getUint16(20, true)).toBe(1);      // PCM format
    expect(v.getUint16(22, true)).toBe(1);      // mono
    expect(v.getUint32(24, true)).toBe(44100);  // sample rate
    expect(v.getUint16(34, true)).toBe(16);     // bit depth
  });

  it('computes correct chunk sizes for stereo', async () => {
    const frames = 500;
    const buf = fakeBuffer(2, frames, 48000, () => 0);
    const v = await blobToView(app.audioBufferToWav(buf));

    const dataLen = frames * 2 * 2; // frames * ch * bytes
    expect(v.getUint32(40, true)).toBe(dataLen);
    expect(v.getUint32(4, true)).toBe(36 + dataLen);
    expect(v.byteLength).toBe(44 + dataLen);
    expect(v.getUint32(24, true)).toBe(48000);
    expect(v.getUint16(22, true)).toBe(2);
  });

  it('converts float samples to 16-bit PCM with correct polarity', async () => {
    const buf = fakeBuffer(1, 4, 44100, (i) => [0, 0.5, -1, 1][i]);
    const v = await blobToView(app.audioBufferToWav(buf));

    expect(v.getInt16(44, true)).toBe(0);
    expect(v.getInt16(46, true)).toBe(Math.trunc(0.5 * 0x7FFF));
    expect(v.getInt16(48, true)).toBe(-0x8000);
    expect(v.getInt16(50, true)).toBe(0x7FFF);
  });

  it('clips out-of-range samples instead of overflowing', async () => {
    const buf = fakeBuffer(1, 2, 44100, (i) => (i === 0 ? 1.7 : -2.3));
    const v = await blobToView(app.audioBufferToWav(buf));

    expect(v.getInt16(44, true)).toBe(0x7FFF);   // clamped to +1
    expect(v.getInt16(46, true)).toBe(-0x8000);  // clamped to -1
  });

  it('interleaves stereo channels L,R,L,R', async () => {
    const buf = fakeBuffer(2, 3, 44100, (i, c) => (c === 0 ? 0.25 : -0.25));
    const v = await blobToView(app.audioBufferToWav(buf));
    const l = Math.trunc(0.25 * 0x7FFF);
    const r = Math.trunc(-0.25 * 0x8000);

    for (let i = 0; i < 3; i++) {
      expect(v.getInt16(44 + i * 4, true)).toBe(l);      // left
      expect(v.getInt16(44 + i * 4 + 2, true)).toBe(r);  // right
    }
  });

  it('writes matching blockAlign and byteRate for stereo and 3-channel buffers', async () => {
    const stereo = await blobToView(app.audioBufferToWav(fakeBuffer(2, 10, 48000, () => 0)));
    expect(stereo.getUint16(32, true)).toBe(4);
    expect(stereo.getUint32(28, true)).toBe(48000 * 4);

    const threeCh = await blobToView(app.audioBufferToWav(fakeBuffer(3, 10, 22050, () => 0)));
    expect(threeCh.getUint16(22, true)).toBe(3);
    expect(threeCh.getUint16(32, true)).toBe(6);
    expect(threeCh.getUint32(28, true)).toBe(22050 * 6);
    expect(threeCh.getUint32(40, true)).toBe(60);
    expect(threeCh.byteLength).toBe(104);
  });

  it('encodes zero-length buffers with a header-only 44-byte output', async () => {
    const v = await blobToView(app.audioBufferToWav(fakeBuffer(2, 0, 44100, () => 0)));
    expect(v.byteLength).toBe(44);
    expect(v.getUint32(4, true)).toBe(36);
    expect(v.getUint32(40, true)).toBe(0);
  });

  it('interleaves three channels in channel order', async () => {
    const buf = fakeBuffer(3, 2, 44100, (i, c) => [0.25, -0.5, 1][c]);
    const v = await blobToView(app.audioBufferToWav(buf));
    const expected = [
      Math.trunc(0.25 * 0x7FFF), -0.5 * 0x8000, 0x7FFF,
      Math.trunc(0.25 * 0x7FFF), -0.5 * 0x8000, 0x7FFF,
    ];
    expected.forEach((val, idx) => {
      expect(v.getInt16(44 + idx * 2, true)).toBe(val);
    });
  });
});

describe('WAV downloads', () => {
  function captureDownloads() {
    const blobs = [];
    const anchors = [];
    app.URL.createObjectURL = vi.fn((blob) => {
      blobs.push(blob);
      return `blob:download-${blobs.length}`;
    });
    vi.spyOn(app.HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
      anchors.push(this);
    });
    return { blobs, anchors };
  }

  it('exportPadWav handles empty pads and exports loaded pads with status updates', async () => {
    const { blobs, anchors } = captureDownloads();

    app.exportPadWav(4);
    expect(app.document.getElementById('status').textContent).toBe('Pad 5 is empty');
    expect(blobs).toHaveLength(0);
    expect(anchors).toHaveLength(0);

    app.__test.samples[4] = fakeBuffer(2, 100, 48000, (i, c) => (c === 0 ? 0.5 : -0.5));
    app.__test.sampleNames[4] = 'clap';
    app.exportPadWav(4);

    expect(blobs).toHaveLength(1);
    expect(blobs[0].type).toBe('audio/wav');
    expect(blobs[0].size).toBe(44 + 100 * 4);
    expect(anchors).toHaveLength(1);
    expect(anchors[0].download).toBe('tapeloop-pad5-clap.wav');
    expect(app.document.getElementById('status').textContent).toBe('Exported pad 5 as WAV');

    const view = new DataView(await blobs[0].arrayBuffer());
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48000);
  });

  it('pad export button stops propagation and uses fallback sample name', () => {
    const { blobs, anchors } = captureDownloads();
    const ctx = app.__test.audioCtx;
    app.__test.samples[2] = fakeBuffer(1, 50, 44100, () => 0);

    app.document.querySelectorAll('.pad')[2].querySelector('.export-btn').click();

    expect(blobs).toHaveLength(1);
    expect(anchors[0].download).toBe('tapeloop-pad3-sample.wav');
    expect(app.__test.selectedPad).toBe(0);
    expect(ctx.sources).toHaveLength(0);
  });

  it('exportWavBtn refuses to render when neither track 1 nor track 2 sample is loaded', async () => {
    const { blobs } = captureDownloads();
    await app.document.getElementById('exportWavBtn').onclick();

    expect(app.document.getElementById('status').textContent).toBe('Load at least one sample on pad 1 or 2 first');
    expect(app.__offlineContexts).toHaveLength(0);
    expect(blobs).toHaveLength(0);
  });

  it('exportWavBtn renders active steps with trim points and downloads stereo WAV', async () => {
    const { blobs, anchors } = captureDownloads();
    app.__test.samples[0] = fakeBuffer(1, 22050, 44100, () => 0.5);
    app.__test.samples[1] = fakeBuffer(1, 22050, 44100, () => -0.5);
    app.__test.bpm = 120;

    app.__test.sequencer[0] = true;
    app.__test.sequencer2[1] = true;
    app.setTrimPoint(0, 'start', 0.25);
    app.setTrimPoint(0, 'end', 0.75);

    app.document.getElementById('flangerRate').value = '50';
    app.document.getElementById('reverbSize').value = '50';

    await app.document.getElementById('exportWavBtn').onclick();

    expect(app.__offlineContexts).toHaveLength(1);
    const offline = app.__offlineContexts[0];
    expect(offline.rendered).toBe(true);
    expect(offline.numberOfChannels).toBe(2);
    expect(offline.sampleRate).toBe(44100);
    expect(offline.length).toBe(88200);

    expect(offline.sources).toHaveLength(2);
    expect(offline.sources[0].buffer).toBe(app.__test.samples[0]);
    expect(offline.sources[0].startCalls[0][0]).toBeCloseTo(0, 10);
    expect(offline.sources[0].startCalls[0][1]).toBeCloseTo(0.125, 10);
    expect(offline.sources[0].startCalls[0][2]).toBeCloseTo(0.25, 10);

    expect(offline.sources[1].buffer).toBe(app.__test.samples[1]);
    expect(offline.sources[1].startCalls[0][0]).toBeCloseTo(0.125, 10);
    expect(offline.sources[1].startCalls[0][1]).toBeCloseTo(0, 10);
    expect(offline.sources[1].startCalls[0][2]).toBeCloseTo(0.5, 10);

    expect(blobs).toHaveLength(1);
    expect(blobs[0].type).toBe('audio/wav');
    expect(blobs[0].size).toBe(44 + 88200 * 4);
    expect(anchors).toHaveLength(1);
    expect(anchors[0].download).toBe('tapeloop-pattern.wav');
    expect(app.document.getElementById('status').textContent).toBe('Exported WAV');
  });

  it('revokes object URLs after pad and pattern WAV downloads start', async () => {
    const prevCreate = app.URL.createObjectURL;
    const prevRevoke = app.URL.revokeObjectURL;
    const prevSeq = [...app.__test.sequencer];
    const prevSeq2 = [...app.__test.sequencer2];
    try {
      vi.useFakeTimers();
      app.URL.createObjectURL = vi.fn(() => 'blob:wav-export-url');
      app.URL.revokeObjectURL = vi.fn();
      vi.spyOn(app.HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

      app.__test.samples[4] = fakeBuffer(1, 100, 44100, () => 0.5);
      app.exportPadWav(4);
      expect(app.URL.createObjectURL).toHaveBeenCalledTimes(1);
      expect(app.URL.revokeObjectURL).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1000);
      expect(app.URL.revokeObjectURL).toHaveBeenCalledTimes(1);
      expect(app.URL.revokeObjectURL).toHaveBeenCalledWith('blob:wav-export-url');

      app.URL.revokeObjectURL.mockClear();
      app.__test.samples[0] = fakeBuffer(1, 100, 44100, () => 0.5);
      app.__test.sequencer.fill(false);
      app.__test.sequencer[0] = true;
      app.__test.sequencer2.fill(false);

      await app.document.getElementById('exportWavBtn').onclick();
      expect(app.URL.revokeObjectURL).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1000);
      expect(app.URL.revokeObjectURL).toHaveBeenCalledTimes(1);
      expect(app.URL.revokeObjectURL).toHaveBeenCalledWith('blob:wav-export-url');
    } finally {
      vi.useRealTimers();
      app.__test.sequencer.splice(0, 16, ...prevSeq);
      app.__test.sequencer2.splice(0, 16, ...prevSeq2);
      if (prevCreate) app.URL.createObjectURL = prevCreate; else delete app.URL.createObjectURL;
      if (prevRevoke) app.URL.revokeObjectURL = prevRevoke; else delete app.URL.revokeObjectURL;
    }
  });
});
