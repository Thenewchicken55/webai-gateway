import { readFileSync } from 'node:fs';
import type { Locator } from 'playwright';

/**
 * Chat UIs render markdown to HTML; reading .innerText/.textContent loses the
 * code-fence, heading and emphasis markers that clients like aider need to
 * parse a reply as an edit. The page-side extractor walks the live DOM and
 * rebuilds markdown from semantic tags.
 *
 * The body lives in `extract-markdown.page.js` and is compiled here with
 * `new Function`, never through Bun's transpiler: Bun rewrites named functions
 * to call a `__name(...)` helper that does not exist inside the page, which
 * makes `locator.evaluateAll` fail with "ReferenceError: __name is not
 * defined".
 */
const extractorSource = readFileSync(new URL('./extract-markdown.page.js', import.meta.url), 'utf8');

const extractMarkdownFn = new Function('elements', extractorSource) as (elements: Element[]) => string[];

export async function extractMarkdownAll(locator: Locator): Promise<string[]> {
  return locator.evaluateAll(extractMarkdownFn);
}

export async function extractMarkdownLast(locator: Locator): Promise<string> {
  const texts = await extractMarkdownAll(locator);
  return texts.at(-1) ?? '';
}
