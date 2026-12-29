import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BLOCK_NAV_CODE = readFileSync(resolve(ROOT, 'coverage/block-navigation.js'), 'utf8');

function createPage(bodyHtml) {
  const dom = new JSDOM(`<!doctype html><html><body>${bodyHtml}</body></html>`, {
    runScripts: 'outside-only',
    url: 'https://example.test/coverage/index.html',
  });
  const { window } = dom;
  const scrollCalls = [];
  window.HTMLElement.prototype.scrollIntoView = function (options) {
    scrollCalls.push({ el: this, options });
  };
  window.eval(BLOCK_NAV_CODE);

  function press(which) {
    window.dispatchEvent(new window.KeyboardEvent('keydown', { which, bubbles: true }));
  }

  function highlightedIds() {
    return [...window.document.querySelectorAll('.highlighted')].map((el) => el.id);
  }

  return { window, scrollCalls, press, highlightedIds };
}

const SIMPLE_ITEMS = `
  <table><tbody><tr>
    <td class="pct low" id="item0">10%</td>
    <td class="pct high" id="notLow">99%</td>
    <td class="pct low" id="item1">20%</td>
  </tr></tbody></table>
  <pre>
    <span class="cstat-no" id="item2">a</span>
    <span class="cbranch-no" id="item3">b</span>
    <span class="fstat-no" id="item4">c</span>
  </pre>
`;

describe('coverage block navigation', () => {
  it('starts at the first match on n/j and cycles forward with wrap-around', () => {
    const p = createPage(SIMPLE_ITEMS);
    expect(p.highlightedIds()).toEqual([]);
    expect(p.scrollCalls).toHaveLength(0);

    const keys = [78, 74, 78, 74, 78, 78];
    const expectedSequence = ['item0', 'item1', 'item2', 'item3', 'item4', 'item0'];

    keys.forEach((which, i) => {
      p.press(which);
      expect(p.highlightedIds()).toEqual([expectedSequence[i]]);
      expect(p.scrollCalls).toHaveLength(i + 1);
      const lastScroll = p.scrollCalls[p.scrollCalls.length - 1];
      expect(lastScroll.el.id).toBe(expectedSequence[i]);
      expect(lastScroll.options).toEqual({ behavior: 'smooth', block: 'center', inline: 'center' });
      expect(lastScroll.el.classList.contains('highlighted')).toBe(true);
    });
  });

  it('starts at the last match on b/k/p and cycles backward with wrap-around', () => {
    const firstBackward = createPage(SIMPLE_ITEMS);
    const backwardKeys = [75, 80, 66];
    const expectedFromStart = ['item4', 'item3', 'item2'];
    backwardKeys.forEach((which, i) => {
      firstBackward.press(which);
      expect(firstBackward.highlightedIds()).toEqual([expectedFromStart[i]]);
    });

    const wrapBackward = createPage(SIMPLE_ITEMS);
    const sequence = ['item4', 'item3', 'item2', 'item1', 'item0', 'item4'];
    for (const expected of sequence) {
      wrapBackward.press(80);
      expect(wrapBackward.highlightedIds()).toEqual([expected]);
    }
    wrapBackward.press(75);
    expect(wrapBackward.highlightedIds()).toEqual(['item3']);
  });

  it('wraps backward from the first item after forward navigation reaches index 0', () => {
    const p = createPage(SIMPLE_ITEMS);
    p.press(78);
    expect(p.highlightedIds()).toEqual(['item0']);
    p.press(75);
    expect(p.highlightedIds()).toEqual(['item4']);
  });

  it('ignores keys outside the navigation key set without scrolling or highlighting', () => {
    const p = createPage(SIMPLE_ITEMS);
    for (const which of [0, 8, 9, 13, 27, 32, 65, 67, 77, 79]) {
      p.press(which);
    }
    expect(p.highlightedIds()).toEqual([]);
    expect(p.scrollCalls).toHaveLength(0);

    p.press(78);
    expect(p.highlightedIds()).toEqual(['item0']);
  });

  it('suppresses navigation while #fileSearch is focused and resumes once focus moves elsewhere', () => {
    const p = createPage(`<input type="search" id="fileSearch"><button id="otherBtn">go</button>${SIMPLE_ITEMS}`);
    const search = p.window.document.getElementById('fileSearch');
    const button = p.window.document.getElementById('otherBtn');

    search.focus();
    expect(p.window.document.activeElement).toBe(search);
    p.press(78);
    p.press(75);
    expect(p.highlightedIds()).toEqual([]);
    expect(p.scrollCalls).toHaveLength(0);

    button.focus();
    expect(p.window.document.activeElement).toBe(button);
    p.press(78);
    expect(p.highlightedIds()).toEqual(['item0']);

    search.focus();
    p.press(74);
    expect(p.highlightedIds()).toEqual(['item0']);
    expect(p.scrollCalls).toHaveLength(1);

    search.blur();
    p.press(74);
    expect(p.highlightedIds()).toEqual(['item1']);
  });

  it('still navigates when #fileSearch is not present in the document', () => {
    const p = createPage(SIMPLE_ITEMS);
    expect(p.window.document.getElementById('fileSearch')).toBeNull();
    p.press(78);
    expect(p.highlightedIds()).toEqual(['item0']);
    p.press(75);
    expect(p.highlightedIds()).toEqual(['item4']);
    p.press(78);
    expect(p.highlightedIds()).toEqual(['item0']);
    p.press(78);
    expect(p.highlightedIds()).toEqual(['item1']);
  });

  it('selects only low pct cells and non-nested coverage spans in document order', () => {
    const html = `
      <table><tbody><tr>
        <td class="file low" id="fileLow">src/a.js</td>
        <td class="pct high" id="pctHigh">100%</td>
        <td class="pct low" id="pctLow">42%</td>
        <td class="abs low" id="absLow">5/12</td>
      </tr></tbody></table>
      <pre>
<span class="cstat-no" id="statA">const a = 1;</span><span class="cbranch-no" id="branchB">if (a) {<span class="cstat-no" id="nestedStat">hidden()</span>}</span><span class="cstat-no" id="statC">call(<span class="fstat-no" id="nestedFn"><span class="cbranch-no" id="nestedBranch">cb</span></span>);</span><div><span class="fstat-no" id="fnD">fn</span></div>
      </pre>
    `;
    const p = createPage(html);
    const expectedOrder = ['pctLow', 'statA', 'branchB', 'statC', 'fnD'];
    const excludedIds = ['fileLow', 'pctHigh', 'absLow', 'nestedStat', 'nestedFn', 'nestedBranch'];

    for (let i = 0; i < expectedOrder.length * 2; i++) {
      p.press(78);
      expect(p.highlightedIds()).toEqual([expectedOrder[i % expectedOrder.length]]);
      for (const id of excludedIds) {
        expect(p.window.document.getElementById(id).classList.contains('highlighted')).toBe(false);
      }
    }
  });
});
