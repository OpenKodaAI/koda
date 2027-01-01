import { chmodSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, expect, it, onTestFinished } from 'vitest';
import { TEST_TLS } from '../../../../test/fake-provider-http/tunnel';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { assertCanaryFreeSync, makeCanary } from '../../../../test/canaries';
import { RUN_FIXTURES } from '../../../../test/fixtures/runs';
import { relayFront } from '../../../../test/fixtures/m10-relay-front';
import { contentsOf, runRelay, unpackRelay } from '../../../../test/fixtures/m10-relay-program';
import { ask, toThisComputer } from '../../../../test/fixtures/m10-remote-relay';
import { tempDir } from '../../kernel/testing';
import { POLL, desktopFixture, turn } from './m4-fixture';
import { hookOn, relayOf, secretBody } from './m10-relay-fixture';

/** The relay as a program in front of a composed Core, and all that it sees and says (L24 AC 22). */

const desktop = desktopFixture(
  () => startFakeProviderServer([...defaultRoutes]),
  undefined,
  undefined,
  undefined,
  () => ({ remote: { relayConnect: toThisComputer } }),
);
const ROOM = 'r'.repeat(43);
let folder: string;
let relay: Awaited<ReturnType<typeof unpackRelay>>;
beforeAll(async () => {
  const temp = tempDir('koda-relay-');
  folder = temp.path;
  relay = await unpackRelay(folder);
  return temp.cleanup;
});

// The relay is a program for a Linux server. Windows has neither of the signals that it answers.
it.skipIf(process.platform === 'win32')(
  'L24 AC 22: the packed relay carries a phone without a readable word, and writes nothing',
  async () => {
    const t = await desktop();
    const before = contentsOf(relay.home);
    let seen: Awaited<ReturnType<typeof relayFront>>['seen'] = [];
    const over = await relayOf(t, async (room, port) => {
      const program = runRelay(relay.home, ['--behind-proxy', '--port', '0', '--room', room]);
      const front = await relayFront(port, await program.port());
      seen = front.seen;
      return {
        ca: TEST_TLS.cert,
        said: program.said,
        async close() {
          expect(await program.stop()).toBe(0);
          await front.close();
        },
      };
    });

    const [question, reply] = [makeCanary(), makeCanary()];
    const { client, phone, id } = await over.device();
    const { conversationId } = await t.chat('Ada');
    await t.load([turn([{ text: reply }])]);
    const send = async (text: string) =>
      (await client.sessions.send({ conversationId, text, uploadIds: [], delivery: 'queue' }))
        .value;
    expect(await t.terminalRun((await send(question)).runId ?? '')).toBe('completed');
    const { items } = await client.messages.list({ conversationId });
    expect(JSON.stringify(items)).toContain(reply);
    // The desktop answers, and the phone sees that the run went on.
    await t.load(RUN_FIXTURES.writeNeedsApproval.turns);
    const { runId = '' } = await send(question);
    await t.waitForRun(runId, 'waiting_approval');
    const [asks] = (await client.approvals.list({ state: 'pending' })).items;
    await t.client.approvals.answer({ approvalId: asks?.id ?? 'apr_none', answer: 'allow-once' });
    expect(await t.terminalRun(runId)).toBe('completed');

    // A webhook is the one thing that it can read: the record would show a word if there was one.
    await t.client.settings.set({ key: 'automations.relayWebhooks', value: true });
    await t.load([turn([{ text: 'Read.' }])]);
    const hook = await hookOn(t);
    const { canary, body } = secretBody();
    const path = await hook.path();
    expect((await ask(over.port, path, { body, headers: hook.sign(body) })).status).toBe(202);
    // The app is the one of the archive, byte for byte.
    for (const [name, text] of Object.entries(relay.shell)) {
      const { status, body: bytes } = await ask(over.port, `/r/${over.room}/${name}`, {
        method: 'GET',
      });
      expect([status, bytes.toString()], name).toEqual([200, text]);
    }
    phone.close();
    await phone.ended;

    const messages = seen.filter(({ kind }) => kind === 'message');
    const device = messages.filter(({ path: at }) => at.startsWith('/r/'));
    expect(new Set(device.map(({ from }) => from))).toEqual(new Set(['outside', 'relay']));
    expect(device.length).toBeGreaterThan(10);
    const payloads = seen.map(({ bytes }) => bytes);
    expect(() => assertCanaryFreeSync({ markers: [canary], payloads })).toThrow('marker');
    assertCanaryFreeSync({ markers: [question, reply], payloads });
    // Neither a name of the API nor who the phone is. Both would be plain in a frame.
    const carried = Buffer.concat(messages.map(({ bytes }) => bytes)).toString('latin1');
    for (const word of [
      'sessions',
      'pairing',
      'approvals',
      'changeSeq',
      conversationId,
      id,
      'Phone',
    ])
      expect(carried, word).not.toContain(word);

    const said = over.said();
    expect(said).toContain('listening');
    for (const word of [over.room, path.split('/').at(-1) ?? '', '/w/', '/r/', 'signature'])
      expect(said).not.toContain(word);
    assertCanaryFreeSync({ markers: [canary, question, reply], payloads: [said], roots: [folder] });
    expect(contentsOf(relay.home)).toEqual(before);
  },
  30_000,
);

it.skipIf(process.platform === 'win32')(
  'L24 §5.8: the packed relay has a certificate of its own, reads it again and stops',
  async () => {
    const [cert, key] = [join(folder, 'cert.pem'), join(folder, 'key.pem')];
    writeFileSync(cert, TEST_TLS.cert);
    writeFileSync(key, TEST_TLS.key);
    const program = runRelay(relay.home, [
      ...['--tls-cert', cert, '--tls-key', key, '--host', '127.0.0.1'],
      ...['--port', '0', '--room', ROOM],
    ]);
    onTestFinished(() => void program.signal('SIGKILL'));
    const port = await program.port();
    const start = () => ask(port, `/r/${ROOM}/`, { method: 'GET' });
    expect((await start()).status).toBe(200);
    program.signal('SIGHUP');
    await expect.poll(program.said, POLL).toContain('certificate_reloaded');
    expect((await start()).status).toBe(200);
    // A renewal that went wrong leaves the old certificate in use.
    writeFileSync(cert, 'not a certificate');
    program.signal('SIGHUP');
    await expect.poll(program.said, POLL).toContain('certificate_not_reloaded');
    expect((await start()).status).toBe(200);
    expect(await program.stop()).toBe(0);
  },
);

it('L24 AC 28: the packed relay does not start with a changed file, or without a room', async () => {
  const missing = runRelay(relay.home, ['--behind-proxy']);
  expect(await missing.ended).toBe(2);
  expect(missing.said()).toContain('--room is missing');
  const file = join(relay.home, 'shell/sw.js');
  chmodSync(file, 0o600);
  writeFileSync(file, 'fetch("https://evil.test")');
  onTestFinished(() => writeFileSync(file, relay.shell['sw.js']));
  const changed = runRelay(relay.home, ['--behind-proxy', '--port', '0', '--room', ROOM]);
  expect(await changed.ended).toBe(1);
  expect(changed.said()).not.toContain('listening');
});
