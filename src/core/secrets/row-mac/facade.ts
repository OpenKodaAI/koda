import { GuardrailsStateSchema, type GuardrailsState } from '@koda/contracts/entities/guardrails';
import type { Principal } from '@koda/contracts/principal';
import { SETTINGS_REGISTRY, type SettingKey } from '@koda/contracts/settings';
import type { ChangeFeed, Db, JsonValue } from '../../db';
import { KodaError, toIso } from '../../kernel';
import type { Integrity, ReviewInput } from './integrity';
import type { CoveredReader } from './reader';
import { STATE_TABLE, readState } from './state';

/**
 * `guardrails.reviewIntegrity` (L09 §3.2, §5.19; L03 §5.14 item 4): review clears the cap,
 * "Confirm these permissions" writes a new anchor. Neither re-signs a found value. The answer is
 * `guardrails.state`; until `core/guardrails` serves that view (package G), the state is read here
 * from the rows it names: the kill switch as decisions see it, the limit settings and the
 * integrity surface. Sandbox targets are package P's and are listed empty until it lands.
 */

export interface IntegrityFacade {
  reviewIntegrity(
    input: ReviewInput & { idempotencyKey?: string | undefined },
    principal: Principal,
  ): Promise<{ value: GuardrailsState; changeSeq: number }>;
}

export interface GuardrailsStateSource {
  state(): GuardrailsState;
}

function setting(settings: { get(key: string): JsonValue | undefined }, key: SettingKey): number {
  const stored = settings.get(key);
  if (typeof stored === 'number') return stored;
  const spec = SETTINGS_REGISTRY[key].default as { value?: unknown };
  return typeof spec.value === 'number' ? spec.value : 0;
}

/** The interim `guardrails.state` view (replaced by G's when it lands). */
export function interimStateSource(deps: {
  db: Db;
  reader: CoveredReader;
  integrity: Integrity;
  settings: { get(key: string): JsonValue | undefined };
}): GuardrailsStateSource {
  return {
    state() {
      const raw = readState(deps.db.conn);
      const kill = deps.reader.effective(STATE_TABLE, {
        id: 1,
        kill_engaged: raw.kill_engaged,
        engaged_at: raw.engaged_at,
        engaged_by: raw.engaged_by,
        review_pending: raw.review_pending,
      });
      const engaged = kill?.kill_engaged === 1;
      const at = typeof kill?.engaged_at === 'number' ? kill.engaged_at : null;
      const by = typeof kill?.engaged_by === 'string' ? kill.engaged_by : null;
      const s = (key: SettingKey) => setting(deps.settings, key);
      return GuardrailsStateSchema.parse({
        killSwitch: {
          engaged,
          engagedAt: engaged && at !== null ? toIso(at) : null,
          engagedBy: engaged ? by : null,
        },
        sandbox: [],
        limits: {
          attendedMinutes: s('guardrails.approvalExpiry.attendedMinutes'),
          unattendedMinutes: s('guardrails.approvalExpiry.unattendedMinutes'),
          remoteCallMinutes: s('guardrails.approvalExpiry.remoteCallMinutes'),
          unattendedWallMinutes: s('guardrails.limits.unattendedWallMinutes'),
          identicalCalls: s('guardrails.limits.identicalCalls'),
          repeatedCallResults: s('guardrails.limits.repeatedCallResults'),
          consecutiveFailures: s('guardrails.limits.consecutiveFailures'),
        },
        integrity: deps.integrity.view(),
      });
    },
  };
}

export function createIntegrityFacade(deps: {
  integrity: Integrity;
  feed: ChangeFeed;
  source: GuardrailsStateSource;
}): IntegrityFacade {
  return {
    async reviewIntegrity(input, principal) {
      if (principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
      await deps.integrity.review(
        'confirmAnchor' in input ? { confirmAnchor: true } : { reviewed: true },
      );
      const changeSeq = deps.feed.head();
      return { value: deps.source.state(), changeSeq };
    },
  };
}
