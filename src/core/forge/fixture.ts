import { afterEach, vi } from 'vitest';
import { createEventStore } from '../db';
import type { Db, ChangeFeed } from '../db';
import type { FakeClock, IdGenerator } from '../kernel';
import { createDomainBus } from '../kernel';
import { createForge, type ForgeDeps, type ForgeTarget, type ForgeRun, type IssueImport } from '.';

export const caller = { principal: 'local-desktop', clientId: 'fixture' } as const;
export const sha = '1'.repeat(40);
export const at = '2026-01-01T00:00:00Z';
export const noThreads = { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } };
export const pull = {
  number: 3,
  title: 'topic',
  state: 'open',
  user: { login: 'alice' },
  head: { sha, ref: 'topic', repo: { full_name: 'org/project' } },
  base: { ref: 'main', repo: { full_name: 'org/project' } },
  created_at: at,
  updated_at: at,
  additions: 4,
  deletions: 1,
  commits: 1,
  changed_files: 1,
};
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn();
});
export function setup<
  T extends { db: Db; clock: FakeClock; ids: IdGenerator; feed: ChangeFeed; close(): void },
>(
  migratedTestDb: () => T,
  seedToolRun: (t: T) => { runId: string; sessionId: string; agentId: string },
  activeSession?: (db: Db, id: string) => { agentId: string } | undefined,
) {
  return function fixture(
    peer: (req: Request, path: string) => Response | Promise<Response>,
    provider: ForgeTarget['provider'] = 'github',
    issues?: IssueImport,
  ) {
    const t = migratedTestDb();
    const { agentId, runId, sessionId } = seedToolRun(t);
    const repoId = t.ids.next('rep');
    const target: ForgeTarget = {
      repoId,
      accountId: t.ids.next('acc'),
      provider,
      host: provider === 'bitbucket' ? 'bitbucket.org' : provider + '.com',
      path: 'org/project',
      handle: 'bob',
      format: 'sha1',
    };
    t.db.conn
      .prepare(
        "insert into repos(id,path,name,owner,object_format,default_branch,created_at,updated_at,ci_agent_id,reviewer_agent_id) values(?,'/project','project','org','sha1','main',0,0,?,?)",
      )
      .run(repoId, agentId, agentId);
    const send = vi.fn(async (r: Request) => peer(r, new URL(r.url).pathname));
    const run = vi.fn(async (input: ForgeRun) => ({
      runId,
      sessionId,
      answer: input.purpose + ' complete',
    }));
    const domainBus = createDomainBus();
    const resolve = vi.fn((_repo: string, _tree?: string): ForgeTarget | null => ({ ...target }));
    const deps = {
      ...t,
      events: createEventStore(t),
      ...(issues ? { issues } : {}),
      domainBus,
      resolve,
      activeAgent: (tree) => activeSession?.(t.db, tree)?.agentId,
      authorize: async (t, signal) => ({
        origin:
          'https://' +
          (t.provider === 'gitlab' || (t.provider === 'github' && t.host !== 'github.com')
            ? t.host
            : 'api.' + t.host),
        headers: { Authorization: 'fixture' },
        signal,
        clean: (v) => v,
      }),
      transport: { send, checkOAuth: async () => {} },
      pushed: async () => ({ branch: 'topic', headSha: sha }),
      draftPrs: () => false,
      hookSecret: () => 'fixture',
      run,
    } satisfies ForgeDeps;
    let forge = createForge(deps);
    const first = forge;
    cleanups.push(async () => {
      await first.close();
      if (forge !== first) await forge.close();
      t.close();
    });
    return {
      ...t,
      ...first,
      /** What the next start of the Core builds over the same database. */
      restart() {
        forge = createForge(deps);
      },
      resolve,
      domainBus,
      agentId,
      target,
      send,
      run,
      repoId,
      subject: { repoId, number: 3 },
      list: { repoId, state: 'open' as const },
    };
  };
}
