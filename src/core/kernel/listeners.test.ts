import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { expect, it } from 'vitest';
import { ownListener, ownPorts } from './listeners';

it('R5405: knows the port of a listener from its opening to its end, on every system', async () => {
  const server = ownListener(createServer());
  expect(ownPorts()).toEqual([]);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  const port = typeof address === 'object' ? address?.port : undefined;
  expect(ownPorts()).toEqual([port]);
  await new Promise((done) => server.close(done));
  expect(ownPorts()).toEqual([]);
});

it('R5405: every server of the Core names its port', () => {
  const core = join(import.meta.dirname, '..');
  const files = readdirSync(core, { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => file.endsWith('.ts'))
    .filter((file) => !/(\.test|\.ssh|\.ssh-win|fixture|testing[^/]*|test-clock)\.ts$/.test(file));
  const text = (file: string) => readFileSync(join(core, file), 'utf8');
  const servers = files.filter((file) =>
    /^import [^;]*(createServer|WebSocketServer)[^;]* from '(node:https?|node:net|ws)'/m.test(
      text(file),
    ),
  );
  expect(servers.length).toBeGreaterThan(8);
  // These only make the server. The file that opens it names it, or it has a socket and no port.
  const elsewhere = [
    'egress-proxy/http-side.ts',
    'provider-net/credential-channel.ts',
    'provider-net/runtime-bridge/listener.ts',
  ];
  const silent = servers.filter((file) => !text(file).includes('ownListener('));
  expect(silent.sort()).toEqual(elsewhere);
});
