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

class FakeMediaRecorder {
  static instances = [];
  constructor(stream) {
    this.stream = stream;
    this.state = 'inactive';
    this.ondataavailable = null;
    this.onstop = null;
    FakeMediaRecorder.instances.push(this);
  }
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
  }
  emitChunk(text) {
    if (this.ondataavailable) this.ondataavailable({ data: new Blob([text]) });
  }
  emitStop() {
    if (this.onstop) this.onstop();
  }
}

function setupRecordingEnv() {
  FakeMediaRecorder.instances = [];
  app.MediaRecorder = FakeMediaRecorder;
  const downloads = [];
  app.URL.createObjectURL = vi.fn(() => `blob:rec-${downloads.length + 1}`);
  app.URL.revokeObjectURL = vi.fn();
  vi.spyOn(app.HTMLAnchorElement.prototype, 'click').mockImplementation(function () {
    downloads.push(this);
  });
  const ctx = app.__test.audioCtx;
  const destSpy = vi.spyOn(ctx, 'createMediaStreamDestination');
  const disconnectSpy = vi.spyOn(Object.getPrototypeOf(ctx.destination), 'disconnect');
  const recBtn = app.document.getElementById('recBtn');
  const destFor = (i) => destSpy.mock.results[i].value;
  const wasDisconnected = (dest) => disconnectSpy.mock.calls.some((args) => args[0] === dest);
  return { downloads, destFor, wasDisconnected, recBtn };
}

describe('mix recording lifecycle', () => {
  it('keeps rapid stop-then-record sessions isolated when first onstop arrives late', async () => {
    const { downloads, destFor, wasDisconnected, recBtn } = setupRecordingEnv();

    await recBtn.onclick();
    expect(FakeMediaRecorder.instances).toHaveLength(1);
    const recA = FakeMediaRecorder.instances[0];
    expect(recA.state).toBe('recording');
    expect(recBtn.textContent).toBe('⏹ STOP');

    await recBtn.onclick();
    expect(recA.state).toBe('inactive');
    expect(recBtn.textContent).toBe('● REC');

    await recBtn.onclick();
    expect(FakeMediaRecorder.instances).toHaveLength(2);
    const recB = FakeMediaRecorder.instances[1];
    expect(recB.state).toBe('recording');
    expect(recBtn.textContent).toBe('⏹ STOP');

    recA.emitChunk('AAA');
    recA.emitStop();

    expect(recBtn.textContent).toBe('⏹ STOP');
    expect(recB.state).toBe('recording');
    expect(downloads).toHaveLength(1);
    expect(wasDisconnected(destFor(0))).toBe(true);

    recB.emitChunk('BBBBBB');
    await recBtn.onclick();
    recB.emitStop();

    expect(recBtn.textContent).toBe('● REC');
    expect(downloads).toHaveLength(2);
    expect(downloads.map((a) => a.href)).toEqual(['blob:rec-1', 'blob:rec-2']);
    expect(wasDisconnected(destFor(1))).toBe(true);
    expect(app.URL.createObjectURL).toHaveBeenCalledTimes(2);
  });

  it('stores only each session own chunks in its downloaded blob', async () => {
    const { downloads, recBtn } = setupRecordingEnv();
    const blobs = [];
    app.URL.createObjectURL = vi.fn((blob) => {
      blobs.push(blob);
      return `blob:download-${blobs.length}`;
    });

    await recBtn.onclick();
    const recA = FakeMediaRecorder.instances[0];
    await recBtn.onclick();

    await recBtn.onclick();
    const recB = FakeMediaRecorder.instances[1];

    recA.emitChunk('first');
    recA.emitStop();
    recB.emitChunk('second');
    await recBtn.onclick();
    recB.emitStop();

    expect(blobs).toHaveLength(2);
    expect(await blobs[0].text()).toBe('first');
    expect(await blobs[1].text()).toBe('second');
  });

  it('disconnects destination and resets UI without throwing when recorder start fails', async () => {
    const { destFor, wasDisconnected, recBtn } = setupRecordingEnv();
    app.MediaRecorder = class {
      constructor() { this.state = 'inactive'; }
      start() { throw new Error('NotSupportedError'); }
    };

    await expect(recBtn.onclick()).resolves.toBeUndefined();

    expect(wasDisconnected(destFor(0))).toBe(true);
    expect(recBtn.textContent).toBe('● REC');
    expect(app.document.getElementById('status').textContent).toContain('Recording failed');
  });

  it('disconnects destination when MediaRecorder construction fails', async () => {
    const { destFor, wasDisconnected, recBtn } = setupRecordingEnv();
    app.MediaRecorder = class {
      constructor() { throw new Error('unsupported mimeType'); }
    };

    await expect(recBtn.onclick()).resolves.toBeUndefined();

    expect(wasDisconnected(destFor(0))).toBe(true);
    expect(recBtn.textContent).toBe('● REC');
    expect(app.document.getElementById('status').textContent).toContain('unsupported mimeType');
  });

  it('resets record button when recording stops without a stop-button click', async () => {
    const { downloads, destFor, wasDisconnected, recBtn } = setupRecordingEnv();

    await recBtn.onclick();
    expect(recBtn.textContent).toBe('⏹ STOP');
    const rec = FakeMediaRecorder.instances[0];

    rec.state = 'inactive';
    rec.emitChunk('external');
    rec.emitStop();

    expect(recBtn.textContent).toBe('● REC');
    expect(wasDisconnected(destFor(0))).toBe(true);
    expect(downloads).toHaveLength(1);
  });
});
