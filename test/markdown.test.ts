import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { extractMarkdownLast } from '../src/browser/markdown.js';
import { findBrowser } from '../src/browser/browser.js';

const browserPath = (() => {
  try {
    return findBrowser();
  } catch {
    return undefined;
  }
})();
const browserAvailable = browserPath !== undefined || existsSync(chromium.executablePath());

const PAGE = `
<div id="answer">
  <h2>Title</h2>
  <p>Some <strong>bold</strong> and <code>inline</code>.</p>
  <ol><li>one</li><li>two</li></ol>
  <ul><li>bullet</li></ul>
  <blockquote>quoted</blockquote>
  <table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>
  <pre><code class="language-js">const x = 1;</code></pre>
</div>`;

test('reconstructs headings, lists, quotes, tables and fenced code', { skip: !browserAvailable }, async () => {
  const browser = await chromium.launch({ headless: true, ...(browserPath ? { executablePath: browserPath } : {}) });
  try {
    const page = await browser.newPage();
    await page.setContent(PAGE);
    const markdown = await extractMarkdownLast(page.locator('#answer'));
    assert.ok(markdown.includes('## Title'), markdown);
    assert.ok(markdown.includes('**bold**'), markdown);
    assert.ok(markdown.includes('`inline`'), markdown);
    assert.ok(markdown.includes('1. one'), markdown);
    assert.ok(markdown.includes('2. two'), markdown);
    assert.ok(markdown.includes('- bullet'), markdown);
    assert.ok(markdown.includes('> quoted'), markdown);
    assert.ok(markdown.includes('| a | b |'), markdown);
    assert.ok(markdown.includes('| --- | --- |'), markdown);
    assert.ok(markdown.includes('```js\nconst x = 1;\n```'), markdown);
  } finally {
    await browser.close();
  }
});
