import { UsageReportSchema } from '@koda/contracts/entities/reports';
import { createReaderPool } from '../../db';
import type {
  CredentialWindow,
  PlanPeriod,
  ReportsDeps,
  SessionFact,
  StepFact,
} from '../report-ports';
import type { UsageHarness } from '../testing';
import { createReports } from '.';

/** Test-only: the reports over the ledger of a `usageHarness`, read through a real reader thread. */

export function reportsHarness(h: UsageHarness, zone: string) {
  const readers = createReaderPool({
    file: h.file,
    entry: new URL('../../api/compose/reader-entry.ts', import.meta.url),
    clock: h.clock,
    logger: h.logger,
    size: 1,
  });
  const facts = {
    now: h.clock.now(),
    zone,
    frozenBefore: null as string | null,
    budget: { limitMicro: null, basis: 'billable' } as ReturnType<ReportsDeps['budget']>,
    periods: [] as PlanPeriod[],
    windows: [] as CredentialWindow[],
    connections: new Map<string, { brand: 'openai'; name: string; local: boolean }>(),
    agents: new Map<string, { name: string; role?: string }>(),
    projects: new Map<string, { name: string; slug?: string }>(),
    models: new Set<string>(),
    sessions: new Map<string, SessionFact>(),
    steps: new Map<string, StepFact[]>(),
    files: [] as string[],
    /** How many sessions each question to the engine named. */
    asked: [] as number[],
  };
  const pickFrom = <T>(map: ReadonlyMap<string, T>, ids: readonly string[]) =>
    new Map(ids.flatMap((id) => (map.has(id) ? [[id, map.get(id) as T] as const] : [])));
  const reports = createReports({
    readers,
    clock: {
      now: () => facts.now,
      monotonic: () => facts.now,
      zone: () => facts.zone,
      setTimer: () => () => undefined,
    },
    plans: {
      periods: (from, to) =>
        facts.periods.filter((p) => p.from < to && (p.to === null || p.to > from)),
      windows: () => facts.windows,
    },
    names: {
      connections: (ids) => pickFrom(facts.connections, ids),
      agents: (ids) => pickFrom(facts.agents, ids),
      projects: (ids) => pickFrom(facts.projects, ids),
      knownModel: (id) => facts.models.has(id),
    },
    sessions: {
      sessions(ids) {
        facts.asked.push(ids.length);
        return pickFrom(facts.sessions, ids);
      },
    },
    steps: { steps: (id) => facts.steps.get(id) ?? null },
    budget: () => facts.budget,
    bounds: () => ({ zone: facts.zone, frozenBefore: facts.frozenBefore }),
    async saveExport(text) {
      let file = '';
      for await (const part of text) file += part;
      facts.files.push(file);
      return { blobId: `blob${facts.files.length}`, changeSeq: 1 };
    },
  });
  return {
    facts,
    reports,
    readers,
    /** The report as it crosses the contract. */
    usage: async (...args: Parameters<typeof reports.usage>) =>
      UsageReportSchema.parse(await reports.usage(...args)),
  };
}
