// Test harness: load the real index.html into jsdom, inject an AudioContext
// mock, then execute the app's inline <script> inside the jsdom window.
// Exposes the window so tests can call the app's own functions and inspect DOM.
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

class MockParam {
  constructor(v = 0) { this.value = v; }
  setValueAtTime() { return this; }
  linearRampToValueAtTime() { return this; }
  exponentialRampToValueAtTime() { return this; }
}

class MockNode {
  constructor() {
    this.gain = new MockParam(1);
    this.frequency = new MockParam(440);
    this.Q = new MockParam(1);
    this.playbackRate = new MockParam(1);
    this.detune = new MockParam(0);
    this.pan = new MockParam(0);
    this.delayTime = new MockParam(0);
    this.threshold = new MockParam(-24);
    this.knee = new MockParam(30);
    this.ratio = new MockParam(12);
    this.attack = new MockParam(0.003);
    this.release = new MockParam(0.25);
    this.type = '';
    this.buffer = null;
    this.loop = false;
    this.loopStart = 0;
    this.loopEnd = 0;
    this.onended = null;
    this.startCalls = [];
    this.stopCalls = [];
  }
  connect(node) { return node; }
  disconnect() {}
  start(...args) { this.startCalls.push(args); }
  stop(...args) { this.stopCalls.push(args); }
}

export class MockAudioContext {
  constructor() {
    this.sampleRate = 44100;
    this.destination = new MockNode();
    this.currentTime = 0;
    this.state = 'running';
    this.sources = [];
    this.oscillators = [];
    this.processors = [];
  }
  createGain() { return new MockNode(); }
  createBufferSource() {
    const n = new MockNode();
    this.sources.push(n);
    return n;
  }
  createBiquadFilter() { return new MockNode(); }
  createDynamicsCompressor() { return new MockNode(); }
  createDelay() { return new MockNode(); }
  createScriptProcessor(bufferSize = 4096, inputChannels = 1, outputChannels = 1) {
    const n = new MockNode();
    n.bufferSize = bufferSize;
    n.inputChannels = inputChannels;
    n.outputChannels = outputChannels;
    n.onaudioprocess = null;
    this.processors.push(n);
    return n;
  }
  createOscillator() {
    const n = new MockNode();
    this.oscillators.push(n);
    return n;
  }
  createAnalyser() {
    const n = new MockNode();
    n.fftSize = 2048;
    n.frequencyBinCount = 1024;
    n.smoothingTimeConstant = 0.8;
    n.getByteFrequencyData = (arr) => arr.fill(0);
    n.getByteTimeDomainData = (arr) => arr.fill(128);
    return n;
  }
  createStereoPanner() { return new MockNode(); }
  createBuffer(ch, len, sr) {
    const data = Array.from({ length: ch }, () => new Float32Array(len));
    return {
      numberOfChannels: ch,
      length: len,
      sampleRate: sr,
      duration: len / sr,
      getChannelData: (i) => data[i],
    };
  }
  createMediaStreamDestination() {
    const n = new MockNode();
    n.stream = { getTracks: () => [] };
    return n;
  }
  decodeAudioData() { return Promise.resolve(this.createBuffer(1, 1, this.sampleRate)); }
  resume() { return Promise.resolve(); }
  suspend() { return Promise.resolve(); }
}

export class MockOfflineAudioContext extends MockAudioContext {
  constructor(numberOfChannels, length, sampleRate) {
    super();
    this.numberOfChannels = numberOfChannels;
    this.length = Math.floor(length);
    this.sampleRate = sampleRate;
    this.rendered = false;
  }
  startRendering() {
    this.rendered = true;
    return Promise.resolve(this.createBuffer(this.numberOfChannels, this.length, this.sampleRate));
  }
}

let cachedDom = null;
let cachedWindow = null;

const TEST_BRIDGE = `
;window.__test = {
  get samples(){ return samples; },
  get sampleNames(){ return sampleNames; },
  get trimPoints(){ return trimPoints; },
  set trimPoints(v){ trimPoints = v; },
  get sequencer(){ return sequencer; },
  set sequencer(v){ sequencer = v; },
  get sequencer2(){ return sequencer2; },
  set sequencer2(v){ sequencer2 = v; },
  get bpm(){ return bpm; },
  set bpm(v){ bpm = v; },
  get currentStep(){ return currentStep; },
  set currentStep(v){ currentStep = v; },
  get isPlaying(){ return isPlaying; },
  set isPlaying(v){ isPlaying = v; },
  get currentBank(){ return currentBank; },
  get banks(){ return banks; },
  get songMode(){ return songMode; },
  set songMode(v){ songMode = v; },
  get songChain(){ return songChain; },
  set songChain(v){ songChain = v; },
  get currentSongStep(){ return currentSongStep; },
  set currentSongStep(v){ currentSongStep = v; },
  get midiMap(){ return midiMap; },
  set midiMap(v){ midiMap = v; },
  get midiLearnMode(){ return midiLearnMode; },
  get selectedPad(){ return selectedPad; },
  set selectedPad(v){ selectedPad = v; },
  get nextNoteTime(){ return nextNoteTime; },
  set nextNoteTime(v){ nextNoteTime = v; },
  get track1Mute(){ return track1Mute; },
  set track1Mute(v){ track1Mute = v; },
  get track2Mute(){ return track2Mute; },
  set track2Mute(v){ track2Mute = v; },
  get track1Solo(){ return track1Solo; },
  set track1Solo(v){ track1Solo = v; },
  get track2Solo(){ return track2Solo; },
  set track2Solo(v){ track2Solo = v; },
  get audioCtx(){ return audioCtx; }
};
`;

// Boots the app once and returns the jsdom window with the live app state.
export function bootApp() {
  if (cachedWindow) return cachedWindow;

  const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');
  const dom = new JSDOM(html, {
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    url: 'http://localhost/',
  });
  const { window } = dom;

  window.AudioContext = MockAudioContext;
  window.webkitAudioContext = MockAudioContext;
  window.__offlineContexts = [];
  window.OfflineAudioContext = class extends MockOfflineAudioContext {
    constructor(...args) {
      super(...args);
      window.__offlineContexts.push(this);
    }
  };
  window.Blob = Blob; // jsdom's Blob lacks .arrayBuffer(); node's has it

  // jsdom has no canvas implementation — stub a 2D context that absorbs
  // all draw calls so the visualizer loop can run headless.
  const ctx2dStub = new Proxy(
    { canvas: null, measureText: () => ({ width: 0 }), getImageData: () => ({ data: new Uint8ClampedArray(4) }) },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return () => undefined; // any method call => no-op
      },
      set() { return true; }, // fillStyle etc.
    }
  );
  window.HTMLCanvasElement.prototype.getContext = function () { return ctx2dStub; };

  // Extract and run the app's inline script in the jsdom context.
  const scriptText = window.document.querySelector('script').textContent;
  window.eval(scriptText + TEST_BRIDGE);

  cachedDom = dom;
  cachedWindow = window;
  return window;
}

// Fresh boot per test file that needs isolated localStorage/state.
export function freshBoot() {
  if (cachedDom) {
    cachedDom.window.close();
    cachedDom = null;
  }
  cachedWindow = null;
  return bootApp();
}

// Build a fake AudioBuffer the app can encode (no real audio needed).
export function fakeBuffer(channels, frames, sampleRate, fill) {
  const data = Array.from({ length: channels }, (_, c) => {
    const arr = new Float32Array(frames);
    if (typeof fill === 'function') {
      for (let i = 0; i < frames; i++) arr[i] = fill(i, c);
    }
    return arr;
  });
  return {
    numberOfChannels: channels,
    length: frames,
    sampleRate,
    duration: frames / sampleRate,
    getChannelData: (i) => data[i],
  };
}
