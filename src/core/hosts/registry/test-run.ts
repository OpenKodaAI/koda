import type * as z from 'zod';
import { HostIdSchema } from '@koda/contracts/entities/automation-runs';
import type { HostTestResultSchema } from '@koda/contracts/entities/hosts';
import type { HostTestStepId } from '@koda/contracts/views/hosts';
import { isKodaError, KodaError } from '../../kernel';
import type { HostRecord } from '../record';
import { POSIX_COMMAND, runScript, WINDOWS_COMMAND, windowsLine } from '../script';
import { asFailure, LinkFailure, routeOf, withOneLink } from '../ssh';
import type { Caller, RegistryDeps } from './deps';
import { settingsOf, type HostInput } from './input';
import { DEFAULTS } from './records';
import { draftRecord, recordOf } from './rows';

export type HostTestResult = z.infer<typeof HostTestResultSchema>;
type Target = { id: string } | { draft: HostInput };

const SHELL_MS = { posix: 10_000, windows: 30_000 };

/** `hosts.test`: every step on the way to a host, with its time. A failure is a step (L24b §5.4). */
export function createHostTest(deps: RegistryDeps) {
  const { clock, attempts, records, links, rows, secrets } = deps;

  function hostOf(target: Target, by: Caller): HostRecord {
    if ('id' in target) return recordOf(rows.get(target.id));
    const { draft } = target;
    const settings = { ...DEFAULTS, ...settingsOf(draft, deps.home), name: draft.name };
    const host = draftRecord('draft', settings);
    if (!draft.secretFormId) return host;
    secrets.authorizeForm(draft.secretFormId, by.clientId, { kind: 'host' });
    const { passphrase = null, password = null } = secrets.peekForm(draft.secretFormId);
    return { ...host, passphraseSecret: passphrase, passwordSecret: password };
  }

  return async (target: Target, by: Caller): Promise<HostTestResult> => {
    const host = hostOf(target, by);
    const own = 'id' in target;
    const signal = by.signal ?? new AbortController().signal;
    const steps: HostTestResult['steps'] = [];
    let hostKey: HostTestResult['hostKey'];
    let step: HostTestStepId = 'resolve';
    let since = clock.now();
    const end = (error?: KodaError) => {
      const { key, params } = error?.messageRef ?? { key: '' };
      steps.push({
        id: step,
        ok: !error,
        ms: Math.max(0, clock.now() - since),
        ...(error ? { errorCode: error.code } : {}),
        ...(params ? { detail: { key, params } } : {}),
      });
      since = clock.now();
    };
    let begun = false;
    const next = (id: HostTestStepId) => {
      if (begun) end();
      begun = true;
      step = id;
    };

    /** The way through other hosts uses their own links, so their keys are checked there. */
    const through: Parameters<typeof withOneLink>[2]['through'] = async (hops, inner) => {
      const { get, hop, findHop } = records;
      // A draft leaves nothing behind, so its hop must have a row already.
      const jump = await routeOf(host, hops, {
        get,
        hop: own ? hop : findHop,
        target: attempts.target,
      });
      if (!jump) throw new KodaError('host.invalid');
      try {
        return await links.need(jump.id, inner);
      } catch (error) {
        const { via = jump.id, event } = asFailure(error);
        const shown = links.shown(via);
        const known = { 'key-unknown': 'unknown', 'key-mismatch': 'mismatch' } as const;
        if (shown && (event === 'key-unknown' || event === 'key-mismatch'))
          hostKey = {
            alg: shown.alg,
            sha256: shown.sha256,
            known: known[event],
            via: HostIdSchema.parse(via),
          };
        throw error;
      }
    };

    try {
      await withOneLink(
        { attempts, clock },
        host,
        {
          signal,
          through,
          onStage: next,
          onKey(key) {
            if (own) links.showed(host.id, key);
            const { verdict } = key.check;
            const known = verdict === 'match' || verdict === 'unknown' ? verdict : 'mismatch';
            hostKey = { alg: key.alg, sha256: key.sha256, known };
          },
        },
        async (link) => {
          next('shell');
          const posix = link.platform === 'posix';
          const command = posix ? POSIX_COMMAND : WINDOWS_COMMAND;
          const script = posix ? 'echo koda-ok' : windowsLine("Write-Output 'koda-ok'");
          const answer = await runScript(
            link.exec,
            command,
            script,
            { timeoutMs: SHELL_MS[link.platform], signal },
            clock,
          );
          if (!answer.stdout.includes('koda-ok')) throw new KodaError('host.unsupported_platform');
          next('probe');
          await deps.probe(link, signal);
        },
      );
      end();
    } catch (error) {
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      end(isKodaError(error) || error instanceof LinkFailure ? error : asFailure(error));
    }
    return { steps, ...(hostKey ? { hostKey } : {}) };
  };
}
