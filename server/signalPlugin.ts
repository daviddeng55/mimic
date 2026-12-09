/**
 * Vite plugin: local signalling for the phone camera, on both `vite` (dev) and `vite preview`.
 *
 *   GET  /api/lan                      → { ips: [...], port, https }   (LAN addresses for the QR code)
 *   POST /api/signal/:room/offer|answer  body: { type, sdp, facing? }
 *   GET  /api/signal/:room/offer|answer  → 200 message | 204 not yet
 *
 * Everything stays in this process's memory; nothing is sent anywhere else.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { Plugin } from 'vite';
import { MAX_BODY, SignalError, SignalStore, type Slot } from '../src/net/signalStore.ts';

function lanIps(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces()))
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  // private ranges first (most likely to be the Wi-Fi the phone is on)
  const rank = (ip: string) => (ip.startsWith('192.168.') ? 0 : ip.startsWith('10.') ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(ip) ? 2 : 3);
  return out.sort((a, b) => rank(a) - rank(b));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((res, rej) => {
    let n = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      n += c.length;
      if (n > MAX_BODY) {
        rej(new SignalError(413, 'message too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => res(Buffer.concat(chunks).toString('utf8')));
    req.on('error', rej);
  });
}

function send(res: ServerResponse, status: number, body?: unknown): void {
  res.statusCode = status;
  res.setHeader('Cache-Control', 'no-store');
  if (body === undefined) return void res.end();
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

export function signalPlugin(): Plugin {
  const store = new SignalStore();
  const handler = (https: () => boolean, port: () => number | undefined) => async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/api/lan' && req.method === 'GET') return send(res, 200, { ips: lanIps(), port: port(), https: https() });
    const m = url.pathname.match(/^\/api\/signal\/([^/]+)\/(offer|answer)$/);
    if (!m) return next();
    const [, room, slot] = m;
    try {
      if (req.method === 'POST') {
        store.put(room, slot as Slot, await readBody(req));
        return send(res, 204);
      }
      if (req.method === 'GET') {
        const msg = store.get(room, slot as Slot);
        return msg ? send(res, 200, msg) : send(res, 204);
      }
      return send(res, 405, { error: 'method not allowed' });
    } catch (e) {
      const err = e as SignalError;
      return send(res, err.status ?? 500, { error: err.message });
    }
  };
  return {
    name: 'mimic-signal',
    configureServer(server) {
      server.middlewares.use(handler(() => !!server.config.server.https, () => server.config.server.port));
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler(() => !!server.config.preview.https, () => server.config.preview.port));
    },
  };
}
