import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SORTER_CODE = readFileSync(resolve(ROOT, 'coverage/sorter.js'), 'utf8');

const SUMMARY_BODY = `
  <div class="wrap">
    <template id="filterTemplate">
      <div class="quiet">Filter: <input type="search" id="fileSearch"></div>
    </template>
  </div>
  <table class="coverage-summary">
    <thead>
      <tr>
        <th data-col="file" class="file">File</th>
        <th data-col="statements" data-type="number" class="pct">Statements</th>
        <th data-col="abs" data-type="number" data-nosort="true" class="abs">Abs</th>
        <th data-col="notes" class="notes">Notes</th>
      </tr>
    </thead>
    <tbody>
      <tr id="rZeta">
        <td data-value="src/zeta.js" class="file">src/zeta.js</td>
        <td data-value="72.5" class="pct">72.5%</td>
        <td data-value="12" class="abs">12/48</td>
        <td data-value="beta" class="notes">Second</td>
      </tr>
      <tr id="rAlpha">
        <td data-value="src/Alpha.js" class="file">src/Alpha.js</td>
        <td data-value="100" class="pct">100%</td>
        <td data-value="50" class="abs">50/50</td>
        <td data-value="alpha" class="notes">First</td>
      </tr>
      <tr id="rBeta">
        <td data-value="src/beta.js" class="file">src/beta.js</td>
        <td data-value="5" class="pct">5%</td>
        <td data-value="99" class="abs">99/100</td>
        <td data-value="beta" class="notes">Tie break</td>
      </tr>
      <tr id="rBracket">
        <td data-value="src/bracket[1].js" class="file">src/bracket[1].js</td>
        <td data-value="72.5" class="pct">72.5%</td>
        <td data-value="7" class="abs">7/7</td>
        <td data-value="omega" class="notes">Omega</td>
      </tr>
    </tbody>
  </table>
`;

function createSorterPage(bodyHtml = SUMMARY_BODY) {
  const dom = new JSDOM(`<!doctype html><html><body>${bodyHtml}</body></html>`, {
    runScripts: 'outside-only',
    url: 'https://example.test/coverage/index.html',
  });
  const { window } = dom;
  const loadHandlers = [];
  const origAddEventListener = window.addEventListener.bind(window);
  window.addEventListener = (type, fn, options) => {
    if (type === 'load') {
      loadHandlers.push(fn);
      return;
    }
    return origAddEventListener(type, fn, options);
  };
  window.eval(SORTER_CODE);
  window.addEventListener = origAddEventListener;

  function runLoad() {
    expect(loadHandlers).toHaveLength(1);
    for (const fn of loadHandlers) fn(new window.Event('load'));
  }

  function headers() {
    return [...window.document.querySelectorAll('.coverage-summary thead th')];
  }

  function rowOrder() {
    return [...window.document.querySelectorAll('.coverage-summary tbody tr')].map((tr) => tr.id);
  }

  function visibleRowIds() {
    return [...window.document.querySelectorAll('.coverage-summary tbody tr')]
      .filter((tr) => tr.style.display !== 'none')
      .map((tr) => tr.id);
  }

  function clickColumn(index) {
    headers()[index].querySelector('.sorter').dispatchEvent(
      new window.MouseEvent('click', { bubbles: true })
    );
  }

  function search(value) {
    const input = window.document.getElementById('fileSearch');
    input.value = value;
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  }

  return { window, runLoad, headers, rowOrder, visibleRowIds, clickColumn, search };
}

describe('coverage summary table sorter', () => {
  it('does nothing on load when there is no .coverage-summary table', () => {
    const p = createSorterPage('<div><p>No summary table here</p></div>');
    expect(() => p.runLoad()).not.toThrow();
    expect(p.window.document.getElementById('fileSearch')).toBeNull();
    expect(p.window.document.querySelector('.sorter')).toBeNull();
  });

  it('initializes sortable headers, sort indicator, row data, and cloned search box', () => {
    const p = createSorterPage();
    p.runLoad();

    const ths = p.headers();
    expect(ths[0].querySelector('.sorter')).not.toBeNull();
    expect(ths[1].querySelector('.sorter')).not.toBeNull();
    expect(ths[2].querySelector('.sorter')).toBeNull();
    expect(ths[3].querySelector('.sorter')).not.toBeNull();

    expect(ths[0].classList.contains('sorted')).toBe(true);
    expect(ths[0].textContent).toContain('File');
    for (const i of [1, 2, 3]) {
      expect(ths[i].classList.contains('sorted')).toBe(false);
      expect(ths[i].classList.contains('sorted-desc')).toBe(false);
    }

    expect(p.rowOrder()).toEqual(['rZeta', 'rAlpha', 'rBeta', 'rBracket']);

    const doc = p.window.document;
    const renderedInputs = [...doc.querySelectorAll('body #fileSearch')].filter(
      (el) => el.closest('template') === null
    );
    expect(renderedInputs).toHaveLength(1);
    expect(doc.getElementById('fileSearch')).toBe(renderedInputs[0]);
    expect(typeof renderedInputs[0].oninput).toBe('function');
    expect(doc.getElementById('filterTemplate').content.querySelector('#fileSearch')).not.toBeNull();
  });

  it('sorts numeric columns by numeric data-value, descending first then toggling to ascending', () => {
    const p = createSorterPage();
    p.runLoad();

    p.clickColumn(1);
    expect(p.rowOrder()).toEqual(['rAlpha', 'rZeta', 'rBracket', 'rBeta']);
    expect(p.headers()[1].classList.contains('sorted-desc')).toBe(true);
    expect(p.headers()[1].classList.contains('sorted')).toBe(false);
    expect(p.headers()[0].classList.contains('sorted')).toBe(false);
    expect(p.headers()[0].className).toBe('file');

    p.clickColumn(1);
    expect(p.rowOrder()).toEqual(['rBeta', 'rZeta', 'rBracket', 'rAlpha']);
    expect(p.headers()[1].classList.contains('sorted')).toBe(true);
    expect(p.headers()[1].classList.contains('sorted-desc')).toBe(false);
    expect(p.headers()[1].className).toBe('pct sorted');
  });

  it('sorts string columns ascending first by data-value rather than display text, then descending', () => {
    const p = createSorterPage();
    p.runLoad();

    p.clickColumn(3);
    expect(p.rowOrder()).toEqual(['rAlpha', 'rZeta', 'rBeta', 'rBracket']);
    expect(p.headers()[3].classList.contains('sorted')).toBe(true);
    expect(p.headers()[1].className).toBe('pct');

    p.clickColumn(3);
    expect(p.rowOrder()).toEqual(['rBracket', 'rZeta', 'rBeta', 'rAlpha']);
    expect(p.headers()[3].classList.contains('sorted-desc')).toBe(true);
  });

  it('toggles column 0 from its initial ascending indicator to descending on first click', () => {
    const p = createSorterPage();
    p.runLoad();

    p.clickColumn(0);
    expect(p.rowOrder()).toEqual(['rZeta', 'rBracket', 'rBeta', 'rAlpha']);
    expect(p.headers()[0].classList.contains('sorted-desc')).toBe(true);

    p.clickColumn(0);
    expect(p.rowOrder()).toEqual(['rAlpha', 'rBeta', 'rBracket', 'rZeta']);
    expect(p.headers()[0].classList.contains('sorted')).toBe(true);
    expect(p.headers()[0].classList.contains('sorted-desc')).toBe(false);
  });

  it('ignores clicks on data-nosort columns without disturbing active sort state', () => {
    const p = createSorterPage();
    p.runLoad();

    const absTh = p.headers()[2];
    absTh.dispatchEvent(new p.window.MouseEvent('click', { bubbles: true }));
    expect(p.rowOrder()).toEqual(['rZeta', 'rAlpha', 'rBeta', 'rBracket']);
    expect(p.headers()[0].classList.contains('sorted')).toBe(true);

    p.clickColumn(1);
    const sortedOrder = p.rowOrder();
    absTh.dispatchEvent(new p.window.MouseEvent('click', { bubbles: true }));
    expect(p.rowOrder()).toEqual(sortedOrder);
    expect(p.headers()[1].classList.contains('sorted-desc')).toBe(true);
    expect(absTh.classList.contains('sorted')).toBe(false);
    expect(absTh.classList.contains('sorted-desc')).toBe(false);
  });

  it('moves only the sort indicator to the most recently clicked column', () => {
    const p = createSorterPage();
    p.runLoad();

    p.clickColumn(1);
    p.clickColumn(3);
    const sortedHeaders = p.headers().map(
      (th) => th.classList.contains('sorted') || th.classList.contains('sorted-desc')
    );
    expect(sortedHeaders).toEqual([false, false, false, true]);

    p.clickColumn(1);
    expect(p.headers()[3].className).toBe('notes');
    expect(p.headers()[1].className).toBe('pct sorted-desc');
  });

  it('filters rows case-insensitively with regular expressions and restores hidden rows', () => {
    const p = createSorterPage();
    p.runLoad();

    p.search('ALPHA');
    expect(p.visibleRowIds()).toEqual(['rAlpha']);

    p.search('SRC/(BETA|ZETA)\\.JS');
    expect(p.visibleRowIds()).toEqual(['rZeta', 'rBeta']);

    p.search('no-such-file-xyz');
    expect(p.visibleRowIds()).toEqual([]);
    expect(p.rowOrder()).toEqual(['rZeta', 'rAlpha', 'rBeta', 'rBracket']);

    p.search('');
    expect(p.visibleRowIds()).toEqual(['rZeta', 'rAlpha', 'rBeta', 'rBracket']);
    for (const tr of p.window.document.querySelectorAll('tbody tr')) {
      expect(tr.style.display).toBe('');
    }
  });

  it('falls back to literal case-insensitive substring matching when regex is invalid', () => {
    const p = createSorterPage();
    p.runLoad();

    p.search('[');
    expect(p.visibleRowIds()).toEqual(['rBracket']);

    p.search('BRACKET[');
    expect(p.visibleRowIds()).toEqual(['rBracket']);

    p.search('ALPHA(');
    expect(p.visibleRowIds()).toEqual([]);

    p.search('alpha');
    expect(p.visibleRowIds()).toEqual(['rAlpha']);
  });

  it('preserves row filter visibility while re-sorting filtered rows', () => {
    const p = createSorterPage();
    p.runLoad();

    p.search('beta|zeta');
    expect(p.visibleRowIds()).toEqual(['rZeta', 'rBeta']);

    p.clickColumn(1);
    expect(p.rowOrder()).toEqual(['rAlpha', 'rZeta', 'rBracket', 'rBeta']);
    expect(p.visibleRowIds()).toEqual(['rZeta', 'rBeta']);

    p.clickColumn(1);
    expect(p.rowOrder()).toEqual(['rBeta', 'rZeta', 'rBracket', 'rAlpha']);
    expect(p.visibleRowIds()).toEqual(['rBeta', 'rZeta']);
  });
});
