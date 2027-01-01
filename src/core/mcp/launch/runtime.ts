import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import * as z from 'zod';
import type { McpRuntimeView } from '@koda/contracts/entities/mcp';
import type { McpRuntimeEvent } from '@koda/contracts/entities/connection-flows';
import { publishEvent, type Db, type ChangeFeed, type EventPublisher } from '../../db';
import { eventBuffer, KodaError, type IdGenerator } from '../../kernel';
import type { ConnectionTransport } from '../../provider-net';
import { createKeyedMutex } from '../../storage';
import type { ManagedRuntimePin } from '../runtime-pins';
import type { McpLauncher } from '../ports';
import { type Kind, type CommandDeps, systemRuntime } from './commands';
import { createRuntimeConsumers } from './runtime-consumers';
import { stageRuntime, command } from './stage';

interface RuntimeDeps extends CommandDeps, EventPublisher {
  db: Db;
  feed: ChangeFeed;
  ids: IdGenerator;
  transport: ConnectionTransport;
  pin(kind: Kind): ManagedRuntimePin;
  stopRuntime(kind: Kind): Promise<string[]>;
  preferManaged(): boolean;
  /** On a host, what its desktop brought there and keeps up to date (L24b §5.34). */
  kept?(kind: Kind): { command: string; version: string } | undefined;
}
const row = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  consented_major: z.int(),
  sha256: z.string(),
});
function major(pin: ManagedRuntimePin) {
  return Number(pin.version.split('.')[0]);
}
type Progress = (event: McpRuntimeEvent) => void;
const erase = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 3 });
export function createRuntimeManager(d: RuntimeDeps) {
  const { db, clock, feed } = d;
  const root = join(d.root, 'runtime');
  const folder = (kind: Kind, version: string) => join(root, kind + '-' + version);
  const lock = createKeyedMutex();
  const shutdown = new AbortController();
  const { signal } = shutdown;
  const consumers = createRuntimeConsumers();
  const counts = new Map<string, number>();
  const retired = new Set<string>();
  const jobs = new Map<string, ReturnType<typeof eventBuffer<McpRuntimeEvent>>>();
  const installed = (kind: Kind) =>
    row.optional().parse(db.conn.prepare('SELECT * FROM mcp_runtimes WHERE kind=?').get(kind));
  async function collect(dir: string) {
    if (!counts.has(dir) && retired.has(dir)) {
      await erase(dir);
      retired.delete(dir);
    }
  }
  function publish(pin: ManagedRuntimePin, path: string) {
    const now = clock.now();
    db.write((tx) => {
      tx.conn
        .prepare(
          'INSERT OR REPLACE INTO mcp_runtimes(kind,version,path,sha256,consented_major,consented_at,installed_at) VALUES(?,?,?,?,?,?,?)',
        )
        .run(pin.kind, pin.version, path, pin.sha256, major(pin), now, now);
      publishEvent(d, tx, 'mcp.runtime_installed', 'local-desktop', {
        kind: pin.kind,
        version: pin.version,
      });
      feed.append(tx, [{ topic: 'mcp', entityId: null, op: 'invalidate' }]);
    });
  }
  async function activate(pin: ManagedRuntimePin, temp: string, stage: string, dest: string) {
    if (counts.has(dest)) throw new KodaError('mcp.install_failed');
    const old = join(temp, 'previous');
    if (existsSync(dest)) await rename(dest, old);
    try {
      await rename(stage, dest);
      publish(pin, dest);
    } catch (e) {
      if (existsSync(dest)) await erase(dest);
      if (existsSync(old)) await rename(old, dest);
      throw e;
    }
    retired.delete(dest);
  }
  async function provision(pin: ManagedRuntimePin, progress: Progress) {
    const { kind, version } = pin;
    const dest = folder(kind, version);
    const prior = installed(kind);
    if (
      db.conn
        .prepare('SELECT 1 FROM mcp_runtime_failures WHERE kind=? AND sha256=?')
        .get(kind, pin.sha256)
    )
      throw new KodaError('mcp.runtime_verify_failed');
    if (
      prior?.sha256 === pin.sha256 &&
      prior.version === version &&
      existsSync(command(dest, kind))
    )
      return;
    await mkdir(root, { mode: 0o700, recursive: true });
    const temp = await mkdtemp(dest + '.tmp-');
    const stage = join(temp, 'stage');
    try {
      await stageRuntime(d, pin, temp, stage, signal, progress);
      await activate(pin, temp, stage, dest);
      if (prior && prior.version !== version) {
        const path = folder(kind, prior.version);
        retired.add(path);
        await collect(path);
      }
    } catch (e) {
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      const error =
        e instanceof KodaError &&
        [
          'mcp.runtime_verify_failed',
          'mcp.runtime_download_failed',
          'guardrail.killed',
          'guardrail.denied',
          'rpc.cancelled',
        ].includes(e.code)
          ? e
          : new KodaError('mcp.install_failed');
      db.write((tx) => {
        if (error.code === 'mcp.runtime_verify_failed')
          tx.conn
            .prepare('INSERT OR IGNORE INTO mcp_runtime_failures VALUES(?,?,?)')
            .run(kind, pin.sha256, clock.now());
        publishEvent(d, tx, 'mcp.runtime_failed', 'system', { kind, code: error.code });
        feed.append(tx, [{ topic: 'mcp', entityId: null, op: 'invalidate' }]);
      });
      throw error;
    } finally {
      await erase(temp);
    }
  }
  const install = (kind: Kind, progress: Progress = () => {}) =>
    lock.run(kind, () => provision(d.pin(kind), progress));
  const acquire = (kind: Kind, controller?: AbortController) =>
    lock.run(kind, async () => {
      const system = await systemRuntime(d, kind, signal);
      const pin = d.pin(kind);
      const prior = installed(kind);
      if (system && (!d.preferManaged() || !prior)) return system;
      const kept = d.kept?.(kind);
      if (kept) return { source: 'managed' as const, ...kept, release: async () => {} };
      if (!prior || prior.consented_major !== major(pin))
        throw new KodaError('mcp.runtime_missing', {
          params: { tool: kind, offerManaged: 'true' },
        });
      await provision(pin, () => {});
      const dir = folder(kind, pin.version);
      db.write((tx) =>
        tx.conn
          .prepare('UPDATE mcp_runtimes SET last_used_at=? WHERE kind=?')
          .run(clock.now(), kind),
      );
      counts.set(dir, (counts.get(dir) ?? 0) + 1);
      const detach = controller && consumers.attach(controller, kind);
      let released = false;
      return {
        source: 'managed' as const,
        command: command(dir, kind),
        version: pin.version,
        async release() {
          if (released) return;
          released = true;
          detach?.();
          const count = (counts.get(dir) ?? 1) - 1;
          if (count) counts.set(dir, count);
          else counts.delete(dir);
          await collect(dir);
        },
      };
    });
  async function view(kind: Kind): Promise<McpRuntimeView> {
    const pin = d.pin(kind);
    const prior = installed(kind);
    const directory = folder(kind, pin.version);
    const info = {
      kind,
      pinned: pin.version,
      url: pin.url,
      bytes: pin.bytes,
      directory,
      consentedMajor: prior?.consented_major,
    };
    const system = await systemRuntime(d, kind, signal);
    if (system && (!d.preferManaged() || !prior))
      return { ...info, version: system.version, path: system.command, source: 'system' };
    if (prior) {
      const path = command(folder(kind, prior.version), kind);
      if (existsSync(path)) return { ...info, source: 'managed', version: prior.version, path };
    }
    return { ...info, source: 'none' };
  }
  function removeRuntime({ kind }: { kind: Kind }) {
    return lock.run(kind, async () => {
      const stoppedServers = await d.stopRuntime(kind);
      await consumers.stopProbes(kind);
      const prior = installed(kind);
      if (prior) {
        const dir = folder(kind, prior.version);
        retired.add(dir);
        await collect(dir);
        db.write((tx) => {
          tx.conn.prepare('DELETE FROM mcp_runtimes WHERE kind=?').run(kind);
          feed.append(tx, [{ topic: 'mcp', entityId: null, op: 'invalidate' }]);
        });
      }
      return { value: { ok: true as const, stoppedServers }, changeSeq: feed.head() };
    });
  }
  const installRuntime: McpLauncher['installRuntime'] = ({ kind }) => {
    const jobId = d.ids.next('job');
    const buffer = eventBuffer<McpRuntimeEvent>(clock);
    jobs.set(jobId, buffer);
    let step: McpRuntimeEvent['step'] = 'download';
    void install(kind, (item) => {
      step = item.step;
      buffer.push(item);
    })
      .then(
        () => buffer.push({ step: 'check', pct: 100, done: true }),
        (e: unknown) =>
          buffer.push({
            step,
            pct: 0,
            done: true,
            error: (e instanceof KodaError ? e : new KodaError('mcp.install_failed')).toJSON(),
          }),
      )
      .finally(() => {
        buffer.close();
        if (jobs.size > 100) jobs.delete(jobs.keys().next().value ?? '');
      });
    return { value: { jobId }, changeSeq: feed.head() };
  };
  const runtimeJob: McpLauncher['runtimeJob'] = ({ jobId }, caller) => {
    const job = jobs.get(jobId);
    if (!job) throw new KodaError('mcp.not_found');
    return job.read(0, caller.signal);
  };
  return {
    install,
    acquire,
    uses: consumers.uses,
    installRuntime,
    runtimeJob,
    removeRuntime,
    listRuntimes: () => Promise.all([view('node'), view('uv')]),
    async close() {
      shutdown.abort();
      await Promise.all(['node', 'uv'].map((kind) => lock.run(kind, () => {})));
    },
  };
}
export type RuntimeManager = ReturnType<typeof createRuntimeManager>;
