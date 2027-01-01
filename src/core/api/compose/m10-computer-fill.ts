import { createVaultFill } from '../../computer';
import { createFills, type CoreLinks, type FillOwner, type HomeCalls } from '../../hosts';
import { KodaError } from '../../kernel';
import type { SecretRedactor, SecretStore } from '../../secrets';
import type { M3Area } from './m3';
import { originOf } from './m7-host-home';
import { vaultEntries } from './m9-tools';
import type { Kernel } from './types';

/**
 * The vault of this desktop for the browser of a host (L24b §5.20, L23 §5.11). The rules are the
 * ones of a fill here, and the caller counts as tainted. The person is asked each time, and reads
 * the host and the site that this desktop has checked.
 */

/** A host does not say when its page closed, and the copy of the page can still come (L03 §5.3). */
const PRIMED_MS = 24 * 3_600_000;
const TOOL = 'browser_fill_secret';
const CLASSES = ['computer', 'send'] as const;
const ASKS_EACH_TIME = {
  ...{ ownObservationOnly: false, askAlways: true, granted: false, grantOffered: false },
};

export interface HomeFillParts {
  m3: Pick<M3Area, 'guardrails' | 'safety'>;
  redactor: SecretRedactor;
  store: Pick<SecretStore, 'resolve'>;
  cores: Pick<CoreLinks, 'current'>;
  hostName(hostId: string): string;
}

export function homeFills(
  k: Kernel,
  { m3, redactor, store, cores, hostName }: HomeFillParts,
  calls: Pick<HomeCalls, 'find' | 'save' | 'pending' | 'isServed'>,
) {
  const { policy } = m3.guardrails;
  const { approvals } = m3.safety;
  const origin = originOf(k.db.conn);
  const entry = vaultEntries(k);
  const vault = createVaultFill({ clock: k.clock, store, redactor, entry });

  function decide(
    { runId, agentId, sessionId }: Parameters<FillOwner['check']>[0],
    { callId, secretRef, fields }: Parameters<FillOwner['check']>[1],
    again: boolean,
  ) {
    const { external, unattended } = origin(runId);
    const question = {
      ...{ runId, agentId, sessionId, stepId: callId, toolName: TOOL, classes: CLASSES },
      ...{ argsDigest: '', args: { secret_ref: secretRef, fields } },
      facts: { computer: () => ASKS_EACH_TIME },
      recorded: {
        ...{ external, unattended, tainted: true },
        mode: policy.guardrails.effectiveMode(runId),
      },
      ...(again ? { dispatchRecheck: true as const } : {}),
    };
    return { question, verdict: policy.guardrails.decide(question) };
  }

  const owner: FillOwner = {
    check({ agentId }, { secretRef: ref, frameOrigin, fields }) {
      const found = entry(ref);
      const own = found?.requestedByAgent == null || found.requestedByAgent === agentId;
      if (found?.kind !== 'login' || !own || !found.allowOnHosts)
        throw new KodaError('computer.secret_not_on_host');
      for (const field of fields) vault.check({ agentId, ref, field, frameOrigin });
    },
    raise(tx, run, call) {
      const { question, verdict } = decide(run, call, false);
      policy.guardrails.recordDecision(tx, question, verdict, null);
      if (verdict.decision === 'deny') throw new KodaError('guardrail.denied');
      const label = entry(call.secretRef)?.label ?? '';
      const row = (labelKey: string, value: string) => ({
        labelKey,
        value: redactor.redact(value).text,
      });
      return approvals.raise(
        {
          ...{ kind: 'tool', hostCall: true, runId: run.runId, stepId: null },
          details: {
            rows: [
              row('guardrails.detail.host', hostName(run.hostId)),
              row('computer.fill.site', call.frameOrigin),
              ...call.fields.map((field) => row(`computer.fill.${field}`, label)),
            ],
            ...{ external: verdict.details?.external ?? false, global: false },
          },
          ...{ options: ['allow-once', 'deny'], alwaysOffered: false },
          ...{ reasonCodes: [...verdict.reasonCodes], toolName: TOOL, classes: CLASSES },
          target: call.frameOrigin.slice(0, 512),
        },
        tx,
      ).approvalId;
    },
    still(tx, run, call) {
      const { question, verdict } = decide(run, call, true);
      if (verdict.decision !== 'deny') return;
      policy.guardrails.recordDecision(tx, question, verdict, null);
      throw new KodaError('guardrail.denied');
    },
    async value({ agentId }, { callId, secretRef: ref, frameOrigin }, field) {
      const scopeId = `fill:${callId}:${field}`;
      const value = await vault.resolve({ agentId, ref, field, frameOrigin, scopeId });
      k.clock.setTimer(PRIMED_MS, () => {
        vault.forget(scopeId);
        redactor.release(scopeId);
      });
      return value;
    },
  };
  return createFills({
    ...{ db: k.db, calls, cores, owner },
    logger: k.logger.child({ module: 'host-home' }),
  });
}
