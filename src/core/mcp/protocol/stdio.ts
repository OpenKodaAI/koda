import { ReadBuffer, serializeMessage, type Transport } from '@modelcontextprotocol/client';
import { KodaError } from '../../kernel';
import type { SpawnedProcess } from '../../processes';

export function supervisedPipe(child: SpawnedProcess): Transport {
  const { stdin, stdout } = child;
  if (!stdin || !stdout) throw new KodaError('mcp.spawn_failed');
  const buffer = new ReadBuffer();
  let state: 'fresh' | 'active' | 'closed' = 'fresh';
  function finish() {
    if (state === 'closed') return;
    state = 'closed';
    buffer.clear();
    stdout?.off('data', consume);
    stdout?.off('end', finish);
    stdout?.off('close', finish);
    if (stdin?.writable) stdin.end();
    pipe.onclose?.();
  }
  function failed() {
    if (state === 'closed') return;
    pipe.onerror?.(new KodaError('mcp.not_running'));
    finish();
  }
  function consume(chunk: Buffer) {
    try {
      buffer.append(chunk);
      let msg = buffer.readMessage();
      while (msg && state === 'active') {
        pipe.onmessage?.(msg);
        msg = buffer.readMessage();
      }
    } catch {
      failed();
    }
  }
  const pipe: Transport = {
    async start() {
      if (state !== 'fresh' || !stdin.writable || !stdout.readable)
        throw new KodaError('mcp.not_running');
      state = 'active';
      // A delayed EPIPE may arrive even after shutdown.
      stdin.on('error', failed);
      stdout.on('error', failed).once('end', finish).once('close', finish).on('data', consume);
      void child.exited.then(finish, failed);
    },
    async send(message) {
      if (state !== 'active' || !stdin.writable) throw new KodaError('mcp.not_running');
      return new Promise<void>((resolve, reject) => {
        stdin.write(serializeMessage(message), (error) => {
          if (error) reject(new KodaError('mcp.not_running'));
          else resolve();
        });
      });
    },
    async close() {
      finish();
    },
  };
  return pipe;
}
