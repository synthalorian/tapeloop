import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(resolve(ROOT, 'manifest.json'), 'utf8'));
const html = readFileSync(resolve(ROOT, 'index.html'), 'utf8');

describe('PWA web app manifest', () => {
  it('is valid JSON with core installability metadata', () => {
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBeTruthy();
    expect(manifest.display).toBe('standalone');
    expect(typeof manifest.background_color).toBe('string');
    expect(typeof manifest.theme_color).toBe('string');
    expect(typeof manifest.start_url).toBe('string');
    expect(manifest.start_url.length).toBeGreaterThan(0);
  });

  it('resolves start_url and scope inside the app directory on root and subpath hosts', () => {
    const linkMatch = html.match(/<link[^>]*rel="manifest"[^>]*>/i);
    expect(linkMatch).not.toBeNull();
    const hrefMatch = linkMatch[0].match(/href="([^"]+)"/i);
    expect(hrefMatch).not.toBeNull();

    for (const appUrl of [
      'https://example.test/',
      'https://example.test/index.html',
      'https://example.test/tapeloop/',
      'https://example.test/tapeloop/index.html',
      'https://example.test/team/static/pwa/tapeloop/index.html',
    ]) {
      const docUrl = new URL(appUrl);
      const manifestUrl = new URL(hrefMatch[1], docUrl);
      const appDir = new URL('./', manifestUrl);

      const startUrl = new URL(manifest.start_url, manifestUrl);
      expect(startUrl.origin).toBe(manifestUrl.origin);
      expect(startUrl.href).toBe(appDir.href);

      const scopeUrl = new URL(manifest.scope, manifestUrl);
      expect(scopeUrl.origin).toBe(manifestUrl.origin);
      expect(scopeUrl.href).toBe(appDir.href);
      expect(startUrl.href.startsWith(scopeUrl.href)).toBe(true);
    }
  });

  it('provides decodable SVG icons matching their declared sizes', () => {
    expect(Array.isArray(manifest.icons)).toBe(true);
    const sizes = manifest.icons.map((icon) => icon.sizes);
    expect(sizes).toContain('192x192');
    expect(sizes).toContain('512x512');

    for (const icon of manifest.icons) {
      expect(icon.type).toBe('image/svg+xml');
      expect(icon.src.startsWith('data:image/svg+xml,')).toBe(true);
      const svg = decodeURIComponent(icon.src.slice('data:image/svg+xml,'.length));
      expect(svg.startsWith('<svg ')).toBe(true);
      expect(svg.endsWith('</svg>')).toBe(true);

      const sizeMatch = icon.sizes.match(/^(\d+)x(\d+)$/);
      expect(sizeMatch).not.toBeNull();
      const expectedViewBox = `viewBox="0 0 ${sizeMatch[1]} ${sizeMatch[2]}"`;
      const singleQuoted = `viewBox='0 0 ${sizeMatch[1]} ${sizeMatch[2]}'`;
      expect(svg.includes(expectedViewBox) || svg.includes(singleQuoted)).toBe(true);
    }
  });
});
