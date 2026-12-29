import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SW_CODE = readFileSync(resolve(ROOT, 'service-worker.js'), 'utf8');

function createResponse(status = 200, body = 'ok') {
  const response = { status, body };
  const clone = { status, body, isClone: true };
  response.clone = vi.fn(() => clone);
  return { response, clone };
}

function createHarness(initialCaches = {}, scope = 'https://example.com/tapeloop/') {
  const listeners = {};
  const stores = new Map();
  const cacheKey = (req) => (typeof req === 'string' ? req : req.url);

  function makeCache() {
    const entries = new Map();
    return {
      entries,
      addAll: vi.fn(async (urls) => {
        for (const url of urls) entries.set(url, { url, cachedByAddAll: true });
      }),
      put: vi.fn(async (req, res) => {
        entries.set(cacheKey(req), res);
      }),
    };
  }

  for (const [name, entries] of Object.entries(initialCaches)) {
    const cache = makeCache();
    for (const [k, v] of Object.entries(entries)) cache.entries.set(k, v);
    stores.set(name, cache);
  }

  const caches = {
    open: vi.fn(async (name) => {
      if (!stores.has(name)) stores.set(name, makeCache());
      return stores.get(name);
    }),
    keys: vi.fn(async () => [...stores.keys()]),
    delete: vi.fn(async (name) => stores.delete(name)),
    match: vi.fn(async (req) => {
      for (const cache of stores.values()) {
        const key = cacheKey(req);
        if (cache.entries.has(key)) return cache.entries.get(key);
      }
      return undefined;
    }),
  };

  const self = {
    addEventListener: (type, fn) => {
      (listeners[type] ||= []).push(fn);
    },
    skipWaiting: vi.fn(() => Promise.resolve()),
    clients: { claim: vi.fn(() => Promise.resolve()) },
    registration: { scope },
  };

  const fetchMock = vi.fn();

  vm.runInNewContext(SW_CODE, {
    self,
    caches,
    fetch: fetchMock,
    URL,
  });

  async function runLifecycle(type) {
    const waits = [];
    const event = {
      waitUntil: vi.fn((p) => { waits.push(Promise.resolve(p)); }),
    };
    for (const fn of listeners[type] || []) fn(event);
    await Promise.all(waits);
    return event;
  }

  async function runFetch(request) {
    let respondWithPromise = null;
    const waits = [];
    const event = {
      request,
      waitUntil: vi.fn((p) => { waits.push(Promise.resolve(p)); }),
      respondWith: vi.fn((p) => { respondWithPromise = Promise.resolve(p); }),
    };
    for (const fn of listeners.fetch || []) fn(event);
    const response = await respondWithPromise;
    return { event, response, waits };
  }

  return { self, caches, stores, makeCache, fetchMock, runLifecycle, runFetch };
}

describe('service worker', () => {
  it('install caches core assets and calls skipWaiting', async () => {
    const h = createHarness();
    await h.runLifecycle('install');

    expect(h.caches.open).toHaveBeenCalledWith('tapeloop-v2');
    const cache = h.stores.get('tapeloop-v2');
    expect(cache.addAll).toHaveBeenCalledTimes(1);
    const urls = cache.addAll.mock.calls[0][0];
    expect(urls).toEqual(expect.arrayContaining([
      'https://example.com/tapeloop/',
      'https://example.com/tapeloop/index.html',
      'https://example.com/tapeloop/manifest.json',
      'https://example.com/tapeloop/service-worker.js',
    ]));
    expect(h.self.skipWaiting).toHaveBeenCalledTimes(1);
    expect(h.self.clients.claim).not.toHaveBeenCalled();
  });

  it('activate deletes stale tapeloop caches only and claims clients', async () => {
    const h = createHarness({
      'tapeloop-v1': {},
      'tapeloop-v2': {},
      'other-app-cache': {},
      'workbox-precache-v2': {},
    });

    await h.runLifecycle('activate');

    expect(h.caches.delete).toHaveBeenCalledTimes(1);
    expect(h.caches.delete).toHaveBeenCalledWith('tapeloop-v1');
    expect([...h.stores.keys()].sort()).toEqual(['other-app-cache', 'tapeloop-v2', 'workbox-precache-v2']);
    expect(h.self.clients.claim).toHaveBeenCalledTimes(1);
  });

  it('fetch serves cache hits without touching the network', async () => {
    const cached = { body: 'cached page' };
    const h = createHarness({ 'tapeloop-v2': { 'https://example.com/tapeloop/index.html': cached } });

    const { response, event } = await h.runFetch({ url: 'https://example.com/tapeloop/index.html', method: 'GET', mode: 'navigate' });

    expect(response).toBe(cached);
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(event.waitUntil).not.toHaveBeenCalled();
  });

  it('fetch caches network GET 200 responses via waitUntil and serves them next time', async () => {
    const h = createHarness();
    const { response: netRes, clone } = createResponse(200, 'script body');
    h.fetchMock.mockResolvedValue(netRes);
    const request = { url: '/app.js', method: 'GET', mode: 'cors' };

    const first = await h.runFetch(request);

    expect(first.response).toBe(netRes);
    expect(netRes.clone).toHaveBeenCalledTimes(1);
    expect(first.event.waitUntil).toHaveBeenCalledTimes(1);
    await Promise.all(first.waits);

    const cache = h.stores.get('tapeloop-v2');
    expect(cache.put).toHaveBeenCalledWith(request, clone);

    const second = await h.runFetch(request);
    expect(second.response).toBe(clone);
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fetch skips runtime caching for non-200 responses and non-GET requests', async () => {
    const h = createHarness();
    const notFound = createResponse(404, 'missing').response;
    h.fetchMock.mockResolvedValueOnce(notFound);

    const r1 = await h.runFetch({ url: '/missing', method: 'GET', mode: 'no-cors' });
    expect(r1.response).toBe(notFound);
    expect(r1.event.waitUntil).not.toHaveBeenCalled();
    await Promise.all(r1.waits);

    const postOk = createResponse(200, 'posted').response;
    h.fetchMock.mockResolvedValueOnce(postOk);
    const r2 = await h.runFetch({ url: '/api', method: 'POST', mode: 'cors' });
    expect(r2.response).toBe(postOk);
    expect(r2.event.waitUntil).not.toHaveBeenCalled();
    await Promise.all(r2.waits);

    expect(h.caches.open).not.toHaveBeenCalled();
  });

  it('fetch still returns network response when runtime cache.put fails', async () => {
    const h = createHarness();
    const { response: netRes } = createResponse(200, 'fresh');
    h.fetchMock.mockResolvedValue(netRes);

    const cache = await h.caches.open('tapeloop-v2');
    cache.put.mockRejectedValueOnce(new Error('QuotaExceededError'));

    const { event, response, waits } = await h.runFetch({ url: '/asset.bin', method: 'GET', mode: 'no-cors' });

    expect(response).toBe(netRes);
    expect(event.waitUntil).toHaveBeenCalledTimes(1);
    await expect(Promise.all(waits)).resolves.toBeDefined();
  });

  it('fetch falls back to cached index.html for offline navigations only', async () => {
    const offlinePage = { body: 'offline shell' };
    const h = createHarness({ 'tapeloop-v2': { 'https://example.com/tapeloop/index.html': offlinePage } });
    h.fetchMock.mockRejectedValue(new Error('network down'));

    const nav = await h.runFetch({ url: 'https://example.com/tapeloop/some/route', method: 'GET', mode: 'navigate' });
    expect(nav.response).toBe(offlinePage);

    const asset = await h.runFetch({ url: 'https://example.com/tapeloop/missing-asset.js', method: 'GET', mode: 'no-cors' });
    expect(asset.response).toBeUndefined();
  });

  it('scopes precache URLs and offline navigation fallback to a subpath scope', async () => {
    const scope = 'https://example.com/apps/tapeloop/';
    const h = createHarness({}, scope);
    await h.runLifecycle('install');

    const urls = h.stores.get('tapeloop-v2').addAll.mock.calls[0][0];
    expect(urls).toEqual([
      'https://example.com/apps/tapeloop/',
      'https://example.com/apps/tapeloop/index.html',
      'https://example.com/apps/tapeloop/manifest.json',
      'https://example.com/apps/tapeloop/service-worker.js',
    ]);

    const decoyRoot = { body: 'other site root index' };
    const rootCache = h.makeCache();
    rootCache.entries.set('https://example.com/index.html', decoyRoot);
    h.stores.set('other-cache', rootCache);

    h.fetchMock.mockRejectedValue(new Error('network down'));
    const nav = await h.runFetch({ url: 'https://example.com/apps/tapeloop/deep/route', method: 'GET', mode: 'navigate' });
    expect(nav.response).toEqual({ url: 'https://example.com/apps/tapeloop/index.html', cachedByAddAll: true });
  });

  it('install propagates precache failure through waitUntil and skips skipWaiting', async () => {
    const h = createHarness({ 'tapeloop-v2': {} });
    const failure = new Error('precache network failure');
    h.stores.get('tapeloop-v2').addAll.mockRejectedValueOnce(failure);

    await expect(h.runLifecycle('install')).rejects.toBe(failure);

    expect(h.stores.get('tapeloop-v2').addAll).toHaveBeenCalledTimes(1);
    expect(h.self.skipWaiting).not.toHaveBeenCalled();
  });

  it('activate matches cache names by exact tapeloop- prefix boundaries and preserves similar names', async () => {
    const h = createHarness({
      'tapeloop-v2': {},
      'tapeloop-': {},
      'tapeloop-v2-beta': {},
      'tapeloop': {},
      'Tapeloop-v1': {},
      'other-tapeloop-v1': {},
      'other-app-cache': {},
    });

    await h.runLifecycle('activate');

    expect(h.caches.delete).toHaveBeenCalledTimes(2);
    const deleted = h.caches.delete.mock.calls.map((args) => args[0]).sort();
    expect(deleted).toEqual(['tapeloop-', 'tapeloop-v2-beta']);
    expect([...h.stores.keys()].sort()).toEqual([
      'Tapeloop-v1',
      'other-app-cache',
      'other-tapeloop-v1',
      'tapeloop',
      'tapeloop-v2',
    ]);
    expect(h.self.clients.claim).toHaveBeenCalledTimes(1);
  });

  it('activate calls clients.claim and skips deletion when no stale caches exist', async () => {
    const h = createHarness({
      'tapeloop-v2': {},
      'unrelated-cache': {},
    });

    await h.runLifecycle('activate');

    expect(h.caches.delete).not.toHaveBeenCalled();
    expect(h.caches.keys).toHaveBeenCalledTimes(1);
    expect(h.self.clients.claim).toHaveBeenCalledTimes(1);
  });

  it('fetch does not runtime-cache non-200 boundary statuses, opaque responses, or HEAD requests', async () => {
    const h = createHarness();

    for (const status of [201, 204, 206, 0]) {
      const netRes = createResponse(status, `status ${status}`).response;
      h.fetchMock.mockResolvedValueOnce(netRes);
      const req = { url: `https://example.com/tapeloop/media/${status}`, method: 'GET', mode: status === 0 ? 'no-cors' : 'cors' };
      const result = await h.runFetch(req);
      expect(result.response).toBe(netRes);
      expect(netRes.clone).not.toHaveBeenCalled();
      expect(result.event.waitUntil).not.toHaveBeenCalled();
    }

    const headRes = createResponse(200, '').response;
    h.fetchMock.mockResolvedValueOnce(headRes);
    const head = await h.runFetch({ url: 'https://example.com/tapeloop/asset.js', method: 'HEAD', mode: 'same-origin' });
    expect(head.response).toBe(headRes);
    expect(headRes.clone).not.toHaveBeenCalled();
    expect(head.event.waitUntil).not.toHaveBeenCalled();

    expect(h.caches.open).not.toHaveBeenCalled();
    expect(h.stores.size).toBe(0);
  });

  it('fetch still serves network response and fulfills waitUntil when caches.open rejects', async () => {
    const h = createHarness();
    const { response: netRes } = createResponse(200, 'ok despite storage failure');
    h.fetchMock.mockResolvedValue(netRes);
    h.caches.open.mockRejectedValueOnce(new Error('CacheStorage unavailable'));

    const { event, response, waits } = await h.runFetch({
      url: 'https://example.com/tapeloop/runtime.js',
      method: 'GET',
      mode: 'same-origin',
    });

    expect(response).toBe(netRes);
    expect(h.caches.open).toHaveBeenCalledWith('tapeloop-v2');
    expect(event.waitUntil).toHaveBeenCalledTimes(1);
    await expect(Promise.all(waits)).resolves.toBeDefined();
  });

  it('fetch offline navigation resolves cleanly when no cached index shell exists', async () => {
    const h = createHarness();
    h.fetchMock.mockRejectedValue(new Error('offline'));

    const { response } = await h.runFetch({
      url: 'https://example.com/tapeloop/missing-route',
      method: 'GET',
      mode: 'navigate',
    });

    expect(response).toBeUndefined();
    expect(h.fetchMock).toHaveBeenCalledTimes(1);
    expect(h.caches.match).toHaveBeenCalledTimes(2);
    expect(h.caches.match.mock.calls[1][0]).toBe('https://example.com/tapeloop/index.html');
  });

  it('fetch serves cache hits found outside tapeloop-v2 without network or runtime caching', async () => {
    const cached = { body: 'from another cache' };
    const url = 'https://example.com/tapeloop/shared.css';
    const h = createHarness({ 'other-app-cache': { [url]: cached } });

    const { response, event } = await h.runFetch({ url, method: 'GET', mode: 'same-origin' });

    expect(response).toBe(cached);
    expect(h.fetchMock).not.toHaveBeenCalled();
    expect(h.caches.open).not.toHaveBeenCalled();
    expect(event.waitUntil).not.toHaveBeenCalled();
  });
});
