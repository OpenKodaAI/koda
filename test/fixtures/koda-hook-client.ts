import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { Agent, request } from 'node:http';
import { connect } from 'node:net';
import { decode, proof } from '../../src/core/provider-net/runtime-bridge/proof';

/** Runs `koda-hook` as a CLI does, with one message, and gives back what it wrote. */
export function askHook(command: string, args: readonly string[], message: object) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (chunk) => (out += String(chunk)));
    child.once('error', reject);
    child.once('close', () => resolve(out));
    child.stdin.on('error', () => undefined);
    child.stdin.end(`${JSON.stringify(message)}\n`);
  });
}

/** A stranger who writes something to a socket. Gives back the answer when the other side ends. */
export function knock(at: string | number, bytes: string): Promise<string> {
  return new Promise((resolve) => {
    const socket = typeof at === 'string' ? connect(at) : connect(at, '127.0.0.1');
    let out = '';
    socket.on('data', (chunk) => (out += String(chunk)));
    socket.on('error', () => undefined);
    socket.once('close', () => resolve(out));
    socket.write(bytes);
  });
}

/**
 * A program with the key of one process at the port of another. `koda-hook` stops at the answer
 * of the wrong server, so this one goes on and proves the key that it has.
 */
export async function intrude(port: number, ownFile: string, targetFile: string) {
  const { key } = decode(readFileSync(ownFile, 'utf8'));
  const { processId } = decode(readFileSync(targetFile, 'utf8'));
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const post = async (path: string, body: object) => {
    const req = request({ host: '127.0.0.1', port, agent, path, method: 'POST' });
    req.end(JSON.stringify(body));
    const [res] = (await once(req, 'response')) as [NodeJS.ReadableStream];
    let text = '';
    for await (const chunk of res) text += String(chunk);
    return text;
  };
  const nonceC = Buffer.alloc(32, 7);
  try {
    const answer = await post('/challenge', {
      v: 1,
      role: 'client',
      nonceC: nonceC.toString('base64url'),
    });
    const { nonceS } = JSON.parse(answer) as { nonceS: string };
    const pair = { nonceC, nonceS: Buffer.from(nonceS, 'base64url') };
    await post('/proof', { proofC: proof({ key, processId }, pair, 'client') }).catch(
      () => undefined,
    );
  } finally {
    agent.destroy();
  }
}
