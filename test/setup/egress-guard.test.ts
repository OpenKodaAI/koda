import net from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  clearEgressAttempts,
  EGRESS_BLOCKED,
  egressAttempts,
  isLoopbackHost,
} from './egress-guard';

/** Positive control for the egress guard (L28 AC 19): it is installed and it blocks. */

function connect(host: string, port: number): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
    socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'));
  });
}

describe('egress guard', () => {
  it('L28 AC 19: refuses a socket to a public address before any packet leaves, and records it', async () => {
    clearEgressAttempts();
    expect(await connect('93.184.215.14', 443)).toBe(EGRESS_BLOCKED);
    expect(await connect('example.com', 443)).toBe(EGRESS_BLOCKED);
    expect(egressAttempts()).toEqual(['93.184.215.14', 'example.com']);
  });

  it('lets loopback through', async () => {
    const server = net.createServer((s) => s.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as net.AddressInfo;
    clearEgressAttempts();
    expect(await connect('127.0.0.1', port)).toBe('connected');
    expect(egressAttempts()).toEqual([]);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('classifies hosts', () => {
    for (const host of ['localhost', '127.0.0.1', '127.9.9.9', '::1', '[::1]'])
      expect(isLoopbackHost(host), host).toBe(true);
    for (const host of ['10.0.0.1', '169.254.169.254', 'models.dev', '0.0.0.0'])
      expect(isLoopbackHost(host), host).toBe(false);
  });
});
