import { lstatSync } from 'node:fs';
import type { WriteTx } from '../../db';
import { skillDirectories, type SkillCli, type SkillLease } from '../../skills';
import type { WatchHandle } from '../../workspace';
import type { Kernel } from './types';
import { skillOwnership } from './m6-runtime-files-ownership';
import type { fileAuthority, RuntimeFileRequest, RuntimeFilesDeps } from './m6-runtime-files-scope';

export interface Reader {
  input: RuntimeFileRequest;
  live(): boolean;
  synced(): boolean;
  valid(): boolean;
  release(): Promise<void>;
  warned: boolean;
}

export function readerKey(sessionId: string, agentId: string) {
  return sessionId + '/' + agentId;
}

function notice(k: Kernel, d: RuntimeFilesDeps, reader: Reader, key: string) {
  if (reader.warned) return;
  const { conversationId, sessionId } = reader.input;
  k.db.write((tx) => {
    const { ord } = tx.conn
      .prepare<[string], { ord: number }>(
        'select coalesce(max(ord),0)+1 ord from messages where conversation_id=?',
      )
      .get(conversationId)!;
    const messageId = k.ids.next('msg');
    d.runs.get().log.append(tx, sessionId, {
      type: 'message.created',
      principal: 'system',
      messageId,
      payload: {
        messageId,
        ord,
        author: { kind: 'system' },
        blocks: [],
        notice: { kind: 'run', key },
      },
    });
    tx.afterCommit(() => {
      reader.warned = true;
    });
  });
}

export function cliSkills(
  k: Kernel,
  d: RuntimeFilesDeps,
  authority: ReturnType<typeof fileAuthority>,
  readers: Map<string, Reader>,
): SkillCli {
  const marked = new WeakMap<WriteTx, Set<string>>();
  const holders = (root: string) => [...readers.values()].filter((r) => r.input.cwd === root);
  return {
    ownership: skillOwnership(d.secrets.bound),
    session(agentId, sessionId) {
      const current = readers.get(readerKey(sessionId, agentId));
      if (!current?.valid()) return;
      const { cwd, target, external } = current.input;
      return { root: cwd, runtime: target.runtime, external };
    },
    canUseRoot(root) {
      const entries = holders(root);
      return entries.length ? entries.some((r) => r.valid()) : authority.inactive(root);
    },
    canGenerate: authority.generated,
    reviewed(path, digest) {
      const review = d.m3.procs.files.review(path, lstatSync(path));
      return review === 'allow' || (review !== 'deny' && review.fingerprint === digest);
    },
    gitCommonDir(root) {
      const holder = holders(root).find((r) => r.valid());
      if (holder) return authority.common(holder.input);
    },
    taint(tx, sessionId, _skillId, agentId) {
      const root = readers.get(readerKey(sessionId, agentId))?.input.cwd;
      if (!root) return;
      const seen = marked.get(tx) ?? new Set<string>();
      marked.set(tx, seen);
      for (const reader of holders(root)) {
        const id = reader.input.sessionId;
        if (!reader.live() || seen.has(id)) continue;
        seen.add(id);
        d.m3.guardrails.policy.taint.raise(id, 'tainted', 'skill_external_edit', tx);
      }
    },
    warn(sessionId, key, agentId) {
      const reader = readers.get(readerKey(sessionId, agentId));
      if (reader?.valid()) notice(k, d, reader, key);
    },
  };
}

const SETTLE_MS = 100;
const MANIFEST_CHECK_MS = 2_000;
export function watchSkills(
  k: Kernel,
  reader: Reader,
  lease: SkillLease,
  refresh: () => Promise<void>,
) {
  let watch: WatchHandle | undefined;
  let cancelEvent: (() => void) | undefined;
  let cancelProbe: (() => void) | undefined;
  let checking = false;
  let dirty = false;
  let closed = false;

  function changed() {
    if (closed) return;
    dirty = true;
    if (checking) return;
    cancelEvent?.();
    cancelEvent = k.clock.setTimer(SETTLE_MS, check);
  }
  function arm() {
    // Native events may be lost. Debouncing a steady stream must not postpone this check.
    cancelProbe = k.clock.setTimer(MANIFEST_CHECK_MS, check);
  }
  function check() {
    if (closed || checking) return;
    cancelEvent?.();
    cancelProbe?.();
    const received = dirty;
    dirty = false;
    // This runs every two seconds in each live session. Read the authority only for a refresh (R4050).
    if ((!received && lease.untouched()) || !reader.valid()) {
      arm();
      return;
    }
    checking = true;
    void refresh()
      .catch(() => k.logger.warn('Skill refresh failed.'))
      .finally(() => {
        checking = false;
        if (closed) return;
        arm();
        if (dirty) changed();
      });
  }
  try {
    skillDirectories.exact(lease.root);
    watch = reader.input.workspace.watch(lease.root, { recursive: true, ignore: [] }, changed);
  } catch {
    k.logger.warn('Skill watcher unavailable.');
  }
  arm();
  return () => {
    closed = true;
    cancelEvent?.();
    cancelProbe?.();
    watch?.[Symbol.dispose]();
  };
}
