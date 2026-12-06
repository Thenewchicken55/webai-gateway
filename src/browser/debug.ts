import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page } from 'playwright';
import { config } from '../config.js';
import type { ProviderId } from '../providers.js';
import { peekPage } from './browser.js';

const MAX_DOM_CHARS = 300_000;

const domFn = new Function(`const root = document.documentElement && document.documentElement.cloneNode(true);
if (!root) return '';
root.querySelectorAll('script,style,svg,link,noscript').forEach((node) => node.remove());
return root.outerHTML.slice(0, ${MAX_DOM_CHARS});`) as () => string;

const stamp = () =>
  new Date()
    .toISOString()
    .replace(/\.\d+Z$/, '')
    .replace(/[:T]/g, '-');

/**
 * Writes `debug/<time>-<site>-<reason>/{screenshot.png,dom.html,meta.json}`.
 * Artifacts can contain conversation and account data, so the directory is
 * created mode 700 and is git-ignored.
 */
export async function writeArtifacts(
  page: Page,
  providerId: string,
  reason: string,
  selectorReport?: unknown,
  debugDir = config.debugDir,
): Promise<string | null> {
  try {
    const safeReason = reason.replace(/[^a-z0-9_.-]+/gi, '_').slice(0, 40);
    const dir = path.join(debugDir, `${stamp()}-${providerId}-${safeReason}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(debugDir, 0o700);
      chmodSync(dir, 0o700);
    } catch {
      /* mode is best effort */
    }
    const meta: Record<string, unknown> = { site: providerId, reason, time: new Date().toISOString() };
    try {
      meta.url = page.url();
      meta.title = await page.title();
    } catch (error) {
      meta.meta_error = String(error);
    }
    try {
      await page.screenshot({ path: path.join(dir, 'screenshot.png'), timeout: 8_000 });
    } catch (error) {
      meta.screenshot_error = String(error);
    }
    try {
      writeFileSync(path.join(dir, 'dom.html'), (await page.evaluate(domFn)) ?? '');
    } catch (error) {
      meta.dom_error = String(error);
    }
    if (selectorReport !== undefined) meta.selectors = selectorReport;
    writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
    return dir;
  } catch {
    return null;
  }
}

/** Captures the provider's already-running page, if there is one. */
export async function captureArtifacts(
  providerId: string,
  reason: string,
  selectorReport?: unknown,
  profile?: string,
): Promise<string | null> {
  const page = await peekPage(providerId as ProviderId, profile);
  if (!page) return null;
  return writeArtifacts(page, providerId, reason, selectorReport);
}
