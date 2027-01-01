import { PROVIDER_LIMITS, type PlanInput } from '@koda/contracts/entities/provider';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { CredentialRow } from './store';

/**
 * Subscription plans (L04 §2.8, §5.11): `plan_monthly_micro` holds only a price the user typed or
 * confirmed; a runtime-reported plan name never sets a price. Every change of the name or the
 * price closes the open `plan_periods` row and opens a new one in the same transaction; removing
 * the credential closes its open row, which stays readable for L21.
 */

export interface PlanFields {
  plan_key: string | null;
  plan_name: string | null;
  plan_name_source: 'runtime' | 'user' | null;
  plan_monthly_micro: number | null;
}

/** USD → micro-USD; fails `provider.plan_invalid` outside $0–$10,000 or not finite (§5.12). */
export function planMicro(monthlyUsd: number): number {
  if (!Number.isFinite(monthlyUsd) || monthlyUsd < 0) throw new KodaError('provider.plan_invalid');
  if (monthlyUsd > PROVIDER_LIMITS.planMonthlyUsdMax) throw new KodaError('provider.plan_invalid');
  return Math.round(monthlyUsd * 1_000_000);
}

/** The plan columns after the user saves the credential dialog (`updateCredential.plan`). */
export function userPlan(row: CredentialRow, plan: PlanInput): PlanFields {
  // Plans describe a subscription: only `cli` credentials carry one (L04 §2.2 `plan_*`).
  if (row.kind !== 'cli') throw new KodaError('provider.plan_invalid', { detail: 'not cli' });
  const name = plan.name ?? row.plan_name;
  return {
    plan_key: plan.key ?? row.plan_key,
    plan_name: name,
    plan_name_source: plan.name !== undefined ? 'user' : row.plan_name_source,
    plan_monthly_micro:
      plan.monthlyUsd === undefined
        ? row.plan_monthly_micro
        : plan.monthlyUsd === null
          ? null
          : planMicro(plan.monthlyUsd),
  };
}

/** A plan name the runtime reported (L05, M6): the price is left as it is (null = unknown). */
export function runtimePlan(row: CredentialRow, name: string): PlanFields {
  return {
    plan_key: row.plan_key,
    plan_name: name,
    plan_name_source: 'runtime',
    plan_monthly_micro: row.plan_monthly_micro,
  };
}

export function closePlanPeriod(tx: WriteTx, credentialId: string, now: number): void {
  tx.conn
    .prepare('update plan_periods set valid_to = ? where credential_id = ? and valid_to is null')
    .run(now, credentialId);
}

/** Writes the plan columns; a changed name or price rolls the `plan_periods` row (§2.8). */
export function writePlan(tx: WriteTx, row: CredentialRow, next: PlanFields, now: number): void {
  tx.conn
    .prepare(
      `update provider_credentials set plan_key = ?, plan_name = ?, plan_name_source = ?,
         plan_monthly_micro = ?, updated_at = ? where id = ?`,
    )
    .run(
      next.plan_key,
      next.plan_name,
      next.plan_name_source,
      next.plan_monthly_micro,
      now,
      row.id,
    );
  const changed =
    next.plan_name !== row.plan_name || next.plan_monthly_micro !== row.plan_monthly_micro;
  if (!changed) return;
  closePlanPeriod(tx, row.id, now);
  if (next.plan_name === null && next.plan_monthly_micro === null) return;
  tx.conn
    .prepare(
      `insert into plan_periods (credential_id, connection_id, plan_name, monthly_micro, valid_from)
       values (?, ?, ?, ?, ?)`,
    )
    .run(row.id, row.connection_id, next.plan_name, next.plan_monthly_micro, now);
}
