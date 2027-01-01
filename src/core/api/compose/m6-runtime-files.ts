import { KodaError } from '../../kernel';
import type { SkillLease, SkillsModule } from '../../skills';
import { createKeyedMutex } from '../../storage';
import {
  fileAuthority,
  refused,
  type RuntimeFileRequest,
  type SkillProbe,
  type RuntimeFilesDeps,
} from './m6-runtime-files-scope';
import { turnInputs } from './m6-runtime-files-input';
import { attachmentCopies } from './m6-runtime-files-copies';
import { observeTurn } from './m6-runtime-files-journal';
import { cliSkills, readerKey, watchSkills, type Reader } from './m6-runtime-files-skills';
import type { Kernel } from './types';

// Native filesystem errors can include workspace paths and original upload names.
function turnFailure(error: unknown): never {
  throw new KodaError(error instanceof KodaError ? error.code : 'guardrail.denied');
}

export function buildRuntimeFiles(k: Kernel, d: RuntimeFilesDeps, skills: () => SkillsModule) {
  const readers = new Map<string, Reader>();
  const mutex = createKeyedMutex();
  const authority = fileAuthority(k, d);
  const cli = cliSkills(k, d, authority, readers);
  const inputs = turnInputs(k, d);
  const copies = attachmentCopies(k, d, cli);
  let closing = false;
  let off: (() => void) | undefined;
  let recovery = Promise.resolve();

  function lease(input: RuntimeFileRequest) {
    const { sessionId, agentId, cwd, workspace } = input;
    const key = readerKey(sessionId, agentId);
    if (closing || readers.has(key)) refused();
    const scope = authority.acquire(input);
    let skill: SkillLease | undefined;
    let stopWatching: (() => void) | undefined;
    let current: string | undefined;
    let staged: Awaited<ReturnType<typeof copies.stage>> | undefined;
    let paths: (() => readonly string[]) | undefined;
    let finish: (() => Promise<void>) | undefined;
    let released: Promise<void> | undefined;
    let deciding = 0;
    let known: boolean | undefined;
    /** Nothing else runs inside one synchronous decision, so its checks share one read (R4050). */
    function together(decide: () => boolean) {
      deciding++;
      try {
        return decide();
      } finally {
        if (--deciding === 0) known = undefined;
      }
    }
    const reader: Reader = {
      input,
      warned: false,
      live: () => skill !== undefined,
      synced: () => together(() => valid() && !reader.warned && !!skill?.synced()),
      valid: () => (deciding ? (known ??= scope.valid(current)) : scope.valid(current)),
      release,
    };
    const authorized = () => !closing && !released && reader.valid();
    const valid = () =>
      together(() => {
        if (!authorized()) return false;
        try {
          paths?.();
          return true;
        } catch {
          return false;
        }
      });
    const check = (signal: AbortSignal) => {
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      if (!authorized()) refused();
    };
    async function refresh() {
      if (skill && reader.valid()) await skill.beforeTurn();
    }
    async function before(runId: string, signal: AbortSignal) {
      check(signal);
      if (current) refused();
      scope.bind(runId);
      current = runId;
      reader.warned = false;
      if (skill) await skill.beforeTurn();
      else {
        skill = await skills().materialize(agentId, sessionId);
        if (authority.generated(skill.root))
          stopWatching = watchSkills(k, reader, skill, () => mutex.run(key, refresh));
      }
      check(signal);
      const { items, verify } = await inputs.prepare(input, runId, signal, () => check(signal));
      if (items.length) staged = await copies.stage(cwd, items, verify, signal);
      verify();
      finish = await observeTurn(k, d, input, scope, runId);
      verify();
      paths =
        staged?.paths ??
        (() => {
          verify();
          return [];
        });
    }
    async function after(runId: string) {
      if (current !== runId) return;
      paths = undefined;
      try {
        await refresh().finally(() => finish?.());
      } finally {
        try {
          inputs.end(runId);
          await staged?.remove();
        } finally {
          staged = undefined;
          finish = undefined;
          current = undefined;
        }
      }
    }
    function release() {
      return (released ??= mutex
        .run(key, async () => {
          stopWatching?.();
          try {
            if (current) await after(current);
          } finally {
            try {
              await skill?.release();
            } finally {
              skill = undefined;
              readers.delete(key);
            }
          }
        })
        .catch(turnFailure));
    }
    readers.set(key, reader);
    return {
      outputDir: scope.outputDir,
      attachments(runId: string) {
        if (!paths || runId !== current || !authorized()) refused();
        try {
          return paths();
        } catch {
          refused();
        }
      },
      cwd,
      workspace,
      valid,
      release,
      beforeTurn: (runId: string, signal: AbortSignal) =>
        mutex.run(key, () => before(runId, signal)).catch(turnFailure),
      afterTurn: (runId: string) => mutex.run(key, () => after(runId)).catch(turnFailure),
    };
  }

  function skillsSynced(input: SkillProbe) {
    if (closing || !input.sessionId) return false;
    try {
      const target = authority.preview(input);
      if (!target) return false;
      const reader = readers.get(readerKey(input.sessionId, input.agentId));
      if (!reader) return skills().canMaterialize(input.agentId, target);
      return (
        reader.input.target.runtime === target.runtime &&
        reader.input.cwd === target.root &&
        reader.input.external === target.external &&
        reader.synced()
      );
    } catch {
      return false;
    }
  }
  function resume() {
    const load = d.secrets.rowMac.unlockLoad();
    recovery = recovery
      .then(async () => {
        await load;
        if (
          !closing &&
          load === d.secrets.rowMac.unlockLoad() &&
          d.secrets.vault.state() === 'unlocked'
        ) {
          await copies.recover();
          await skills().recoverCheckouts();
        }
      })
      .catch(() => k.logger.warn('Runtime file recovery deferred.'));
  }
  return {
    cli,
    inputs,
    lease,
    skillsSynced,
    recovered: () => recovery,
    async start() {
      off ??= d.secrets.vault.onUnlocked(resume);
      if (d.secrets.vault.state() === 'unlocked') {
        await d.secrets.rowMac.unlockLoad();
        if (!closing) await copies.recover();
      }
    },
    async close() {
      closing = true;
      off?.();
      await recovery;
      const result = await Promise.allSettled(
        [...readers.values()].map((entry) => entry.release()),
      );
      if (result.some((r) => r.status === 'rejected'))
        k.logger.warn('Runtime file cleanup deferred.');
    },
  };
}
