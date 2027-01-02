import * as z from 'zod';
import { KodaError } from '../../kernel';
import { lines } from './lines';
import type { Channel } from './protocol';
import { record } from './usage';

export const identifier = z.string().min(1).max(128);
export type RequestId = string | number;
const rpcId = z.union([identifier, z.int()]);
type Params = Record<string, unknown>;

export interface Peer {
  /** A notice of the app server. */
  notice(method: string, params: Params): void;
  /** Its question. `undefined` says that Koda does not know the method. */
  question(method: string, params: Params, id: RequestId): Promise<unknown>;
}

/** JSON-RPC over the pipes of `codex app-server`, where both sides ask (L05 §5.6). */
export function connection(c: Channel, peer: Peer) {
  let seq = 0;
  const pending = new Map<
    number,
    { resolve(value: unknown): void; reject(reason: unknown): void }
  >();
  const write = (msg: unknown) => c.proc.write(Buffer.from(JSON.stringify(msg) + '\n'));
  function answer(method: string, params: Params, id: RequestId) {
    void peer
      .question(method, params, id)
      .then((result) =>
        write(
          result === undefined
            ? { id, error: { code: -32601, message: 'Unsupported' } }
            : { id, result },
        ),
      )
      .catch(c.fail);
  }
  async function read() {
    try {
      for await (const line of lines(c.proc.output)) {
        const f = record.parse(JSON.parse(line));
        if (f.method !== undefined) {
          const id = rpcId.optional().parse(f.id);
          const method = z.string().parse(f.method);
          const params = record.parse(f.params ?? {});
          if (id === undefined) peer.notice(method, params);
          else answer(method, params, id);
          continue;
        }
        const id = z.int().parse(f.id);
        const request = pending.get(id);
        if (!request) throw new KodaError('runtime.protocol_error');
        pending.delete(id);
        if (f.error) request.reject(new KodaError('runtime.protocol_error'));
        else request.resolve(f.result);
      }
    } finally {
      for (const p of pending.values()) p.reject(new KodaError('runtime.process_exited'));
      pending.clear();
    }
  }
  void read().catch(c.fail);
  return {
    write,
    request(method: string, params: unknown) {
      return new Promise<unknown>((resolve, reject) => {
        const id = ++seq;
        pending.set(id, { resolve, reject });
        write({ id, method, params });
      });
    },
  };
}
