import { onTestFinished, vi } from 'vitest';
import type { SourceDefinition } from '../../work/intake';
import { hostDesktop } from './m7-host-fixture';
import * as events from './m7-events';
import { trigger } from './m7-linear-fixture';
import { sourcesDesktop } from './m7-task-sources-fixture';

/**
 * An app that both sides watch. The host has an intake, a cursor and keys of its own, over the same
 * adapters: only the vault that gives them their credential is the one of this computer.
 */

type Start = Parameters<typeof sourcesDesktop>[0];
export const TEAM = 'linear-team:T1';

export async function watchedDesktop(
  start: Start,
  {
    skew = 0,
    replace = (sources) => sources,
  }: { skew?: number; replace?: (sources: SourceDefinition[]) => SourceDefinition[] } = {},
) {
  let sources: SourceDefinition[] = [];
  const real = events.buildEventSources;
  const spy = vi.spyOn(events, 'buildEventSources').mockImplementation((k, parts) => {
    const made = real(k, parts);
    sources = replace(made.sources);
    return { ...made, sources };
  });
  onTestFinished(() => void spy.mockRestore());
  let app: Awaited<ReturnType<ReturnType<typeof sourcesDesktop>>> | undefined;
  /** This computer can start again, and the host asks the adapters that live then. */
  const live = () =>
    sources.flatMap((source, i) =>
      source.adapter
        ? {
            ...source,
            needs: (id: string) => sources[i]?.needs?.(id),
            adapter: new Proxy(source.adapter, {
              get: (_target, name) => Reflect.get(sources[i]?.adapter ?? {}, name) as unknown,
            }),
          }
        : [],
    );
  const x = await hostDesktop(
    async () => {
      app = await sourcesDesktop(start)();
      return app.d;
    },
    { skew, sources: live },
  );
  if (!app) throw new Error('no app');
  const { accountId } = app;
  const allow = (on: boolean) =>
    x.t.db
      .prepare('update integration_accounts set allow_on_hosts = ? where id = ?')
      .run(on ? 1 : 0, accountId);
  allow(true);
  return {
    ...x,
    app,
    api: app.api,
    accountId,
    allow,
    on: (event: string, agentId: string, patch: object = {}) =>
      x.watch(agentId, { ...trigger(accountId, event), maxRunsPerHour: 200, ...patch } as never),
    /** The keys that the intake of this computer wrote. */
    keys: () =>
      x.t.db.prepare('select dedup_key, via from event_keys order by dedup_key').all() as {
        dedup_key: string;
        via: string;
      }[],
    handled: (id: string) =>
      x.t.db
        .prepare('select form, dedup_key from automation_handled_keys where automation_id = ?')
        .all(id) as { form: string; dedup_key: string }[],
    subs: () =>
      x.t.db
        .prepare(
          `select receiver, resource, state, registration, vendor_hook_id, last_error
             from event_subscriptions order by created_at, id`,
        )
        .all() as Record<string, unknown>[],
    cursor: () =>
      x.t.db.prepare("select cursor from event_polls where source = 'linear'").pluck().get() as
        string | undefined,
  };
}
