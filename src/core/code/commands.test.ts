import { describe, expect, it } from 'vitest';
import { migratedTestDb } from '../db/testing';
import { gitFixture, commit, putBlob } from './testing';
import { FakeClock, KodaError } from '../kernel';
import { tempDir } from '../kernel/testing';
import { Git } from './commands';
import type { KnowledgeGitDeps } from './ports';

function probe(output: string, exitCode = 0, repeats = 1) {
  let killed = false;
  let timeout = 0;
  const exec: KnowledgeGitDeps['workspace']['exec'] = async (_, args, opts) => {
    expect(opts).toMatchObject({ owner: 'git', stdoutOnly: true, env: { GIT_ALLOW_PROTOCOL: '' } });
    expect(args).toContain('core.fsmonitor=false');
    timeout = opts.timeoutMs;
    return {
      pid: 12,
      pgid: 12,
      output: (async function* () {
        const bytes = Buffer.from(output);
        for (let i = 0; i < repeats; i++) yield bytes;
      })(),
      exited: Promise.resolve({ exitCode, signal: null }),
      write() {},
      endInput() {},
      kill() {
        killed = true;
      },
    };
  };
  const dir = tempDir();
  const git = new Git(
    {
      workspace: { exec, platform: 'linux', target: { kind: 'local' } },
      env: {},
      clock: new FakeClock(),
    },
    dir.path,
    new AbortController().signal,
  );
  return { git, cleanup: dir.cleanup, killed: () => killed, timeout: () => timeout };
}

describe('L13 AC 19: Git capabilities and binary boundaries', () => {
  it.each(['git version 2.38.9', 'bad version'])('refuses %s before operating', async (version) => {
    const t = probe(version);
    try {
      await expect(t.git.requireGit(false)).rejects.toMatchObject({
        code: 'knowledge.source_unavailable',
      });
    } finally {
      t.cleanup();
    }
  });
  it('requires a recognized pinning option before any transfer', async () => {
    const t = probe('git version 2.39.2.windows.1\n');
    try {
      await t.git.requireGit(false);
      await expect(t.git.requireGit(true)).rejects.toMatchObject({
        code: 'knowledge.source_unavailable',
      });
    } finally {
      t.cleanup();
    }
  });
  it('kills a process that exceeds its binary response without exposing its output', async () => {
    const t = probe('synthetic repository bytes');
    try {
      await expect(t.git.run(['version'], 3)).rejects.toMatchObject({
        code: 'knowledge.repo_invalid',
      });
      expect(t.killed()).toBe(true);
    } finally {
      t.cleanup();
    }
  });
});

it.each(['sha1', 'sha256'] as const)(
  'L13 AC 19: streams a committed %s tree with the real offline Git process',
  async (algorithm) => {
    const kernel = migratedTestDb();
    try {
      const { git } = await gitFixture(kernel, process.env);
      await git.requireGit(true);
      await git.init(algorithm, async () => {});
      const hash = await putBlob(git, 'text');
      const revision = await commit(git, ['100644 blob ' + hash + '\tdocument.md']);
      expect(revision.length).toBe(algorithm === 'sha1' ? 40 : 64);
      const tree = await git.run(['ls-tree', '-rz', '--end-of-options', revision], 512, {
        inRepo: true,
      });
      expect(tree.toString()).toBe('100644 blob ' + hash + '\tdocument.md\0');
    } finally {
      kernel.close();
    }
  },
);

it('L13 AC 19: kills and reaps a transfer as soon as staging exceeds quota', async () => {
  const clock = new FakeClock();
  const dir = tempDir();
  let exit!: () => void;
  const ended = new Promise<void>((done) => {
    exit = done;
  });
  let killed = '';
  let reaped = false;
  const exec: KnowledgeGitDeps['workspace']['exec'] = async () => ({
    pid: 12,
    pgid: 12,
    output: (async function* () {
      clock.advance(55);
      await ended;
      yield new Uint8Array();
    })(),
    exited: ended.then(() => {
      reaped = true;
      return { exitCode: null, signal: 'SIGKILL' };
    }),
    write() {},
    endInput() {},
    kill(signal) {
      killed = signal ?? '';
      exit();
    },
  });
  const git = new Git(
    { workspace: { exec, platform: 'linux', target: { kind: 'local' } }, env: {}, clock },
    dir.path,
    new AbortController().signal,
  );
  try {
    await expect(
      git.run(['fetch'], 0, {
        measure: async (mode) => {
          expect(mode).toBe('sample');
          throw new KodaError('storage.quota_exceeded');
        },
      }),
    ).rejects.toMatchObject({ code: 'storage.quota_exceeded' });
    expect(killed).toBe('SIGKILL');
    expect(reaped).toBe(true);
  } finally {
    dir.cleanup();
  }
});

it.each([
  ['diff', 15_000],
  ['clone', 1_800_000],
  ['fetch', 120_000],
] as const)('L20 §5.1: enforces the %s deadline', async (command, ms) => {
  const t = probe('');
  try {
    await t.git.run([command], 0);
    expect(t.timeout()).toBe(ms);
  } finally {
    t.cleanup();
  }
});
it('L20 §5.1: stops streamed output over 32 MiB and reaps the process', async () => {
  const t = probe('x'.repeat(1024 * 1024), 0, 33);
  try {
    let received = 0;
    const read = async () => {
      for await (const chunk of t.git.stream(['ls-tree'])) received += chunk.byteLength;
    };
    await expect(read()).rejects.toMatchObject({ code: 'knowledge.too_large' });
    expect(received).toBe(32 * 1024 * 1024);
    expect(t.killed()).toBe(true);
  } finally {
    t.cleanup();
  }
});
