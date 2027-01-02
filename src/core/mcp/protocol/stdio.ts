import { ReadBuffer, serializeMessage, type Transport } from '@modelcontextprotocol/client';
import { KodaError } from '../../kernel';
import type { SpawnedProcess } from '../../processes';

/** A tool can answer with pictures in one message. More than this ends the connection. */
const MAX_MESSAGE = 64 * 1024 * 1024;

export function supervisedPipe(child: SpawnedProcess): Transport {
  const { stdin, stdout } = child;
  if (!stdin || !stdout) throw new KodaError('mcp.spawn_failed');
  const buffer = new ReadBuffer({ maxBufferSize: MAX_MESSAGE });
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
  /** `undefined` for a line that is JSON and no message: some servers write their log to stdout. */
  function read() {
    try {
      return buffer.readMessage();
    } catch {
      return undefined;
    }
  }
  function consume(chunk: Buffer) {
    try {
      buffer.append(chunk);
      for (let msg = read(); msg !== null && state === 'active'; msg = read())
        if (msg) pipe.onmessage?.(msg);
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
