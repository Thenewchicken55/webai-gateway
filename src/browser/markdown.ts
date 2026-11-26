import type { Locator } from 'playwright';

/**
 * Chat UIs render markdown to HTML; reading .innerText/.textContent loses
 * the code-fence and emphasis markers that clients like aider need to parse
 * a reply as an edit. This walks the live DOM in the page (not a string
 * parse) and reconstructs markdown from semantic tags, so a fenced code
 * block, bold text, or a list survives the round trip.
 *
 * Built via `new Function(...)` from a plain-JS source string rather than a
 * TS closure: Bun/tsx's transpiler rewrites nested named functions to call a
 * `__name(fn, "name")` helper for name preservation, and Playwright
 * serializes page functions via .toString() to ship them into the browser -
 * that helper call comes along in the text but the helper itself doesn't
 * exist in the page, producing "ReferenceError: __name is not defined".
 * `new Function` parses the body at runtime, never through Bun's static
 * transform, so its .toString() is clean; it's still a real Function object,
 * so Playwright calls it with the elements array the normal way (unlike
 * passing the string itself to evaluateAll, which evaluates it as a bare
 * expression instead of invoking it with the matched elements).
 */
const extractMarkdownFn = new Function('elements', `return elements.map((root) => {
  function findLanguage(pre) {
    for (let ancestor = pre.parentElement, hops = 0; ancestor && hops < 5; ancestor = ancestor.parentElement, hops++) {
      const label = Array.from(ancestor.querySelectorAll('.capitalize')).find((el) => !pre.contains(el));
      if (label && label.textContent && label.textContent.trim()) return label.textContent.trim().toLowerCase();
    }
    return '';
  }
  function children(element) {
    return Array.from(element.childNodes).map(convert).join('');
  }
  function convert(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const element = node;
    switch (element.tagName.toLowerCase()) {
      case 'pre': {
        const code = element.querySelector('code') || element;
        return '\\n\`\`\`' + findLanguage(element) + '\\n' + (code.textContent || '').replace(/\\n+$/, '') + '\\n\`\`\`\\n';
      }
      case 'code':
        return element.closest('pre') ? children(element) : '\`' + children(element) + '\`';
      case 'strong': case 'b':
        return '**' + children(element) + '**';
      case 'em': case 'i':
        return '*' + children(element) + '*';
      case 'li':
        return '- ' + children(element) + '\\n';
      case 'br':
        return '\\n';
      case 'button': case 'svg':
        return '';
      case 'span':
        return element.classList && element.classList.contains('capitalize') ? '' : children(element);
      case 'p': case 'div': case 'ul': case 'ol':
        return children(element) + '\\n\\n';
      case 'a': {
        const href = element.getAttribute('href');
        return href ? '[' + children(element) + '](' + href + ')' : children(element);
      }
      default:
        return children(element);
    }
  }
  return convert(root).replace(/\\n{3,}/g, '\\n\\n').trim();
});`) as (elements: Element[]) => string[];

export async function extractMarkdownAll(locator: Locator): Promise<string[]> {
  return locator.evaluateAll(extractMarkdownFn);
}

export async function extractMarkdownLast(locator: Locator): Promise<string> {
  const texts = await extractMarkdownAll(locator);
  return texts.at(-1) ?? '';
}
