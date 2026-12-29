import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM } from 'jsdom';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PRETTIFY_CODE = readFileSync(resolve(ROOT, 'coverage/prettify.js'), 'utf8');

function createPrettifyWindow(bodyHtml = '') {
  const dom = new JSDOM(`<!doctype html><html><body>${bodyHtml}</body></html>`, {
    runScripts: 'outside-only',
    url: 'https://example.test/coverage/src/file.html',
  });
  dom.window.eval(PRETTIFY_CODE);
  return dom.window;
}

function escapeHtml(source) {
  return source.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function highlightFragment(w, html) {
  const container = w.document.createElement('div');
  container.innerHTML = html;
  return container;
}

function textsOf(container, selector) {
  return [...container.querySelectorAll(selector)].map((el) => el.textContent);
}

describe('coverage code prettify', () => {
  it('highlights JavaScript tokens and escapes HTML-sensitive source without creating elements', () => {
    const w = createPrettifyWindow();
    const source = 'const s = "<script>a</script>"; // comment\nif (s) return 42;';
    const container = highlightFragment(w, w.prettyPrintOne(escapeHtml(source), 'js', false));

    expect(container.textContent).toBe(source);
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelectorAll('span.kwd').length).toBeGreaterThanOrEqual(3);
    expect(textsOf(container, 'span.kwd')).toEqual(['const', 'if', 'return']);
    expect(textsOf(container, 'span.str')).toEqual(['"<script>a</script>"']);
    expect(textsOf(container, 'span.com')).toEqual(['// comment']);
    expect(textsOf(container, 'span.lit')).toEqual(['42']);
  });

  it('preserves exact source characters across multi-line and unicode input round trips', () => {
    const w = createPrettifyWindow();
    const sources = [
      'let café = "naïve → done";\n\treturn café.length;',
      'function pad(s) {\n\n  return s ?? "default";\n}',
      'const re = /a<b>&c/gi; // trailing comment',
    ];
    for (const source of sources) {
      for (const lang of ['js', 'java']) {
        const container = highlightFragment(w, w.prettyPrintOne(escapeHtml(source), lang, false));
        expect(container.textContent).toBe(source);
      }
    }
  });

  it('applies CSS, JSON, and Python language lexers with their token classes', () => {
    const w = createPrettifyWindow();

    const css = highlightFragment(
      w,
      w.prettyPrintOne('.btn { color: #ff0000; margin: 10px; } /* note */', 'css', false)
    );
    expect(css.textContent).toBe('.btn { color: #ff0000; margin: 10px; } /* note */');
    expect(textsOf(css, 'span.lit')).toEqual(['#ff0000', '10px']);
    expect(textsOf(css, 'span.com')).toEqual(['/* note */']);
    expect(textsOf(css, 'span.kwd')).toContain('color');

    const jsonSource = '{"name": "loop", "on": true, "off": null, "n": 12}';
    const json = highlightFragment(w, w.prettyPrintOne(escapeHtml(jsonSource), 'json', false));
    expect(json.textContent).toBe(jsonSource);
    expect(textsOf(json, 'span.str')).toEqual(['"name"', '"loop"', '"on"', '"off"', '"n"']);
    expect(textsOf(json, 'span.kwd')).toEqual(['true', 'null']);
    expect(textsOf(json, 'span.lit')).toEqual(['12']);

    const pySource = 'def loop(n):\n    # tick\n    return True if n > 0 else None';
    const py = highlightFragment(w, w.prettyPrintOne(escapeHtml(pySource), 'py', false));
    expect(py.textContent).toBe(pySource);
    expect(textsOf(py, 'span.kwd')).toEqual(expect.arrayContaining(['def', 'return', 'True', 'if', 'else', 'None']));
    expect(textsOf(py, 'span.com')).toEqual(['# tick']);
  });

  it('highlights HTML tags, attributes, comments, and embedded script blocks from escaped markup', () => {
    const w = createPrettifyWindow();
    const htmlSource = '<button type="button">Go & Stop</button><!-- toggle -->';
    const container = highlightFragment(w, w.prettyPrintOne(escapeHtml(htmlSource), 'html', false));

    expect(container.textContent).toBe(htmlSource);
    expect(textsOf(container, 'span.tag')).toEqual(['<button', '>', '</button>']);
    expect(textsOf(container, 'span.atn')).toEqual(['type']);
    expect(textsOf(container, 'span.atv')).toEqual(['"button"']);
    expect(textsOf(container, 'span.com')).toEqual(['<!-- toggle -->']);
    expect(container.querySelector('button')).toBeNull();

    const scriptSource = '<script>if (ok) run();</script>';
    const scriptContainer = highlightFragment(
      w,
      w.prettyPrintOne(escapeHtml(scriptSource), 'html', false)
    );
    expect(scriptContainer.textContent).toBe(scriptSource);
    expect(textsOf(scriptContainer, 'span.kwd')).toEqual(['if']);
    expect(textsOf(scriptContainer, 'span.tag')).toEqual(['<script>', '</script>']);
  });

  it('falls back to markup or code auto-detection for unregistered language extensions', () => {
    const w = createPrettifyWindow();

    const markup = highlightFragment(
      w,
      w.prettyPrintOne(escapeHtml('<p id="x">hi</p>'), 'no-such-lang-xyz', false)
    );
    expect(markup.textContent).toBe('<p id="x">hi</p>');
    expect(markup.querySelectorAll('span.tag').length).toBeGreaterThan(0);
    expect(textsOf(markup, 'span.atn')).toEqual(['id']);

    const code = highlightFragment(
      w,
      w.prettyPrintOne(escapeHtml('if (a) { return 1; }'), 'no-such-lang-xyz', false)
    );
    expect(code.textContent).toBe('if (a) { return 1; }');
    expect(textsOf(code, 'span.kwd')).toEqual(['if', 'return']);
  });

  it('wraps output in ordered line lists with start offset, zebra classes, and blank-line placeholders', () => {
    const w = createPrettifyWindow();

    const blankLines = highlightFragment(w, w.prettyPrintOne('a\n\nb', 'js', 1));
    const ol = blankLines.querySelector('ol.linenums');
    expect(ol).not.toBeNull();
    const items = [...ol.querySelectorAll('li')];
    expect(items).toHaveLength(3);
    expect(items[0].getAttribute('value')).toBe('1');
    expect(items[0].className).toBe('L0');
    expect(items[1].hasAttribute('value')).toBe(false);
    expect(items[1].className).toBe('L1');
    expect(items[1].textContent).toBe('\u00a0');
    expect(items[2].className).toBe('L2');

    const offsetItems = [
      ...highlightFragment(w, w.prettyPrintOne('l1\nl2\nl3', 'js', 9)).querySelectorAll('li')
    ];
    expect(offsetItems.map((li) => li.className)).toEqual(['L8', 'L9', 'L0']);
    expect(offsetItems[0].getAttribute('value')).toBe('9');

    const unnumbered = highlightFragment(w, w.prettyPrintOne('a\nb', 'js', false));
    expect(unnumbered.querySelector('ol')).toBeNull();
    expect(unnumbered.textContent).toBe('a\nb');
  });

  it('leaves nocode spans untouched and excludes them from token highlighting', () => {
    const w = createPrettifyWindow();
    const input = '<span class="nocode">const SKIP = true;</span>const real = 1;';
    const container = highlightFragment(w, w.prettyPrintOne(input, 'js', false));

    const nocode = container.querySelector('span.nocode');
    expect(nocode).not.toBeNull();
    expect(nocode.innerHTML).toBe('const SKIP = true;');
    expect(nocode.querySelectorAll('span')).toHaveLength(0);

    expect(textsOf(container, 'span.kwd')).toEqual(['const']);
    expect(textsOf(container, 'span.lit')).toEqual(['1']);
  });

  it('registers custom lexers and refuses to override built-in language handlers', () => {
    const w = createPrettifyWindow();

    w.PR.registerLangHandler(
      w.PR.createSimpleLexer(
        [[w.PR.PR_PLAIN, /^[ \t\n]+/, null, ' \t\n']],
        [
          [w.PR.PR_KEYWORD, /^begin\b/],
          [w.PR.PR_STRING, /^'[^']*'/],
          [w.PR.PR_COMMENT, /^--[^\n]*/],
          [w.PR.PR_PLAIN, /^[A-Za-z0-9_]+/],
          [w.PR.PR_PUNCTUATION, /^[^\sA-Za-z0-9_]+/],
        ]
      ),
      ['zzmini']
    );

    const customSource = "begin 'hi' -- note";
    const custom = highlightFragment(
      w,
      w.prettyPrintOne(escapeHtml(customSource), 'zzmini', false)
    );
    expect(custom.textContent).toBe(customSource);
    expect(textsOf(custom, 'span.kwd')).toEqual(['begin']);
    expect(textsOf(custom, 'span.str')).toEqual(["'hi'"]);
    expect(textsOf(custom, 'span.com')).toEqual(['-- note']);

    w.PR.registerLangHandler(
      w.PR.sourceDecorator({ keywords: 'magicword', hashComments: true }),
      ['zzdecorated']
    );
    const decorated = highlightFragment(
      w,
      w.prettyPrintOne(escapeHtml('magicword x # magicword'), 'zzdecorated', false)
    );
    expect(textsOf(decorated, 'span.kwd')).toEqual(['magicword']);
    expect(textsOf(decorated, 'span.com')).toEqual(['# magicword']);

    const warnings = [];
    w.console.warn = (...args) => { warnings.push(args); };
    let fakeCalls = 0;
    const fakeLexer = () => { fakeCalls += 1; };
    w.PR.registerLangHandler(fakeLexer, ['js']);

    expect(warnings).toHaveLength(1);
    expect(warnings[0].join(' ')).toContain('js');
    expect(fakeCalls).toBe(0);

    const jsAfter = highlightFragment(w, w.prettyPrintOne(escapeHtml('const a = 1;'), 'js', false));
    expect(textsOf(jsAfter, 'span.kwd')).toEqual(['const']);
    expect(textsOf(jsAfter, 'span.lit')).toEqual(['1']);
  });

  it('prettyPrint highlights Istanbul coverage spans in place without stripping coverage markers', async () => {
    const originalLine1 = '<span class="cstat-no" title="statement not covered">const CACHE = \'x\';</span>';
    const originalLine2 = '<span class="branch-0 cbranch-no" title="branch not covered">if (ok) return;</span>';
    const w = createPrettifyWindow(
      `<pre class="prettyprint lang-js" id="cov">${originalLine1}\n${originalLine2}</pre>` +
        '<pre id="plain"><span class="cstat-no">untouched</span></pre>'
    );

    await new Promise((resolveDone) => w.prettyPrint(resolveDone));

    const cov = w.document.getElementById('cov');
    const cstat = cov.querySelector('span.cstat-no');
    const cbranch = cov.querySelector('span.branch-0.cbranch-no');
    expect(cstat).not.toBeNull();
    expect(cbranch).not.toBeNull();
    expect(cstat.getAttribute('title')).toBe('statement not covered');
    expect(cbranch.getAttribute('title')).toBe('branch not covered');

    expect(cov.textContent).toBe("const CACHE = 'x';\nif (ok) return;");
    expect(textsOf(cstat, 'span.kwd')).toEqual(['const']);
    expect(textsOf(cstat, 'span.str')).toEqual(["'x'"]);
    expect(textsOf(cbranch, 'span.kwd')).toEqual(['if', 'return']);

    const plain = w.document.getElementById('plain');
    expect(plain.innerHTML).toBe('<span class="cstat-no">untouched</span>');
  });

  it('prettyPrint supports language- aliases, child code lang classes, and linenums class offsets', async () => {
    const w = createPrettifyWindow(
      '<pre class="prettyprint language-js" id="pAlias">function f() { return 1; }</pre>' +
        '<pre class="prettyprint" id="pChild"><code class="lang-js">return 2;</code></pre>' +
        '<pre class="prettyprint lang-js linenums:5" id="pNums"><span class="nocode"># header</span>\nreturn 3;\n</pre>'
    );

    await new Promise((resolveDone) => w.prettyPrint(resolveDone));

    const pAlias = w.document.getElementById('pAlias');
    expect(pAlias.textContent).toBe('function f() { return 1; }');
    expect(textsOf(pAlias, 'span.kwd')).toEqual(['function', 'return']);

    const pChild = w.document.getElementById('pChild');
    expect(pChild.textContent).toBe('return 2;');
    expect(textsOf(pChild, 'span.kwd')).toEqual(['return']);
    expect(textsOf(pChild, 'span.lit')).toEqual(['2']);

    const pNums = w.document.getElementById('pNums');
    const items = [...pNums.querySelectorAll('ol.linenums > li')];
    expect(items).toHaveLength(2);
    expect(items[0].getAttribute('value')).toBe('5');
    expect(items[0].className).toBe('L4');
    expect(items[0].querySelector('span.nocode').textContent).toBe('# header');
    expect(items[1].hasAttribute('value')).toBe(false);
    expect(items[1].className).toBe('L5');
    expect(textsOf(items[1], 'span.kwd')).toEqual(['return']);
  });
});
