import { randomUUID } from 'node:crypto';
import { config } from './config.js';

/**
 * One JSON object per line on stdout. Prompts and replies are never included:
 * a log line that contains message text is a data leak waiting to happen.
 */
export const newRequestId = () => `req_${randomUUID().replaceAll('-', '').slice(0, 20)}`;

export function logEvent(event: Record<string, unknown>): void {
  if (config.logLevel === 'silent') return;
  process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), ...event })}\n`);
}
