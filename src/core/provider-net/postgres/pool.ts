import { KodaError } from '../../kernel';
import { pin } from './address';
import { driver, failure } from './driver';
import type { PgRequest, PostgresDeps } from './ports';

type Client = ReturnType<typeof driver>;
interface Slot {
  tail: Promise<void>;
  lifetime: AbortController;
  idle?: () => void;
  client?: Client;
  generation?: string;
  pending: number;
}
function discard(slot: Slot) {
  slot.idle?.();
  slot.client?.close();
  delete slot.client;
}
function createSlot(): Slot {
  return { lifetime: new AbortController(), tail: Promise.resolve(), pending: 0 };
}

export function postgresPool(deps: PostgresDeps) {
  const slots = new Map<string, Slot>();
  let closed = false;
  function retire(id: string) {
    const slot = slots.get(id);
    if (!slot) return;
    slots.delete(id);
    slot.lifetime.abort();
    discard(slot);
  }
  async function invoke<T>(slot: Slot, req: PgRequest<T>, signal: AbortSignal) {
    const guard = () => {
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      req.guard();
    };
    guard();
    if (req.fresh || slot.generation !== req.generation || !slot.client?.alive()) discard(slot);
    if (!slot.client) {
      const address = await pin(deps, req.connection);
      guard();
      slot.client = driver(deps, req.connection, address);
      slot.generation = req.generation;
      await slot.client.open().catch((error) => {
        throw failure(error, 'open');
      });
    }
    const result = await slot.client.run({ ...req, guard });
    if (req.fresh || req.command.write) discard(slot);
    return result;
  }
  async function run<T>(req: PgRequest<T>): Promise<T> {
    const id = req.accountId;
    if (closed || req.signal?.aborted) throw new KodaError('rpc.cancelled');
    const slot = slots.get(id) ?? createSlot();
    slots.set(id, slot);
    slot.idle?.();
    slot.pending++;
    const deadline = new AbortController();
    const signal = AbortSignal.any([
      deadline.signal,
      slot.lifetime.signal,
      ...(req.signal ? [req.signal] : []),
    ]);
    const cancel = deps.clock.setTimer(req.connection.timeoutSeconds * 1000 + 10000, () =>
      deadline.abort(),
    );
    let active = false;
    let abort = () => {};
    const aborted = new Promise<never>((_, reject) => {
      abort = () => {
        const uncertain = active && slot.client?.committing();
        if (active) discard(slot);
        if (uncertain) return reject(failure(null, 'commit'));
        reject(
          new KodaError(deadline.signal.aborted ? 'tool.timeout' : 'rpc.cancelled', {
            retryable: false,
          }),
        );
      };
      signal.addEventListener('abort', abort, { once: true });
    });
    const job = slot.tail.then(async () => {
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      active = true;
      try {
        return await Promise.race([invoke(slot, req, signal), aborted]);
      } catch (error) {
        discard(slot);
        throw failure(error, 'query');
      } finally {
        active = false;
      }
    });
    slot.tail = job
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        if (--slot.pending || slots.get(id) !== slot) return;
        if (!slot.client) return retire(id);
        slot.idle = deps.clock.setTimer(300000, () => retire(id));
      });
    try {
      return await Promise.race([job, aborted]);
    } finally {
      cancel();
      signal.removeEventListener('abort', abort);
    }
  }
  return {
    run,
    retire,
    close() {
      closed = true;
      for (const id of slots.keys()) retire(id);
    },
  };
}
