import type { TerminalEvent, TerminalView } from '@koda/contracts/entities/terminals';
import { fail, type MockKernel } from '../kernel';
import type { MockContext } from '../handlers/types';
import { MOCK_FEED_LIMITS } from '../feed';
import { StreamQueue } from '../simulator/stream-queue';

type Output = Extract<TerminalEvent, { kind: 'output' }>;
type Input = (data: string) => boolean;
type Start = Pick<TerminalView, 'title' | 'cwd' | 'kind'> &
  Partial<Pick<TerminalView, 'repoId' | 'worktreeId' | 'hostId' | 'cols' | 'rows'>>;
const size = (text: string) => new TextEncoder().encode(text).byteLength;
class Screen {
  readonly chunks: Output[] = [];
  readonly listeners = new Set<() => void>();
  seq = 0;
  private bytes = 0;
  constructor(
    readonly row: TerminalView,
    readonly input?: Input,
  ) {}
  wake() {
    for (const listener of this.listeners) listener();
  }
  append(data: string) {
    this.chunks.push({ kind: 'output', seq: ++this.seq, data });
    this.bytes += size(data);
    while (
      this.bytes > MOCK_FEED_LIMITS.bufferBytes ||
      this.chunks.length > MOCK_FEED_LIMITS.bufferItems
    ) {
      this.bytes -= size(this.chunks.shift()?.data ?? '');
    }
    this.wake();
  }
  snapshot() {
    const data = this.chunks.map((c) => c.data).join('');
    return {
      type: 'snapshot',
      cursor: this.seq,
      value: { kind: 'snapshot', seq: this.seq, data },
    } as const;
  }
  async *read(ctx: MockContext, streamId?: string, after?: number) {
    const subscription = ctx.feed.openJournal(ctx.clientId, streamId, ctx.signal);
    const queue = new StreamQueue<true>(ctx.kernel.timers, subscription.signal);
    let idle = false;
    const listener = () => {
      if (idle) {
        idle = false;
        queue.push(true);
      }
    };
    this.listeners.add(listener);
    try {
      while (!subscription.signal.aborted) {
        const floor = this.seq - this.chunks.length;
        if (after === undefined || after < floor || after > this.seq) {
          after = this.seq;
          yield this.snapshot();
          continue;
        }
        const item = this.chunks[after - floor];
        if (item) {
          after = item.seq;
          yield { type: 'items' as const, items: [item], cursor: after };
          continue;
        }
        if (this.row.state === 'exited' || this.row.state === 'lost') {
          yield {
            type: 'items' as const,
            items: [{ kind: 'exit' as const, code: this.row.exitCode }],
            cursor: after,
          };
          yield { type: 'end', reason: 'completed' } as const;
          return;
        }
        idle = true;
        const changes = await queue.next(0);
        idle = false;
        if (changes?.length === 0) yield { type: 'heartbeat', at: ctx.kernel.iso() } as const;
      }
    } finally {
      this.listeners.delete(listener);
      subscription.close();
    }
  }
}
export class MockTerminals {
  private readonly screens = new Map<string, Screen>();
  constructor(private readonly kernel: MockKernel) {}
  seed(row: TerminalView, data: string, input?: Input) {
    const screen = new Screen(row, input);
    if (data) screen.append(data);
    this.screens.set(row.id, screen);
  }
  list(worktreeId?: string) {
    return [...this.screens.values()]
      .map((s) => s.row)
      .filter((row) => !worktreeId || row.worktreeId === worktreeId);
  }
  get(id: string) {
    return this.screens.get(id) ?? fail('rpc.not_found');
  }
  active(id: string) {
    const screen = this.get(id);
    if (screen.row.state === 'lost') fail('terminal.lost');
    if (screen.row.state !== 'running') fail('terminal.exited');
    return screen;
  }
  change(id: string, remove = false) {
    const op = remove ? 'delete' : 'upsert';
    this.kernel.change('status', null, 'invalidate');
    return this.kernel.change('terminals', id, op);
  }
  checkCapacity(worktreeId?: string) {
    if (this.screens.size >= 64 || (worktreeId && this.list(worktreeId).length >= 20))
      fail('terminal.limit');
  }
  start(target: Start, data = '', input?: Input) {
    this.checkCapacity(target.worktreeId);
    const row: TerminalView = {
      id: this.kernel.newId('trm'),
      state: 'running',
      exitCode: null,
      cols: 100,
      rows: 30,
      shell: target.kind === 'signin' ? 'signin' : 'zsh',
      ...target,
    };
    this.seed(row, data, input);
    this.change(row.id);
    return row;
  }
  /** Takes the right to type back from one device, or from all of them. */
  endInput(id: string, deviceId?: string): number {
    const row = this.screens.get(id)?.row;
    if (!row) return 0;
    const all = row.remoteInput ?? [];
    const left = deviceId ? all.filter((grant) => grant.deviceId !== deviceId) : [];
    if (left.length === all.length) return 0;
    row.remoteInput = left;
    this.change(id);
    return all.length - left.length;
  }
  restart(id: string, principal: 'local-desktop' | 'remote') {
    const { remoteInput: _, ...prior } = this.get(id).row;
    if (prior.kind === 'signin' && principal !== 'local-desktop') fail('rpc.forbidden');
    if (prior.state !== 'exited') fail('rpc.invalid_input');
    const row: TerminalView = {
      ...prior,
      kind: 'user',
      shell: 'zsh',
      state: 'running',
      exitCode: null,
    };
    this.seed(row, '');
    row.generation = this.change(id);
    return row;
  }
  write(id: string, data: string) {
    const s = this.active(id);
    if (size(data) > 65536) fail('rpc.invalid_input');
    if (s.row.kind === 'signin') {
      // A scripted sign-in can consume Enter, never retain or echo submitted text.
      if (s.input?.(data)) this.exit(id, 0);
      return;
    }
    s.append(data);
    if (/^(?:exit|logout)[\r\n]+$/.test(data)) this.exit(id, 0);
  }
  exit(id: string, code: number | null = null) {
    const s = this.get(id);
    if (s.row.state === 'exited') return;
    s.row.state = 'exited';
    delete s.row.generation;
    s.row.exitCode = code;
    if (s.row.kind === 'signin') s.chunks.length = 0;
    s.wake();
    this.change(id);
  }
  close(id: string) {
    this.exit(id);
    this.screens.delete(id);
    return this.change(id, true);
  }
}
