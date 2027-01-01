import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn, POLL } from './m4-fixture';
import { expect, it } from 'vitest';
import { gitLabProject, mergeRequest, deliveryPeer } from './m6-gitlab-project-fixture';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));
it.each(['pipeline', 'sha', 'missing'])(
  'R4023: block GitLab traces for a mismatched %s before Fix and Explain',
  async (fault) => {
    const peer = deliveryPeer();
    let hash = '';
    const traces: string[] = [];
    const { app, code, repoId, git } = await gitLabProject(desktop, 'sha1', (req, path) => {
      if (path === '/jobs/41/trace') traces.push(path);
      if (path === '/jobs/41')
        return Response.json({
          id: 41,
          name: 'verify',
          status: 'failed',
          pipeline:
            fault === 'missing'
              ? undefined
              : {
                  id: fault === 'pipeline' ? 26 : 25,
                  sha: fault === 'sha' ? '3'.repeat(40) : hash,
                },
        });
      if (path === '/merge_requests/3')
        return Response.json({ ...mergeRequest(hash), head_pipeline: { id: 25, sha: hash } });
      if (path === '/merge_requests/3/approvals') return Response.json({ approved: false });
      if (path === '/merge_requests/3/discussions') return Response.json([]);
      return peer.reply(req, path);
    });
    hash = await git('rev-parse', 'HEAD');
    peer.head(hash);
    const { agent } = await app.chat();
    await code.updateProject({ repoId, ciAgentId: agent.id });
    await app.load([turn([{ text: 'Fixture diagnosis' }])]);
    const pipeline = { repoId, pipelineId: '25' };
    const { value } = await code.explainFailure({ ...pipeline, jobId: '41' });
    const state = () =>
      app.db
        .prepare('select state from pipeline_explanations where id=?')
        .pluck()
        .get(value.explanationId);
    await expect
      .poll(() => {
        app.clock.advance(0);
        return state();
      }, POLL)
      .not.toBe('running');
    expect(state()).toBe('failed');
    for (const subject of [pipeline, { repoId, number: 3 }, { ...pipeline, number: 3 }]) {
      await expect(code.fixChecks({ ...subject, checkIds: ['41'] })).rejects.toMatchObject({
        code: 'forge.log_unavailable',
      });
    }
    expect(traces).toEqual([]);
    expect(app.db.prepare('select id from runs').all()).toEqual([]);
  },
);
