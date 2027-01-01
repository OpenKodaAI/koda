import { expect, it } from 'vitest';
import { KodaError } from '../../kernel';
import type { BridgeVendor } from '../../work/bridges';
import { bridgeApi } from './m7-bridge-api';

const TOKEN: Record<BridgeVendor, string> = {
  telegram: '123:made-up',
  discord: 'made-up',
  whatsapp: 'made-up',
};
const signal = new AbortController().signal;

function api(vendor: BridgeVendor, answer: () => Response | Promise<Response>) {
  const sent: { request: Request; origins: readonly string[] | undefined }[] = [];
  const vendorApi = bridgeApi(
    {
      credential: () => Promise.resolve(TOKEN[vendor]),
      transport: {
        async send(request, scope) {
          sent.push({ request, origins: 'origins' in scope ? scope.origins : undefined });
          return answer();
        },
      },
    },
    vendor,
    'acc_1',
  );
  return { sent, api: vendorApi };
}
async function read(stream: AsyncIterable<unknown>): Promise<number> {
  let size = 0;
  for await (const chunk of stream) size += (chunk as Uint8Array).byteLength;
  return size;
}

it.each([
  ['telegram', '../../bot1/getMe'],
  ['telegram', 'photos//x.jpg'],
  ['telegram', './x.jpg'],
  ['discord', 'https://cdn.discordapp.com.example.org/a.png'],
  ['discord', 'http://cdn.discordapp.com/a.png'],
  ['discord', 'https://user@cdn.discordapp.com/a.png'],
  ['discord', 'https://127.0.0.1/a.png'],
  ['whatsapp', 'https://graph.example.org/a'],
  ['whatsapp', 'not an address'],
] as const)('L18 AC 60: %s hands over no file from %s', async (vendor, ref) => {
  const { api: one, sent } = api(vendor, () => new Response('x'));
  await expect(one.fetch(ref, 10, signal)).rejects.toMatchObject({
    code: 'integrations.host_not_allowed',
  });
  expect(sent).toEqual([]);
});

it('L18 AC 60: a file comes from the one host of the vendor, and Discord gets no token for it', async () => {
  const discord = api('discord', () => new Response('12345'));
  expect(
    await read(await discord.api.fetch('https://cdn.discordapp.com/a/b.png?x=1', 5, signal)),
  ).toBe(5);
  expect(discord.sent[0]?.origins).toEqual(['https://cdn.discordapp.com']);
  expect(discord.sent[0]?.request.headers.get('authorization')).toBeNull();
  const telegram = api('telegram', () => new Response('1'));
  await telegram.api.fetch('photos/a b.jpg', 5, signal);
  expect(telegram.sent[0]?.request.url).toBe(
    'https://api.telegram.org/file/bot123:made-up/photos/a%20b.jpg',
  );
});

it('L18 AC 60: the bytes are counted, whatever the vendor says about the size', async () => {
  const body = () =>
    new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(8));
        controller.enqueue(new Uint8Array(8));
        controller.close();
      },
    });
  const said = api('discord', () => new Response('x', { headers: { 'content-length': '11' } }));
  const ref = 'https://cdn.discordapp.com/a.png';
  await expect(said.api.fetch(ref, 10, signal)).rejects.toMatchObject({ code: 'net.too_large' });
  const silent = api('discord', () => new Response(body()));
  await expect(read(await silent.api.fetch(ref, 10, signal))).rejects.toMatchObject({
    code: 'net.too_large',
  });
  // A redirect is an answer without a file: nobody goes after it.
  const moved = api(
    'discord',
    () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }),
  );
  await expect(moved.api.fetch(ref, 10, signal)).rejects.toMatchObject({
    code: 'net.unreachable',
  });
  expect(moved.sent).toHaveLength(1);
});

it('L18 AC 60: a write without an answer is uncertain, and no error has the token', async () => {
  const cut = api('telegram', () => {
    throw new Error(`failed at https://api.telegram.org/bot${TOKEN.telegram}/sendMessage`);
  });
  const write = cut.api.call({ path: '/sendMessage', method: 'POST', json: {}, signal });
  const error: unknown = await write.catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(KodaError);
  expect(error).toMatchObject({ code: 'run.outcome_unknown' });
  expect(`${String(error)}${JSON.stringify(error)}${(error as Error).stack ?? ''}`).not.toContain(
    'made-up',
  );
  // A read can be done again.
  await expect(cut.api.call({ path: '/getMe', signal })).rejects.toMatchObject({
    code: 'net.unreachable',
  });
});

it('L16 AC 32: a token in another form than the vendor’s is asked for again, without a request', async () => {
  const requests: Request[] = [];
  const one = bridgeApi(
    {
      credential: () => Promise.resolve('123:abc/../../evil'),
      transport: {
        send(request) {
          requests.push(request);
          return Promise.resolve(new Response());
        },
      },
    },
    'telegram',
    'acc_1',
  );
  await expect(one.call({ path: '/getMe', signal })).rejects.toMatchObject({
    code: 'integrations.account_expired',
  });
  expect(requests).toEqual([]);
});
