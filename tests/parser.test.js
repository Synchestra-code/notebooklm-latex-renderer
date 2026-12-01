'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const { containsPotentialMath, splitMathSegments } = require(path.join(ROOT, 'math_parser.js'));

function loadBundledKatexWithMhchem() {
  const sandbox = {
    console,
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  const katexCode = fs.readFileSync(path.join(ROOT, 'katex/katex.min.js'), 'utf8');
  const mhchemCode = fs.readFileSync(path.join(ROOT, 'katex/mhchem.min.js'), 'utf8');
  vm.runInContext(katexCode, sandbox);
  vm.runInContext(mhchemCode, sandbox);
  return sandbox.katex;
}

test('manifest.json is strict valid JSON and all referenced files exist', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(raw);

  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.content_scripts.length > 0);

  const matches = manifest.content_scripts[0].matches;
  assert.ok(matches.includes('https://notebook.google.com/*'), 'Must match notebook.google.com');
  assert.ok(matches.includes('https://notebooklm.google.com/*'), 'Must match legacy notebooklm.google.com');

  const filesToCheck = [
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    ...manifest.content_scripts[0].css,
    ...manifest.content_scripts[0].js,
    'katex/LICENSE',
    'LICENSE',
  ];

  for (const relPath of filesToCheck) {
    const fullPath = path.join(ROOT, relPath);
    assert.ok(fs.existsSync(fullPath), `Missing file referenced by manifest: ${relPath}`);
  }

  const fontsDir = path.join(ROOT, 'katex/fonts');
  const woff2Files = fs.readdirSync(fontsDir).filter((f) => f.endsWith('.woff2'));
  assert.ok(woff2Files.length >= 20, `Expected >=20 KaTeX woff2 fonts, found ${woff2Files.length}`);
});

test('parses inline $, display $$, \\(...\\), and \\[...\\]', () => {
  const input = 'Inline $E = mc^2$, alt \\(a^2 + b^2 = c^2\\), display $$\\int_0^1 x\\,dx$$ and \\[\\sum_{i=1}^n i\\].';
  const segments = splitMathSegments(input);
  const mathSegments = segments.filter((s) => s.type === 'math');

  assert.equal(mathSegments.length, 4);
  assert.deepEqual(
    mathSegments.map((s) => ({ value: s.value, display: s.display })),
    [
      { value: 'E = mc^2', display: false },
      { value: 'a^2 + b^2 = c^2', display: false },
      { value: '\\int_0^1 x\\,dx', display: true },
      { value: '\\sum_{i=1}^n i', display: true },
    ]
  );
});

test('Issue #2: parses and renders fractions with KaTeX v0.19.1', () => {
  const katex = loadBundledKatexWithMhchem();
  const input = 'Charles Law: $\\frac{V_1}{T_1} = \\frac{V_2}{T_2}$ holds at constant pressure.';
  const segments = splitMathSegments(input);
  const math = segments.find((s) => s.type === 'math');

  assert.ok(math, 'Fraction should be detected as math');
  assert.equal(math.value, '\\frac{V_1}{T_1} = \\frac{V_2}{T_2}');

  const html = katex.renderToString(math.value, { displayMode: false, throwOnError: true });
  assert.ok(html.includes('mfrac'), 'Rendered KaTeX output should contain fraction layout (.mfrac)');
  assert.ok(
    html.includes('<annotation encoding="application/x-tex">\\frac{V_1}{T_1} = \\frac{V_2}{T_2}</annotation>'),
    'Rendered KaTeX output should include x-tex annotation for Click-to-Copy'
  );
});

test('parses and renders mhchem chemistry and unit macros (standalone & delimited)', () => {
  const katex = loadBundledKatexWithMhchem();
  const input = 'Reaktion: \\ce{Fe^{2+} + 2OH- -> Fe(OH)2} bei \\pu{298 K} und $\\ce{2H2 + O2 -> 2H2O}$.';
  const segments = splitMathSegments(input);
  const math = segments.filter((s) => s.type === 'math');

  assert.equal(math.length, 3);
  assert.equal(math[0].value, '\\ce{Fe^{2+} + 2OH- -> Fe(OH)2}');
  assert.equal(math[1].value, '\\pu{298 K}');
  assert.equal(math[2].value, '\\ce{2H2 + O2 -> 2H2O}');

  for (const m of math) {
    const html = katex.renderToString(m.value, { displayMode: false, throwOnError: true });
    assert.ok(html.includes('katex-html'), `mhchem should render ${m.value}`);
  }
});

test('does not misparse currency amounts or escaped dollars as math', () => {
  const currencyCases = [
    'Das kostet $5 und jenes $10.',
    'Price range: $5-$10 per month.',
    'Budget is $1,200.50 with tax $96.04.',
    'Exchange rate US$100 equals C$135.',
    'Escaped \\$x + y\\$ stays literal.',
    'Space after $ 5 + 3 $ stays literal.',
  ];

  for (const text of currencyCases) {
    const segments = splitMathSegments(text);
    const mathSegments = segments.filter((s) => s.type === 'math');
    assert.equal(mathSegments.length, 0, `False positive on currency/literal: "${text}"`);
  }
});

test('unmatched single dollar does not swallow across blank lines', () => {
  const input = 'An unmatched $50 item.\n\nSecond paragraph with $x^2$ formula.';
  const segments = splitMathSegments(input);
  const mathSegments = segments.filter((s) => s.type === 'math');

  assert.equal(mathSegments.length, 1);
  assert.equal(mathSegments[0].value, 'x^2');
});

test('respects enableSingleDollar and enableMhchem toggles', () => {
  const text = 'Math $x+1$ and chem \\ce{H2O} and alt \\(y^2\\).';
  const noSingle = splitMathSegments(text, { enableSingleDollar: false, enableMhchem: true })
    .filter((s) => s.type === 'math')
    .map((s) => s.value);
  assert.deepEqual(noSingle, ['\\ce{H2O}', 'y^2']);

  const noChem = splitMathSegments(text, { enableSingleDollar: true, enableMhchem: false })
    .filter((s) => s.type === 'math')
    .map((s) => s.value);
  assert.deepEqual(noChem, ['x+1', 'y^2']);

  assert.equal(containsPotentialMath('Plain text without math'), false);
});

test('Issue #3 stress test: 300,000-word formula-heavy text parses quickly without hanging', () => {
  const chunk = 'Lorem ipsum dolor sit amet $\\frac{V_1}{T_1} = \\frac{V_2}{T_2}$ consectetur adipiscing elit \\ce{H2O} costs $5 and $10. ';
  // ~18 words per chunk -> 17,000 chunks ≈ 306,000 words
  const paragraphs = Array.from({ length: 17000 }, () => chunk);

  const start = performance.now();
  let mathCount = 0;
  for (const p of paragraphs) {
    const segs = splitMathSegments(p);
    for (const s of segs) {
      if (s.type === 'math') mathCount++;
    }
  }
  const elapsedMs = performance.now() - start;

  assert.equal(mathCount, 34000);
  assert.ok(elapsedMs < 2000, `Expected <2000ms for 300k words, took ${elapsedMs.toFixed(1)}ms`);
});
