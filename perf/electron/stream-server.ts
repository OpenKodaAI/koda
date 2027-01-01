import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { defaultRoutes, startFakeProviderServer } from '../../test/fake-provider-http';

/** `W-stream` of L27 §5.1: tokens a second, and tokens before each call of a tool. */
const RATE = 100;
const TOOL_EVERY = 400;
/** A real vendor sends several tokens in one packet. */
const TICK_MS = 50;

const WORDS = 'the team reads each part of the plan and writes what changed in a short list'.split(
  ' ',
);
const base = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fake' };

/**
 * A provider that talks at the speed of a model until `until`. The sent time of some words is in
 * their text, `~1735689600000.1~`, so the page can tell how long a word took to the screen. This
 * file runs outside the Core: it uses the real clock.
 */
export async function startStreamServer() {
  const rest = await startFakeProviderServer(defaultRoutes);
  const open = new Set<ServerResponse>();
  let until = 0;
  let streams = 0;

  function talk(res: ServerResponse): void {
    streams += 1;
    open.add(res);
    res.once('close', () => open.delete(res));
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (delta: object, finish: string | null = null) =>
      res.write(
        `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
      );
    send({ role: 'assistant', content: '' });
    let sent = 0;
    const id = streams;
    const timer = setInterval(() => {
      if (!open.has(res)) return clearInterval(timer);
      const over = Date.now() > until;
      if (!over && sent < TOOL_EVERY) {
        const count = (RATE * TICK_MS) / 1_000;
        const words = Array.from({ length: count }, () => {
          const word = WORDS[++sent % WORDS.length] ?? '';
          return sent % 60 === 0 ? `${word}.\n\n` : `${word} `;
        });
        send({
          content: `${words.join('')}${sent % 20 === 0 ? `~${String(Date.now())}.${String(id % 10)}~ ` : ''}`,
        });
        return;
      }
      clearInterval(timer);
      if (!over)
        send({
          tool_calls: [
            {
              index: 0,
              id: `call_${String(id)}`,
              type: 'function',
              function: { name: 'list_dir', arguments: '{"path":"."}' },
            },
          ],
        });
      send({}, over ? 'stop' : 'tool_calls');
      res.end('data: [DONE]\n\n');
    }, TICK_MS);
  }

  const server = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (part: Buffer) => parts.push(part));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      if (req.url?.endsWith('/chat/completions') && body.includes('"tools"')) return talk(res);
      void fetch(`${rest.url}${req.url ?? '/'}`, {
        method: req.method ?? 'GET',
        headers: { 'content-type': 'application/json' },
        ...(req.method === 'POST' ? { body } : {}),
      }).then(async (answer) => {
        res.writeHead(answer.status, {
          'content-type': answer.headers.get('content-type') ?? 'text/plain',
        });
        res.end(Buffer.from(await answer.arrayBuffer()));
      });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    talkFor: (ms: number) => (until = Date.now() + ms),
    streams: () => streams,
    async close() {
      for (const res of open) res.destroy();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
      await rest.close();
    },
  };
}
