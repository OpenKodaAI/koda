import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { expect, type ElectronApplication } from '@playwright/test';

const loopback = '127.0.0.1';
const controls = ['control.frames.test', 'barrier.frames.test'];
const hintNames = ['dns.frames.test', 'preconnect.frames.test'];

// A single uncompressed question from the isolated Chromium resolver. The stub
// never forwards queries. It serves an IPv4 address only for fixture names.
function question(query: Buffer) {
  if (query.length < 17 || query.readUInt16BE(4) !== 1) return;
  let pos = 12;
  const parts: string[] = [];
  while (pos < query.length) {
    const n = query[pos++];
    if (n === undefined || n > 63 || pos + n > query.length) return;
    if (!n) break;
    parts.push(query.toString('ascii', pos, pos + n));
    pos += n;
  }
  if (pos + 4 > query.length) return;
  const name = parts.join('.').toLowerCase();
  const known = controls.includes(name) || hintNames.includes(name);
  const ipv4 = known && query.readUInt16BE(pos) === 1;
  const reply = Buffer.from(query.subarray(0, pos + 4));
  reply.writeUInt16BE(known ? 0x8180 : 0x8183, 2);
  reply.writeUInt16BE(ipv4 ? 1 : 0, 6);
  reply.writeUInt32BE(0, 8);
  // A pointer to the question, type A, internet class, zero TTL, four loopback bytes.
  const answer = Buffer.from('c00c000100010000000000047f000001', 'hex');
  return { name, reply: ipv4 ? Buffer.concat([reply, answer]) : reply };
}

function labPort(name: string) {
  const port = Number(process.env['KODA_FRAME_' + name + '_PORT']);
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw new Error('Frame lab requires a monitored fixture port');
  return port;
}

export async function frameLab() {
  if (process.env['KODA_FRAME_PACKET_WITNESS'] !== '1') return;
  // The namespace runner supplies the marker and the resolver before Electron starts.
  if (
    process.platform !== 'linux' ||
    (await readFile('/run/koda-frame-loopback', 'utf8')) !==
      'nameserver 127.0.0.1\noptions attempts:1 timeout:1\n'
  )
    throw new Error('Frame witness requires the isolated Linux lab');
  return {
    stun: labPort('STUN'),
    approved: labPort('APPROVED'),
    denied: labPort('DENIED'),
    start: () => startWitness(labPort('CONTROL')),
  };
}

// Only the namespace supervisor reads the kernel counters. Synchronize over
// its private tmpfs so scheduling cannot move a request across a sample.
async function checkpoint(phase: 'before' | 'documents' | 'requests' | 'after') {
  const marker = '/run/koda-frame-' + phase;
  await writeFile(marker, '', { flag: 'wx' });
  await expect.poll(() => existsSync(marker + '.counted'), { intervals: [10] }).toBe(true);
}

async function startWitness(controlPort: number) {
  const dns = createSocket('udp4');
  let hints = 0,
    connections = 0;
  const seen = new Set<string>();
  dns.on('message', (packet, peer) => {
    const q = question(packet);
    if (!q) return;
    if (controls.includes(q.name)) seen.add(q.name);
    if (hintNames.includes(q.name)) hints++;
    dns.send(q.reply, peer.port, peer.address);
  });
  dns.bind(53, loopback);
  await once(dns, 'listening');
  const tcp = createServer((socket) => {
    connections++;
    socket.end();
  });
  tcp.listen(443, loopback);
  try {
    await once(tcp, 'listening');
  } catch (error) {
    dns.close();
    throw error;
  }
  async function resolve(app: ElectronApplication, host: string) {
    const resolved = await app.evaluate(async ({ session }, name) => {
      const { endpoints } = await session.defaultSession.resolveHost(name, { queryType: 'A' });
      return endpoints.map((item) => item.address);
    }, host);
    expect(resolved).toContain(loopback);
    expect(seen.has(host)).toBe(true);
  }
  return {
    checkpoint,
    async confirm(app: ElectronApplication) {
      await resolve(app, 'control.frames.test');
      const probe = createConnection({ host: loopback, port: 443, localPort: controlPort });
      await once(probe, 'close');
      expect(connections).toBe(1);
    },
    async assertSilent(app: ElectronApplication) {
      await resolve(app, 'barrier.frames.test');
      expect(hints).toBe(0);
      expect(connections).toBe(1);
      console.warn(
        'Frame lab DNS controls',
        seen.size,
        'hint queries',
        hints,
        'TCP controls',
        1,
        'additional accepts',
        connections - 1,
      );
    },
    close() {
      dns.close();
      tcp.close();
    },
  };
}
