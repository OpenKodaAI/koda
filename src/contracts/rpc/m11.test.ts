import { describe, expect, expectTypeOf, it } from 'vitest';
import type * as z from 'zod';
import {
  type CrashUploadStatusSchema,
  type PerfSampleSchema,
  type SlowOperationSchema,
  UpdateStateSchema,
  type UpdateRecoverySchema,
} from '../entities/release';
import { resolveMeta, type ProcedureMeta } from '../procedure-meta';
import { releaseMeta } from '../release-meta';
import { RestoreRequestSchema } from '../restore-request';
import type * as views from '../views';
import { diagnosticsContract, releaseAppContract, updatesContract } from './release';

const all: Record<string, ProcedureMeta> = releaseMeta;
const accepts = (procedure: unknown, value: unknown) =>
  (procedure as { '~orpc': { inputSchema: { safeParse(v: unknown): { success: boolean } } } })[
    '~orpc'
  ].inputSchema.safeParse(value).success;
/** An optional field without its `undefined`, as `provider.test.ts` compares views. */
type Defined<T> = T extends object ? { [K in keyof T]: Defined<Exclude<T[K], undefined>> } : T;

describe('the M11 contract (contract 0.12)', () => {
  it('L29 §3: a phone sees the state of the updater and changes nothing', () => {
    const far = Object.keys(all).filter((path) => all[path]?.access !== 'local-only');
    expect(far).toEqual(['updates.status']);
  });

  it('L29 §3, L27 §3: declares fourteen procedures, all of 0.12', () => {
    const paths = [
      ...Object.keys(updatesContract).map((name) => 'updates.' + name),
      ...Object.keys(releaseAppContract).map((name) => 'app.' + name),
      ...Object.keys(diagnosticsContract).map((name) => 'diagnostics.' + name),
    ];
    expect(paths.sort()).toEqual(Object.keys(all).sort());
    expect(paths).toHaveLength(14);
    expect(new Set(Object.values(all).map((meta) => meta.since))).toEqual(new Set(['0.12']));
  });

  it('L29 §5.5, §5.9, §5.11: waits for the person where main asks', () => {
    const asks = Object.keys(all).filter((path) => all[path]?.nativeConfirm);
    expect(asks.sort()).toEqual(['app.exportDiagnostics', 'app.prepareRemoval', 'updates.goBack']);
    for (const path of asks) {
      const meta = all[path];
      expect(meta && resolveMeta(meta).timeoutMs).toBe(600_000);
    }
  });

  it('L27 §3: a mark is a name of the program and never what a person wrote', () => {
    const mark = (name: string) => accepts(diagnosticsContract.mark, { name, atMs: 1 });
    expect(mark('interactive')).toBe(true);
    expect(mark('route:/inbox')).toBe(true);
    expect(mark('My secret plan')).toBe(false);
    expect(mark('')).toBe(false);
  });

  it('L29 §4.1: an update has a page on the web and a version that is one', () => {
    const offer = {
      state: 'available',
      mode: 'notify',
      version: '1.5.0-beta.2',
      notesUrl: 'https://github.com/koda/koda/releases/tag/v1.5.0-beta.2',
      pageUrl: 'https://github.com/koda/koda/releases/tag/v1.5.0-beta.2',
    };
    const valid = (more: object) => UpdateStateSchema.safeParse({ ...offer, ...more }).success;
    expect(valid({})).toBe(true);
    expect(valid({ stale: true, rolledBack: '1.4.0' })).toBe(true);
    expect(valid({ pageUrl: 'http://github.com/x' })).toBe(false);
    expect(valid({ pageUrl: 'javascript:alert(1)' })).toBe(false);
    expect(valid({ version: 'latest' })).toBe(false);
  });

  it('L29 §5.5: a request to go back names one copy from before an update', () => {
    const valid = (backup: string) =>
      RestoreRequestSchema.safeParse({
        op: 'go-back',
        backup,
        leaving: '1.5.0',
        requestedAt: '2027-01-04T10:00:00.000Z',
      }).success;
    expect(valid('pre-update-1.4.0-20270104T090000000Z.db')).toBe(true);
    expect(valid('pre-update-1.5.0-beta.2-20270104T090000000Z.db')).toBe(true);
    expect(valid('manual/pre-restore-20270104T090000000Z.db')).toBe(false);
    expect(valid('pre-update-1.4.0/../x-20270104T090000000Z.db')).toBe(false);
  });

  it('has the same shapes as the interface', () => {
    expectTypeOf<Defined<z.infer<typeof UpdateStateSchema>>>().toEqualTypeOf<
      Defined<views.UpdateState>
    >();
    expectTypeOf<z.infer<typeof UpdateRecoverySchema>>().toEqualTypeOf<views.UpdateRecovery>();
    expectTypeOf<z.infer<typeof PerfSampleSchema>>().toEqualTypeOf<views.PerfSample>();
    expectTypeOf<z.infer<typeof SlowOperationSchema>>().toEqualTypeOf<views.SlowOperation>();
    expectTypeOf<Defined<z.infer<typeof CrashUploadStatusSchema>>>().toEqualTypeOf<
      Defined<views.CrashUploadStatus>
    >();
  });
});
