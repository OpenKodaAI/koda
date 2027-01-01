import { afterAll, beforeAll, expect, it, onTestFinished } from 'vitest';
import { makeCanary } from '../../../../test/canaries';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { TEST_TLS } from '../../../../test/fake-provider-http/tunnel';
import { unpackRelay } from '../../../../test/fixtures/m10-relay-program';
import { ask, toThisComputer } from '../../../../test/fixtures/m10-remote-relay';
import { describeSsh, docker } from '../../../../test/ssh-container/docker';
import { buildRelay, PROXIES, relayBehind, type Proxy } from '../../../../test/ssh-container/relay';
import { tempDir } from '../../kernel/testing';
import { desktopFixture, turn } from './m4-fixture';
import { hookOn, relayOf, secretBody } from './m10-relay-fixture';

/** A phone, a webhook and strangers at the image of the relay, with the proxy of a person before it. */

const desktop = desktopFixture(
  () => startFakeProviderServer([...defaultRoutes]),
  undefined,
  undefined,
  undefined,
  () => ({ remote: { relayConnect: toThisComputer } }),
);

/** Sockets that prove nothing. The first is of one address, and all others are of one more. */
const strangers = (flood: number) => `
const { request } = require('node:https');
const open = (from, claims) => new Promise((resolve, reject) => {
  const asked = request({ host: '127.0.0.1', port: 443, servername: '${TEST_TLS.host}',
    path: '/v1/core', localAddress: from, rejectUnauthorized: false, headers: {
    Host: '${TEST_TLS.host}', Connection: 'Upgrade', Upgrade: 'websocket',
    'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
    ...(claims ? { 'X-Forwarded-For': claims } : {}) } });
  asked.on('response', (answer) => reject(new Error('answer ' + answer.statusCode)));
  asked.on('error', reject);
  asked.on('upgrade', (_, socket, head) => {
    const one = { closed: 0 };
    const read = (data) => { if (data[0] === 0x88) one.closed = data.readUInt16BE(2); };
    if (head.length > 0) read(head);
    socket.on('data', read);
    socket.on('error', () => undefined);
    resolve(one);
  });
  asked.end();
});
(async () => {
  const quiet = await open('127.0.0.3');
  const flood = await Promise.all(
    // Each one says that it comes from somewhere else.
    Array.from({ length: ${flood} }, (_, i) => open('127.0.0.2', '198.51.100.' + i)),
  );
  await new Promise((resolve) => setTimeout(resolve, 300));
  const out = flood.map(({ closed }) => closed).filter(Boolean);
  console.log(JSON.stringify({ quiet: quiet.closed, codes: [...new Set(out)], out: out.length }));
  process.exit(0);
})().catch((error) => { console.error(error); process.exit(1); });
`;

describeSsh('the image of the relay behind a proxy', () => {
  let image: string;
  let home: Awaited<ReturnType<typeof unpackRelay>>;
  beforeAll(async () => {
    const temp = tempDir('koda-relay-image-');
    home = await unpackRelay(temp.path);
    image = await buildRelay(home.home);
    return temp.cleanup;
  }, 300_000);
  afterAll(async () => void (await docker(['rmi', '--force', image])));

  it.each(Object.keys(PROXIES) as Proxy[])(
    'L24 §5.8: %s with the settings of the README carries the app, a phone and a webhook, and tells who asks',
    async (proxy) => {
      const t = await desktop();
      const codes: number[] = [];
      onTestFinished(() => expect(codes).toEqual([0]));
      let server: Awaited<ReturnType<typeof relayBehind>> | undefined;
      const over = await relayOf(t, async (room, port) => {
        const started = await relayBehind(proxy, { image, room, port });
        server = started;
        return {
          ca: TEST_TLS.cert,
          said: () => '',
          close: async () => void codes.push(await started.close()),
        };
      });
      if (!server) throw new Error('no relay');
      expect(await server.user()).not.toBe('0');

      for (const [name, text] of Object.entries(home.shell)) {
        const got = await ask(over.port, `/r/${over.room}/${name}`, { method: 'GET' });
        expect([got.status, got.body.toString()], name).toEqual([200, text]);
      }
      // The phone pairs, asks and reads the answer over one upgraded connection.
      const reply = makeCanary();
      const { client } = await over.device();
      const { conversationId } = await t.chat('Ada');
      await t.load([turn([{ text: reply }])]);
      const { value: sent } = await client.sessions.send({
        ...{ conversationId, text: 'Hello', uploadIds: [] },
        delivery: 'queue',
      });
      expect(await t.terminalRun(sent.runId ?? '')).toBe('completed');
      expect(JSON.stringify(await client.messages.list({ conversationId }))).toContain(reply);

      await t.client.settings.set({ key: 'automations.relayWebhooks', value: true });
      await t.load([turn([{ text: 'Read.' }])]);
      const hook = await hookOn(t);
      const path = await hook.path();
      const { body } = secretBody();
      const post = async (text: string) =>
        (await ask(over.port, path, { body: text, headers: hook.sign(text) })).status;
      expect(await post(body)).toBe(202);
      expect(await post('x'.repeat(1_048_577))).toBe(413);

      // Whoever floods pushes only itself out, whatever address it claims (R4890).
      const crowd: unknown = JSON.parse(await server.inside(strangers(80)));
      expect(crowd).toMatchObject({ quiet: 0, codes: [4429] });

      // The address of a webhook is a secret, also in what a proxy says about a relay that is down.
      expect(await server.without(path)).toMatch(/50[23]/);
      const said = await server.said();
      for (const word of [over.room, path.split('/').at(-1) ?? '', '127.0.0.3', '198.51.100'])
        expect(said, word).not.toContain(word);
    },
    120_000,
  );
});
