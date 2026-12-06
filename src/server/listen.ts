// Bun's own HTTP server. Bun is the runtime (DECISIONS D2), so the gateway
// needs no Node adapter; @hono/node-server was removed because Bun's
// auto-install could resolve it to a 2.x build that cannot load (see
// KNOWN_ISSUES "Cannot find module 'hono/ws'").

type FetchHandler = (request: Request) => Response | Promise<Response>;

interface BunServer {
  readonly hostname: string;
  readonly port: number;
  stop(closeActiveConnections?: boolean): void;
}

interface BunRuntime {
  serve(options: { fetch: FetchHandler; hostname: string; port: number; idleTimeout: number }): BunServer;
}

export interface Listening {
  url: string;
  stop: () => void;
}

export const listen = (fetch: FetchHandler, hostname: string, port: number): Listening => {
  const bun = (globalThis as { Bun?: BunRuntime }).Bun;
  if (!bun) throw new Error('webai-gateway runs on Bun. Start it with `bun start`.');
  // idleTimeout 0: a turn can sit silent for minutes while the site thinks;
  // Bun's default (10 s) would cut those requests and streams off.
  const server = bun.serve({ fetch, hostname, port, idleTimeout: 0 });
  const host = server.hostname.includes(':') ? `[${server.hostname}]` : server.hostname;
  return { url: `http://${host}:${server.port}`, stop: () => server.stop(true) };
};
