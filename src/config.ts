import path from 'node:path';

const bool = (value: string | undefined, fallback: boolean) =>
  value === undefined ? fallback : ['true', '1', 'yes'].includes(value.toLowerCase());

const positiveInt = (value: string | undefined, fallback: number) => {
  const parsed = Number(value ?? fallback);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

export const config = {
  host: process.env.HOST ?? '127.0.0.1',
  port: positiveInt(process.env.PORT, 8787),
  headless: bool(process.env.HEADLESS, false),
  profileDir: path.resolve(process.env.PROFILE_DIR ?? './playwright-profile'),
  executablePath: process.env.BROWSER_EXECUTABLE_PATH,
  apiKey: process.env.API_KEY?.trim() || undefined,
  requestTimeoutMs: positiveInt(process.env.REQUEST_TIMEOUT_MS, 120_000),
  maxBodyBytes: positiveInt(process.env.MAX_BODY_BYTES, 2_000_000),
  maxMessages: positiveInt(process.env.MAX_MESSAGES, 128),
  maxMessageChars: positiveInt(process.env.MAX_MESSAGE_CHARS, 200_000),
  composerMaxChars: positiveInt(process.env.COMPOSER_MAX_CHARS, 8_000),
};
