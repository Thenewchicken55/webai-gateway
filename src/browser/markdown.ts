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

/** Markdown the extractor closes at the end of a snapshot: emphasis, code, links and table pipes. */
const TRAILING_MARKUP_RE = /[*_~`)\]|]\s*$/;

/**
 * The part of a reply snapshot that is safe to stream as an append-only SSE delta.
 *
 * The extractor rebuilds markdown from the live DOM, so every snapshot closes
 * its open spans: `Hello **wor**` becomes `Hello **world**` as text arrives, and
 * a code block's closing fence moves down as lines are added. Text that ends in
 * such a closing marker may still grow, so the last word and the whitespace
 * before it are held back until something plain follows or the reply finishes.
 * Plain text streams unchanged.
 */
export function stableStreamPrefix(text: string): string {
  if (!TRAILING_MARKUP_RE.test(text)) return text;
  const lastWord = text.search(/\s+\S*\s*$/);
  return lastWord === -1 ? '' : text.slice(0, lastWord);
}
