import { watch } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { cliTurns } from './cli-turns';
import type { ArtifactCatalog } from './catalog';
import { scanLocation, watchedRoot, skipName, type Root } from './paths';
import type { ArtifactDeps, ArtifactRun, ArtifactWatch } from './ports';
import { tree } from './tree';

const DEBOUNCE = 500;
const RECOVER = 60_000;
const DEGRADED = 10 * 60_000;
const PERIODIC = 6 * 3_600_000;
const native: ArtifactWatch = (root, changed, error) => {
  const watcher = watch(root, { recursive: true, persistent: false }, (_event, name) =>
    changed(name),
  );
  watcher.on('error', error);
  return () => watcher.close();
};
interface Entry {
  path: string;
  close?: () => void;
  cancel?: () => void;
  debounce: Map<string, () => void>;
}
export function watchers(deps: ArtifactDeps, app: ArtifactCatalog) {
  const turns = cliTurns(deps, app, scan, background);
  const active = new Map<string, Entry>();
  const recent = new Map<string, number>();
  const timers = new Map<string, () => void>();
  const inflight = new Set<Promise<void>>();
  let started = false;
  let stopped = false;
  const watching = (id: string) =>
    started &&
    !stopped &&
    (deps.agents.watchable?.(id) ?? Array.from(deps.agents.ids()).includes(id));
  function outputChanged(id: string) {
    if (watching(id)) background(id, true);
    else forget(id);
  }
  function pending(id: string) {
    timers.get(id)?.();
    timers.delete(id);
    if (stopped) return;
    const next = deps.db.conn
      .prepare(
        "select min(pending_version_until) from artifacts where agent_id=? and state='present' and registered_root=?",
      )
      .pluck()
      .get(id, deps.agents.output(id) ?? null);
    if (typeof next !== 'number') return;
    timers.set(
      id,
      deps.clock.setTimer(Math.max(1, next - deps.clock.now()), () => background(id)),
    );
  }
  async function scan(id: string, run?: ArtifactRun, others?: readonly ArtifactRun[]) {
    if (!run && turns.defer(id)) return { added: 0, changed: 0, missing: 0 };
    const { mounted, result } = await app.scan(id, run, others);
    const item = active.get(id);
    if (!mounted && item?.close) degraded(id, item);
    recent.set(id, deps.clock.now());
    pending(id);
    return result;
  }
  function background(id: string, restart = false) {
    if (stopped) return;
    const work = (restart ? refresh(id) : scan(id))
      .then(
        () => {},
        () => {
          deps.logger.warn('artifact rescan failed', { agentId: id });
        },
      )
      .finally(() => inflight.delete(work));
    inflight.add(work);
  }
  function schedule(id: string, item: Entry, recovering = false) {
    item.cancel?.();
    const delay = recovering ? RECOVER : item.close ? PERIODIC : DEGRADED;
    item.cancel = deps.clock.setTimer(delay, () => {
      if (active.get(id) !== item) return;
      if (!recovering && (!item.close || deps.agents.output(id) !== item.path)) {
        background(id, true);
        return;
      }
      background(id);
      schedule(id, item);
    });
  }
  function degraded(id: string, item: Entry, runtimeError = false) {
    if (active.get(id) !== item || (runtimeError && !item.close)) return;
    item.close?.();
    delete item.close;
    schedule(id, item, runtimeError);
  }
  function debounce(id: string, item: Entry, path: string) {
    if (active.get(id) !== item) return;
    item.debounce.get(path)?.();
    item.debounce.set(
      path,
      deps.clock.setTimer(DEBOUNCE, () => {
        if (active.get(id) !== item) return;
        for (const cancel of item.debounce.values()) cancel();
        item.debounce.clear();
        background(id);
      }),
    );
  }
  async function changed(id: string, item: Entry, path: string | null) {
    if (!path || isAbsolute(path)) {
      debounce(id, item, '');
      return;
    }
    const parts = path.split(/[\\/]/);
    if (['.gitignore', '.kodaignore'].includes(parts.at(-1) ?? '')) {
      debounce(id, item, '');
      return;
    }
    if (parts.some(skipName)) return;
    const absolute = join(item.path, ...parts);
    if (await tree(deps, item.path).allowed(absolute)) debounce(id, item, absolute);
  }
  function forget(id: string) {
    const existing = active.get(id);
    active.delete(id);
    recent.delete(id);
    timers.get(id)?.();
    timers.delete(id);
    if (!existing) return;
    existing.close?.();
    existing.cancel?.();
    for (const cancel of existing.debounce.values()) cancel();
  }
  async function refresh(id: string) {
    forget(id);
    const path = scanLocation(deps, id);
    if (stopped || !path) return;
    // Reserve this attempt before probing so failure can retry and a later refresh can retire it.
    const item: Entry = { path, debounce: new Map() };
    active.set(id, item);
    let root: Root | undefined;
    try {
      root = await watchedRoot(deps, path);
    } catch (error) {
      degraded(id, item);
      throw error;
    }
    if (active.get(id) !== item) return;
    if (scanLocation(deps, id) !== path || (started && !watching(id))) {
      forget(id);
      return;
    }
    try {
      if (root && deps.agents.output(id) === path)
        item.close = (deps.watch ?? native)(
          root.path,
          (path) => void changed(id, item, path).catch(() => degraded(id, item, true)),
          () => degraded(id, item, true),
        );
    } catch {
      degraded(id, item);
    }
    schedule(id, item);
    await scan(id);
  }
  async function onList(id: string) {
    const last = recent.get(id);
    const current = active.get(id);
    if (watching(id) && current?.path !== scanLocation(deps, id)) await refresh(id);
    else if (last === undefined || last + DEGRADED < deps.clock.now()) await scan(id);
    return Boolean(active.get(id)?.close);
  }
  async function start() {
    started = true;
    for (const id of deps.agents.ids()) {
      // It runs beside the first requests, so the Core can close in the middle of it.
      if (stopped) return;
      await refresh(id).catch(() =>
        deps.logger.warn('artifact watch unavailable', { agentId: id }),
      );
    }
  }
  async function stop() {
    stopped = true;
    for (const id of active.keys()) forget(id);
    for (const cancel of timers.values()) cancel();
    timers.clear();
    await Promise.allSettled(inflight);
  }
  return {
    start,
    stop,
    refresh,
    outputChanged,
    scan,
    onList,
    forget,
    pending,
    beginCliTurn: turns.begin,
  };
}
