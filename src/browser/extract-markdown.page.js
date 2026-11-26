// Body of a page function, not a module: markdown.ts reads this file and
// compiles it with new Function('elements', source). Keeping it as plain JS
// avoids Bun's transpiler rewriting named functions to call a `__name` helper
// that does not exist inside the page.
return elements.map((root) => {
  const SKIP = { SCRIPT: 1, STYLE: 1, SVG: 1, BUTTON: 1, NOSCRIPT: 1, TEXTAREA: 1, INPUT: 1 };
  const inline = (node, pre) => Array.from(node.childNodes).map((child) => walk(child, pre)).join('');
  const language = (pre) => {
    const code = pre.querySelector('code');
    const match = code && (code.className || '').match(/language-([\w+#-]+)/);
    if (match) return match[1];
    for (let ancestor = pre.parentElement, hops = 0; ancestor && hops < 5; ancestor = ancestor.parentElement, hops++) {
      const label = Array.from(ancestor.querySelectorAll('.capitalize')).find((element) => !pre.contains(element) && element.textContent && element.textContent.trim());
      if (label) return label.textContent.trim().toLowerCase();
    }
    return '';
  };
  const walk = (node, pre) => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent || '';
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const element = node;
    const tag = element.tagName.toLowerCase();
    if (SKIP[element.tagName] || element.classList.contains('katex-html')) return '';
    if (element.getAttribute('aria-hidden') === 'true' && !(element.textContent || '').trim()) return '';
    if (tag === 'br') return '\n';
    if (tag === 'pre') {
      const code = element.querySelector('code') || element;
      const text = (code.textContent || '').replace(/\n+$/, '');
      return '\n\n```' + language(element) + '\n' + text + '\n```\n\n';
    }
    if (tag === 'code') return element.closest('pre') ? inline(element, true) : '`' + (element.textContent || '') + '`';
    if (/^h[1-6]$/.test(tag)) return '\n\n' + '#'.repeat(Number(tag[1])) + ' ' + inline(element, pre).trim() + '\n\n';
    if (tag === 'strong' || tag === 'b') return '**' + inline(element, pre) + '**';
    if (tag === 'em' || tag === 'i') return '*' + inline(element, pre) + '*';
    if (tag === 'a') {
      const href = element.getAttribute('href');
      const text = inline(element, pre);
      return href && text.trim() ? '[' + text + '](' + href + ')' : text;
    }
    if (tag === 'li') {
      const parent = element.parentElement;
      const ordered = parent && parent.tagName.toLowerCase() === 'ol';
      const index = parent ? Array.prototype.indexOf.call(parent.children, element) + 1 : 0;
      return '\n' + (ordered ? index + '. ' : '- ') + inline(element, pre).trim().replace(/\n/g, '\n  ');
    }
    if (tag === 'ul' || tag === 'ol') return '\n' + inline(element, pre) + '\n';
    if (tag === 'blockquote') {
      const text = inline(element, pre).trim();
      return '\n\n' + text.split('\n').map((line) => '> ' + line).join('\n') + '\n\n';
    }
    if (tag === 'table') {
      const rows = Array.from(element.querySelectorAll('tr')).map((row) => '| ' + Array.from(row.children).map((cell) => (cell.textContent || '').trim().split('|').join(String.fromCharCode(92) + '|')).join(' | ') + ' |');
      if (rows.length > 1) {
        const columns = (rows[0].match(/\|/g) || []).length - 1;
        rows.splice(1, 0, '|' + ' --- |'.repeat(columns));
      }
      return '\n\n' + rows.join('\n') + '\n\n';
    }
    if (tag === 'hr') return '\n\n---\n\n';
    if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article') return '\n\n' + inline(element, pre).trim() + '\n\n';
    if (tag === 'span' && element.classList.contains('capitalize')) return '';
    return inline(element, pre);
  };
  return walk(root, false).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
});
