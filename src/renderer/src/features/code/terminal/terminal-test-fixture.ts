import { vi } from 'vitest';
import type { OutputOf } from '@/services';
import type { TerminalView } from '@/services/code';
import { exampleRepo } from '@/services/data/code-test-peer';
import { fixtureId } from '@/services/data/test-harness';

export const display = {
  cols: 124,
  write: vi.fn(),
  complete: vi.fn((done: () => void) => done()),
  writable: () => false,
  clear: vi.fn(),
  dispose: vi.fn(),
  type: (_data: string) => {},
  link: undefined as ((event: MouseEvent, url: string) => void) | undefined,
};
interface Options {
  disableStdin: boolean;
  linkHandler?: { activate: (event: MouseEvent, url: string) => void };
}
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options: Options;
    cols = 80;
    rows = 24;
    constructor(options: Options) {
      this.options = options;
      display.link = options.linkHandler?.activate;
    }
    open() {}
    loadAddon() {}
    focus() {}
    reset() {}
    clear = display.clear;
    dispose = display.dispose;
    write(text: string, done: () => void) {
      display.write(text);
      display.complete(done);
    }
    resize(cols: number, rows: number) {
      this.cols = cols;
      this.rows = rows;
    }
    onData(callback: (data: string) => void) {
      display.type = callback;
      display.writable = () => !this.options.disableStdin;
      return { dispose: vi.fn() };
    }
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    proposeDimensions() {
      return { cols: display.cols, rows: 22 };
    }
  },
}));

export const worktree = exampleRepo.worktrees[0]!;
export const session: TerminalView = {
  id: fixtureId('trm', 'one'),
  title: 'shell',
  kind: 'user',
  worktreeId: worktree.id,
  cwd: 'project',
  shell: 'zsh',
  state: 'running',
  exitCode: null,
  cols: 80,
  rows: 24,
  generation: 4,
};
export const retire: Array<() => void> = [];
type TerminalStream = OutputOf<'code.attachTerminal'>;
type TerminalFrame =
  TerminalStream extends AsyncGenerator<infer Frame, unknown, void> ? Frame : never;
export function streams() {
  const iterator: AsyncGenerator<TerminalFrame, unknown, void> = (async function* () {
    yield {
      type: 'snapshot' as const,
      cursor: 6,
      value: { kind: 'snapshot' as const, seq: 6, data: 'screen' },
    };
    yield {
      type: 'items' as const,
      cursor: 7,
      items: [{ kind: 'output' as const, seq: 7, data: 'next' }],
    };
    await new Promise<void>((resolve) => retire.push(resolve));
  })();
  // The loopback consumes the public generator interface. The transport owns the nominal client class.
  return iterator as TerminalStream;
}
export function ok() {
  return { value: { ok: true as const }, changeSeq: 1 };
}
