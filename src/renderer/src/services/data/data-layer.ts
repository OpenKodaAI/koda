import { KodaError, toKodaError } from '@koda/contracts/errors';
import type { Boot, Hello } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { BlobAccess } from '../transfer-urls';
import type {
  InputOf,
  OutputOf,
  CommandPath,
  ProcedurePath,
  QueryPath,
  StreamPath,
} from '../procedures';
import type { KodaTarget } from '../target';
import { realTimers, type LinkEvent, type Timers, type Transport } from '../transport/types';
import { procedureCall } from './call';
import { CommandRunner, type CommandState, type RunCommandOptions } from './commands';
import { Connection, contractCompatible } from './connection';
import { commandFeedback } from './feedback';
import { QueryCache } from './query-cache';
import { StreamRegistry, type FrameHandler, type StreamFrame } from './streams';
import { topicEntity, type FeedItem } from './topic-match';
import { windowStateOf } from './window-state';

export interface DataLayerOptions {
  transport: Transport;
  target: KodaTarget;
  timers?: Timers;
  /** Ids for idempotency keys and stream ids (ULIDs in the app). */
  newId: () => string;
  /** Drops the page state and goes to `#/` (L30 §5.5 step 1). */
  reload?: () => void;
  /** `system.hello` `client.version`. */
  clientVersion?: string;
  onCommandState?: (path: CommandPath, state: CommandState) => void;
}

/** L30 §4.1: no port within 10 s on the desktop counts as a drop. */
export const CONNECT_TIMEOUT_MS = 10_000;

const FEED_INPUT: Record<string, unknown> = {};

/** The six parts of `system.boot` and the query keys they seed (L30 §5.8 step 2). */
export function bootSeeds(boot: Boot): [QueryPath, unknown, unknown][] {
  return [
    ['settings.all', {}, boot.settings],
    ['onboarding.status', {}, boot.onboarding],
    ['profile.get', {}, boot.profile],
    ['agents.list', {}, boot.sidebar.agents],
    ['conversations.list', {}, boot.sidebar.conversations],
  ];
}

/**
 * One window's data layer (L30): the connection machine (§4.1), the query cache (§5.6), commands
 * (§4.2, §5.4), streams (§5.7), boot (§5.8) and reconnect/resync (§5.5), over one transport.
 */
export class DataLayer {
  readonly connection: Connection;
  readonly cache: QueryCache;
  readonly streams: StreamRegistry;
  readonly commands: CommandRunner;
  readonly appliedSeq = new Map<string, number>();
  readonly transport: Transport;
  private lastSeq = 0;
  private booted = false;
  private readonly timers: Timers;
  private stopFeed: (() => void) | undefined;
  private stopLink: (() => void) | undefined;
  private connectTimer: unknown;

  constructor(private readonly options: DataLayerOptions) {
    this.transport = options.transport;
    this.timers = options.timers ?? realTimers;
    this.connection = new Connection(this.timers);
    this.stopBlobAccess = this.connection.onChange(({ state }) => {
      if (state === 'locked' || state === 'unpaired') this.blobAccess.clear();
    });
    this.cache = new QueryCache({
      timers: this.timers,
      isAvailable: (path) => this.connection.serves(path),
      call: (path, input, onDispatch, signal) => this.query(path, input, onDispatch, signal),
    });
    this.streams = new StreamRegistry({
      timers: this.timers,
      isReady: () => this.connection.isReady(),
      newStreamId: options.newId,
      seen: () => this.connection.seen(),
      open: (path, input, signal) => this.openStream(path, input, signal),
      refreshInput: windowStateOf,
      ack: (streamId, cursor) => {
        void this.raw('streams.ack', { streamId, cursor }).catch(() => undefined);
      },
    });
    this.commands = new CommandRunner({
      cache: this.cache,
      connection: this.connection,
      target: options.target,
      appliedSeq: this.appliedSeq,
      feedback: commandFeedback,
      newKey: options.newId,
      send: (path, input) =>
        this.raw(path, input) as Promise<{ value: unknown; changeSeq: number }>,
      ...(options.onCommandState ? { onState: options.onCommandState } : {}),
    });
  }

  readonly blobAccess = new BlobAccess();
  private readonly stopBlobAccess: () => void;
  get target() {
    return this.options.target;
  }
  /** Sensitive payloads must never enter the shared query cache. */
  async blobChunk(
    input: InputOf<'blobs.read'>,
    signal?: AbortSignal,
  ): Promise<OutputOf<'blobs.read'>> {
    const { state } = this.connection.current;
    if (state === 'locked' || state === 'unpaired') throw new KodaError('blob.forbidden');
    await this.connection.whenReady(signal);
    if (!this.connection.serves('blobs.read')) throw new KodaError('rpc.not_found');
    signal?.throwIfAborted();
    const output = await procedureCall(this.transport.client, 'blobs.read')(
      input,
      signal ? { signal } : undefined,
    );
    signal?.throwIfAborted();
    this.connection.seen();
    return output as OutputOf<'blobs.read'>;
  }
  /** The last change-feed position applied. */
  get feedPosition(): number {
    return this.lastSeq;
  }

  start(): void {
    this.stopLink = this.transport.onLink((event) => this.onLink(event));
    if (this.transport.isOpen()) this.onLink({ type: 'open' });
    if (this.options.target === 'desktop') {
      this.connectTimer = this.timers.setTimeout(() => {
        if (this.connection.current.state === 'connecting')
          this.connection.setState('reconnecting');
      }, CONNECT_TIMEOUT_MS);
    }
  }

  dispose(): void {
    this.stopBlobAccess();
    this.blobAccess.clear();
    this.stopLink?.();
    this.stopFeed?.();
    this.streams.dispose();
    this.transport.dispose();
    if (this.connectTimer !== undefined) this.timers.clearTimeout(this.connectTimer);
  }

  /** The phone lost its access (L24 §9): nothing of the Core stays in this page. */
  forget(): void {
    this.streams.dropAll();
    this.cache.clear();
    this.appliedSeq.clear();
    this.booted = false;
  }

  /**
   * A fresh idempotency key, for a command whose repeats must share one (an onboarding run's
   * `onboarding.createTeam`, L10 §5.10).
   */
  newKey(): string {
    return this.options.newId();
  }

  runCommand<I>(path: CommandPath, input: I, options?: RunCommandOptions<I>): Promise<unknown> {
    return this.commands.run(path, input, options);
  }

  subscribeStream(
    path: StreamPath,
    input: Record<string, unknown>,
    handler: FrameHandler,
  ): () => void {
    return this.streams.subscribe(path, input, handler);
  }

  private onLink(event: LinkEvent): void {
    switch (event.type) {
      case 'open':
        this.connection.setState('connecting');
        void (this.booted ? this.helloAfterDrop(event.coreEpoch) : this.boot(event.coreEpoch));
        return;
      case 'close':
        this.cache.dropFrameGrants();
        this.connection.setState('reconnecting');
        this.streams.dropAll();
        return;
      case 'refused':
        this.connection.setState(event.reason === 'unavailable' ? 'reconnecting' : event.reason);
        return;
    }
  }

  private async boot(coreEpoch: number | undefined): Promise<void> {
    let boot: Boot;
    try {
      boot = (await this.raw('system.boot', {})) as Boot;
    } catch (error) {
      this.linkFailure(error);
      return;
    }
    if (!contractCompatible(boot.hello.contractVersion, CONTRACT_VERSION)) {
      this.connection.setState('incompatible');
      return;
    }
    this.connection.applyHello(boot.hello, coreEpoch);
    for (const [path, input, value] of bootSeeds(boot)) {
      this.cache.seed(path, input, value);
    }
    this.lastSeq = boot.hello.changeSeqHead;
    this.booted = true;
    this.connection.setState('ready');
    this.openFeed();
    // Streams a screen subscribed before the first boot finished start now (L30 §5.7).
    this.streams.startPending();
    this.cache.recheckAvailability();
  }

  private async helloAfterDrop(coreEpoch: number | undefined): Promise<void> {
    let hello: Hello;
    try {
      hello = (await this.raw('system.hello', {
        contractVersion: CONTRACT_VERSION,
        client: {
          kind: this.clientKind(),
          version: this.options.clientVersion ?? CONTRACT_VERSION,
        },
      })) as Hello;
    } catch (error) {
      this.linkFailure(error);
      return;
    }
    const before = this.connection.current;
    if (hello.instanceId !== before.instanceId || hello.dataEpoch !== before.dataEpoch) {
      // A different data set (wipe, restore, import): drop everything and reload (§5.5 step 1).
      this.blobAccess.clear();
      this.cache.clear();
      this.appliedSeq.clear();
      this.connection.announceHello('changed');
      (this.options.reload ?? defaultReload)();
      return;
    }
    this.connection.applyHello(hello, coreEpoch);
    this.connection.setState('ready');
    if (hello.changeSeqHead < this.lastSeq) {
      this.resync(hello.changeSeqHead);
    } else {
      this.streams.reopenAll();
    }
    this.connection.announceHello('same');
    this.cache.recheckAvailability();
  }

  private linkFailure(error: unknown): void {
    const failure = toKodaError(error);
    this.connection.setState(
      failure.code === 'contract.incompatible' ? 'incompatible' : 'reconnecting',
    );
  }

  private clientKind(): 'desktop' | 'pwa' | 'dev' {
    if (this.options.target === 'desktop') return 'desktop';
    return this.options.target === 'pwa' ? 'pwa' : 'dev';
  }

  private openFeed(): void {
    this.stopFeed?.();
    this.streams.setCursor('feed.changes', FEED_INPUT, this.lastSeq);
    this.stopFeed = this.streams.subscribe(
      'feed.changes',
      FEED_INPUT,
      (frame) => this.onFeed(frame),
      this.lastSeq,
    );
  }

  private onFeed(frame: StreamFrame): void {
    if (frame.type === 'items') {
      for (const item of frame.items as FeedItem[]) this.applyFeedItem(item);
      if (typeof frame.cursor === 'number') this.lastSeq = Math.max(this.lastSeq, frame.cursor);
    } else if (frame.type === 'resync' && typeof frame.head === 'number') {
      this.resync(frame.head);
    }
  }

  /** Applies one feed item unless the window already applied a newer command result for it. */
  applyFeedItem(item: FeedItem): void {
    if (item.seq <= this.lastSeq) return;
    this.lastSeq = item.seq;
    const applied = this.appliedSeq.get(topicEntity(item.topic, item.entityId));
    if (applied !== undefined && item.seq <= applied) return;
    this.cache.applyFeedItem(item);
  }

  /** L30 §5.5 step 4: clear `appliedSeq`, refetch mounted entries, subscribe from `head`. */
  private resync(head: number): void {
    this.appliedSeq.clear();
    this.lastSeq = head;
    this.streams.setCursor('feed.changes', FEED_INPUT, head);
    void this.cache.resync();
    this.streams.reopenAll();
  }

  /**
   * Private drafts have no feed topic, so a cached value can survive a save or deletion.
   */
  async readAfterWrites(path: QueryPath, input: unknown, write: CommandPath) {
    await this.commands.pending(write, input);
    return this.query(path, input);
  }

  private async query(
    path: ProcedurePath,
    input: unknown,
    onDispatch?: () => void,
    signal?: AbortSignal,
  ): Promise<unknown> {
    await this.connection.whenReady(signal);
    signal?.throwIfAborted();
    if (!this.connection.serves(path)) {
      throw new KodaError('rpc.not_found', { detail: `${path} is not in capabilities` });
    }
    onDispatch?.();
    return this.raw(path, input, signal);
  }

  private async raw(path: ProcedurePath, input: unknown, signal?: AbortSignal): Promise<unknown> {
    const call = procedureCall(this.transport.client, path);
    const result = await (signal ? call(input, { signal }) : call(input));
    this.connection.seen();
    return result;
  }

  private async openStream(
    path: StreamPath,
    input: unknown,
    signal: AbortSignal,
  ): Promise<AsyncIterator<unknown>> {
    // A stream the Core does not serve yet is not opened (L30 §5.3 capability gate).
    if (!this.connection.serves(path)) {
      throw new KodaError('rpc.not_found', { detail: `${path} is not in capabilities` });
    }
    const result = await procedureCall(this.transport.client, path)(input, { signal });
    if (typeof result !== 'object' || result === null || !(Symbol.asyncIterator in result)) {
      throw new KodaError('core.internal', { detail: `${path} returned no iterator` });
    }
    return (result as AsyncIterable<unknown>)[Symbol.asyncIterator]();
  }
}

function defaultReload(): void {
  window.location.replace('#/');
  window.location.reload();
}
