import { KodaError, toKodaError, type MessageRef } from '@koda/contracts/errors';
import { rendererMeta, commandEntity, type CommandPath } from '../procedures';
import type { KodaTarget } from '../target';
import type { PendingPatch } from './entry';
import { DATA_LAYER_KEYS, type CommandFeedback } from './feedback';
import { queryKey } from './keys';
import { invalidateCode } from './code-invalidation';
import { invalidateAround } from './entity-invalidation';
import type { QueryCache } from './query-cache';
import type { Connection, LockQuestion } from './connection';
import type { ProcedurePath } from '../procedures';

/** L30 §4.2 and §5.4 numbers. */
export const COMMAND_LIMITS = { offlineWindowMs: 5_000, maxQueuedPerEntity: 32 } as const;

/** A patch request: `update` runs on the entry of `(path, input)` only if it exists. */
export interface OptimisticPatch {
  path: ProcedurePath;
  input: unknown;
  update: (previous: unknown) => unknown;
}

/** Read access to the cache for building patches (`optimistic(cache, input)`, §5.4 rule 2). */
export interface CacheView {
  get(path: ProcedurePath, input: unknown): unknown;
}

export interface RunCommandOptions<I> {
  optimistic?: (cache: CacheView, input: I) => OptimisticPatch[];
  /** Attach an `idempotencyKey` (default). Ignored for `sensitive` procedures (rule 1). */
  idempotent?: boolean;
  /**
   * `false` when the caller shows its own conflict UI (the editor's save bar): on `db.conflict`
   * the entity is still refetched, but the "Changed elsewhere" notice is not shown twice.
   */
  conflictNotice?: boolean;
  /** `false` when "no" to a question of the system needs no words: the control just stays. */
  cancelNotice?: boolean;
  /** Codes that the caller answers with a question of its own, so no toast says them too. */
  handled?: readonly string[];
  /** `false` when the caller shows each error of the Core itself, where the person is (R5565). */
  failNotice?: boolean;
  /**
   * The page is leaving (L06 §5.11.1): post the message now, ahead of the entity's queue and with
   * no awaited hop before the send (a window destroyed first loses nothing the Core had taken).
   */
  immediate?: boolean;
}

/** The lifecycle states of §4.2, reported for tests and the dev tools. */
export type CommandState =
  'queued' | 'optimistic' | 'sent' | 'unconfirmed' | 'confirmed' | 'rolled-back';

export interface CommandHost {
  cache: QueryCache;
  connection: Connection;
  target: KodaTarget;
  appliedSeq: Map<string, number>;
  feedback: () => CommandFeedback;
  newKey: () => string;
  send: (path: CommandPath, input: unknown) => Promise<{ value: unknown; changeSeq: number }>;
  onState?: (path: CommandPath, state: CommandState) => void;
}

interface EntityQueue {
  tail: Promise<void>;
  count: number;
}

/** The two texts of `remote.verification_required` (L24 §5.9). */
export function lockQuestion(error: KodaError): LockQuestion | undefined {
  if (error.code !== 'remote.verification_required') return undefined;
  const { challengeId, challenge } = error.messageRef.params ?? {};
  return typeof challengeId === 'string' && typeof challenge === 'string'
    ? { challengeId, challenge }
    : undefined;
}

const isValidation = (error: KodaError) =>
  error.code === 'rpc.invalid_input' || error.code.endsWith('.invalid');

/**
 * `runCommand` (L30 §4.2, §5.4): every write of every feature. Commands touching the same
 * `topicEntity` run one at a time in call order (at most 32 queued); different entities run
 * concurrently.
 */
export class CommandRunner {
  private readonly queues = new Map<string, EntityQueue>();

  constructor(private readonly host: CommandHost) {}

  run<I>(path: CommandPath, input: I, options: RunCommandOptions<I> = {}): Promise<unknown> {
    const { sensitive, access } = rendererMeta(path);
    // A secret that a phone sends has left it already, whatever the Core answers (L03 R14).
    if (sensitive && access === 'local-only' && this.host.target === 'pwa') {
      const refused = new KodaError('rpc.forbidden', { detail: 'not from a paired device' });
      this.fail(path, commandEntity(path, input), [], refused, options);
      return Promise.reject(refused);
    }
    if (this.host.target === 'pwa' && !this.host.connection.isReady()) {
      return Promise.reject(new KodaError('core.unavailable', { detail: 'unreachable' }));
    }
    const entity = commandEntity(path, input);
    if (options.immediate) {
      this.host.onState?.(path, 'queued');
      return this.execute(path, input, entity, sensitive, options);
    }
    const queue = this.queues.get(entity) ?? { tail: Promise.resolve(), count: 0 };
    if (queue.count >= COMMAND_LIMITS.maxQueuedPerEntity) {
      return Promise.reject(new KodaError('rpc.rate_limited', { params: { retryAfterMs: 1_000 } }));
    }
    queue.count += 1;
    this.queues.set(entity, queue);
    this.host.onState?.(path, 'queued');
    const result = queue.tail.then(() => this.execute(path, input, entity, sensitive, options));
    queue.tail = result.then(
      () => this.release(entity, queue),
      () => this.release(entity, queue),
    );
    return result;
  }

  pending(path: CommandPath, input: unknown) {
    return this.queues.get(commandEntity(path, input))?.tail;
  }

  private release(entity: string, queue: EntityQueue): void {
    queue.count -= 1;
    if (queue.count === 0 && this.queues.get(entity) === queue) this.queues.delete(entity);
  }

  private async execute<I>(
    path: CommandPath,
    input: I,
    entity: string,
    sensitive: boolean,
    options: RunCommandOptions<I>,
  ): Promise<unknown> {
    const { cache, connection } = this.host;
    const record = { ...(input as Record<string, unknown>) };
    let key: string | undefined;
    if (sensitive) delete record['idempotencyKey'];
    else if (options.idempotent !== false) {
      key =
        typeof record['idempotencyKey'] === 'string'
          ? record['idempotencyKey']
          : this.host.newKey();
      record['idempotencyKey'] = key;
    }
    const view: CacheView = { get: (p, i) => cache.peek(queryKey(p, i))?.data };
    const patches: PendingPatch[] = [];
    for (const patch of options.optimistic?.(view, input) ?? []) {
      const applied = cache.patch(queryKey(patch.path, patch.input), patch.update);
      if (applied) patches.push(applied);
    }
    this.host.onState?.(path, 'optimistic');

    if (!connection.isReady() && !(await connection.waitReady(COMMAND_LIMITS.offlineWindowMs))) {
      this.rollBack(path, patches);
      this.host.feedback().toast({ key: DATA_LAYER_KEYS.offlineActionFailed });
      throw new KodaError('core.unavailable', { detail: 'not sent' });
    }

    let resent = false;
    for (;;) {
      this.host.onState?.(path, 'sent');
      try {
        const result = await this.host.send(path, record);
        this.confirm(path, entity, patches, result, record);
        return result.value;
      } catch (caught) {
        const error = toKodaError(caught);
        const dropped = error.code === 'core.unavailable' && !connection.isReady();
        if (!dropped || resent) {
          this.fail(path, entity, patches, error, options);
          throw error;
        }
        this.host.onState?.(path, 'unconfirmed');
        const outcome = await connection.nextHello();
        if (outcome === 'changed') {
          // The data set was replaced: the cache is dropped and the window reloads; no toast.
          this.rollBack(path, patches);
          throw error;
        }
        if (key === undefined) {
          // A sensitive command (or one without a key) is never resent (§5.4 rule 1).
          this.rollBack(path, patches);
          this.refetchEntity(entity);
          this.host.feedback().toast({ key: DATA_LAYER_KEYS.offlineActionFailed });
          throw error;
        }
        resent = true;
      }
    }
  }

  private confirm(
    path: CommandPath,
    entity: string,
    patches: PendingPatch[],
    result: { value: unknown; changeSeq: number },
    input: Record<string, unknown>,
  ): void {
    const { cache, appliedSeq } = this.host;
    for (const patch of patches) cache.settle(patch);
    appliedSeq.set(entity, Math.max(appliedSeq.get(entity) ?? 0, result.changeSeq));
    if (path.startsWith('code.')) invalidateCode(cache, path, input);
    else cache.replaceEntity(result.value);
    invalidateAround(cache, path, entity, result.value);
    const collection = entity.slice(0, entity.indexOf('/'));
    if (collection !== 'procedure') cache.invalidateCollection(collection);
    this.host.onState?.(path, 'confirmed');
  }

  private fail(
    path: CommandPath,
    entity: string,
    patches: PendingPatch[],
    error: KodaError,
    options: Pick<
      RunCommandOptions<unknown>,
      'conflictNotice' | 'cancelNotice' | 'handled' | 'failNotice'
    >,
  ): void {
    this.rollBack(path, patches);
    const feedback = this.host.feedback();
    if (error.code === 'db.conflict') {
      this.refetchEntity(entity);
      if (options.conflictNotice !== false)
        feedback.notice({ key: DATA_LAYER_KEYS.changedElsewhere });
      return;
    }
    const question = lockQuestion(error);
    // The lock screen says it, and the person repeats what they did.
    if (question) return this.host.connection.lock(question);
    if (isValidation(error) || options.handled?.includes(error.code)) return;
    if (error.code === 'rpc.cancelled' && options.cancelNotice === false) return;
    if (options.failNotice === false) return;
    const message: MessageRef =
      error.code === 'rpc.forbidden' && this.host.target === 'pwa'
        ? { key: DATA_LAYER_KEYS.localOnly }
        : error.messageRef;
    feedback.toast(message);
  }

  private rollBack(path: CommandPath, patches: PendingPatch[]): void {
    for (const patch of [...patches].reverse()) this.host.cache.rollback(patch);
    this.host.onState?.(path, 'rolled-back');
  }

  /** Refetches the entries that show the entity (its entity and collection topics). */
  private refetchEntity(entity: string): void {
    const cut = entity.indexOf('/');
    const collection = entity.slice(0, cut);
    const id = entity.slice(cut + 1);
    for (const entry of this.host.cache.all()) {
      const shows = entry.topics.some(
        (t) => t.collection === collection && (t.form !== 'entity' || t.entityId === id),
      );
      if (shows) this.host.cache.invalidate(entry);
    }
  }
}
