import { defaultRoutes, startFakeProviderServer } from '../fake-provider-http';
import { desktopFixture } from '../../src/core/api/compose/m4-fixture';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { SourceControlView, WorktreeView } from '@koda/contracts/entities/code';
import type { PullRequestView } from '@koda/contracts/entities/forge';
import { branch, type Format } from '../../src/core/api/compose/m6-native-gitlab-fixture';
import { gitLabProject, mergeRequest } from '../../src/core/api/compose/m6-gitlab-project-fixture';
import { useWorktreeChanges } from '../../src/renderer/src/features/code/hooks/use-worktree-changes';
import { worktreePull } from '../../src/renderer/src/features/code/lib/worktree-pull';

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

async function project(format: Format) {
  let sha = '';
  const local = await gitLabProject(desktop, format, (request, path) => {
    if (request.method === 'GET' && path === '/merge_requests')
      return Response.json(sha ? [mergeRequest(sha)] : []);
    return new Response(null, { status: 404 });
  });
  return {
    ...local,
    async pulls(head: string) {
      sha = head;
      return (await local.code.listPulls({ repoId: local.repoId, state: 'open' })).items;
    },
  };
}

function action(
  state: SourceControlView,
  tree: WorktreeView,
  pulls: readonly Pick<PullRequestView, 'number' | 'sourceBranch'>[] = [],
) {
  const number = tree.pullRequestNumber ?? worktreePull(pulls, tree)?.number;
  function CommitAction() {
    const { stage } = useWorktreeChanges(state, !!number, tree.originPullHead === 'fork');
    return createElement('button', null, stage);
  }
  return renderToStaticMarkup(createElement(CommitAction));
}

it.each(['sha1', 'sha256'] as const)(
  'L20 AC 9: a %s project drives all six commit actions and ignores missing upstream refs',
  async (format) => {
    const { code, tree, root, git, pulls } = await project(format);
    const worktreeId = tree.id;
    const status = () => code.sourceControl({ worktreeId });
    const clean = await status();
    expect(clean).toMatchObject({ branch, baseBranch: 'main', ahead: 0, pushed: false });
    expect(action(clean, tree)).toBe('<button>clean</button>');
    await writeFile(join(root, 'a.md'), 'changes\n');
    expect(action(await status(), tree)).toBe('<button>stage</button>');
    const { value: staged } = await code.stage({ worktreeId, paths: ['a.md'] });
    expect(action(staged, tree)).toBe('<button>commit</button>');
    const { value: commit } = await code.commit({
      worktreeId,
      message: 'Test change',
      idempotencyKey: '01JF0000000000000000000001',
    });
    expect(commit.sha).toBe(await git('rev-parse', 'HEAD'));
    expect(commit.state).toMatchObject({ ahead: 1, pushed: false });
    expect(action(commit.state, tree)).toBe('<button>push</button>');
    const ref = 'refs/remotes/origin/' + branch;
    await git('update-ref', ref, commit.sha);
    const pushed = await status();
    expect(pushed).toMatchObject({ ahead: 0, pushed: true });
    expect(action(pushed, tree)).toBe('<button>create-pr</button>');
    const active = await pulls(commit.sha);
    expect(active).toMatchObject([{ sourceBranch: branch, number: 3 }]);
    expect(action(pushed, tree, active)).toBe('<button>view-pr</button>');
    await git('update-ref', '-d', ref, commit.sha);
    const gone = await status();
    expect(gone).toMatchObject({ ahead: 1, pushed: false });
    expect(action(gone, tree, active)).toBe('<button>push</button>');
  },
);
