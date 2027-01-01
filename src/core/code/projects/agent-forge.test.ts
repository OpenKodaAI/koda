import { describe, expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../../db/testing';
import { createForge } from '../../forge';
import { idSchema } from '@koda/contracts/schemas/ids';
import { agentProjects } from './agent-tools-fixture';

const project = agentProjects(migratedTestDb, seedToolRun);

describe.each(['sha1', 'sha256'] as const)('%s agent tools', (format) => {
  it('L08 §5.12 / L20 AC 1: a forge plan pins a physical branch and head without transfer', async ({
    onTestFinished,
  }) => {
    const { p, ids, ctx, signal, transfers, calls, git, repoId, worktreeId, t } = await project(
      format,
      onTestFinished,
    );
    const owner = p.gitTools;
    expect(owner.forge?.(ids)).toEqual({ repoId, worktreeId });
    const prepare = (input = {}) => owner.prepareForge!(ctx, signal, input);
    await expect(prepare({ ref: '--help' })).rejects.toMatchObject({ code: 'git.invalid_ref' });
    await expect(prepare({ path: '../outside' })).rejects.toThrow();
    expect(calls).toEqual([]);
    const first = await prepare({ head: 'topic', base: 'main' });
    expect(first.headSha).toBe(await git('rev-parse', 'HEAD'));
    expect(first.branch).toBe(await git('branch', '--show-current'));
    expect(first.binding).toMatch(/^[0-9a-f]{64}$/);
    await git('switch', '-c', 'another-branch');
    const next = await prepare();
    expect(next.headSha).toBe(first.headSha);
    expect(next.binding).not.toBe(first.binding);
    expect(next.branch).toBe('another-branch');
    expect(transfers).toEqual([]);
    t.db.write(({ conn }) => conn.prepare("update runs set instruction_source='external'").run());
    expect(() => next.check()).toThrow();
    expect(() => owner.forge?.(ids)).toThrow();
  });
  it('L20 AC 1 / R3030: the native forge owner and real signed checkout reject a branch switch at an unchanged commit', async ({
    onTestFinished,
  }) => {
    const f = await project(format, onTestFinished);
    const { t, ctx, repoId, signal } = f;
    const accountId = t.ids.next('acc');
    t.db.conn
      .prepare(
        "insert into integration_accounts(id,integration_id,external_id,name,handle,auth_method,base_url,connected_at) values(?,'github','1','test','bob','token','https://forge.invalid',0)",
      )
      .run(accountId);
    const sent: string[] = [];
    const forge = createForge({
      ...t,
      events: f.deps.events,
      domainBus: f.deps.domainBus,
      activeAgent: () => undefined,
      resolve: () => ({
        repoId,
        accountId,
        provider: 'github',
        host: 'forge.invalid',
        path: 'org/repo',
        format,
        handle: 'bob',
      }),
      authorize: async (_target, signal) => ({
        origin: 'https://forge.invalid',
        signal,
        headers: {},
        clean: (v) => v,
      }),
      transport: {
        send: async (request) => {
          sent.push(request.url);
          return Response.json([]);
        },
        checkOAuth: async () => {},
      },
      draftPrs: () => false,
      pushed: async () => {
        throw new Error('unexpected transfer');
      },
      run: async () => {
        throw new Error('unexpected run');
      },
    });
    try {
      const owner = forge.agentTools(f.p.gitTools, {
        grant: () => ({
          agentId: idSchema('agt').parse(ctx.agentId),
          access: 'read',
          askFirst: false,
          replyInPlace: false,
        }),
        membership: () => ({ agentIds: [ctx.agentId] }),
        scopeEnabled: (_integration, scope) => scope === 'repo:read',
      });
      const plan = () => owner.prepare({ kind: 'pr_list', state: 'open' }, ctx, signal);
      const first = await plan();
      expect(sent).toHaveLength(0);
      await f.git('switch', '-c', 'changed');
      await expect(first.perform(signal, () => {}, false)).rejects.toMatchObject({
        code: 'code.hash_stale',
      });
      expect(sent).toHaveLength(0);
      const current = await plan();
      expect(current.binding).not.toBe(first.binding);
      expect((await current.perform(signal, () => {}, false)).output).toEqual({
        items: [],
        more: false,
      });
      expect(sent).toEqual([
        'https://forge.invalid/api/v3/repos/org/repo/pulls?state=open&sort=updated&direction=desc&per_page=100',
      ]);
      expect(f.transfers).toEqual([]);
    } finally {
      await forge.close();
    }
  });
});
