import { expect, it } from 'vitest';
import { migratedTestDb, seedToolRun } from '../db/testing';
import { at, setup, sha } from './fixture';
import { agentFixture } from './agent-fixture';

const fixture = setup(migratedTestDb, seedToolRun);
it.each(['base', 'start', 'source', 'title'])(
  'R4024: pr_diff rechecks the GitLab %s',
  async (part) => {
    const mr = {
      iid: 3,
      sha,
      title: 'MR',
      state: 'opened',
      author: { username: 'alice' },
      source_branch: 'topic',
      target_branch: 'main',
      created_at: at,
      updated_at: at,
      diff_refs: { head_sha: sha, base_sha: '2'.repeat(40), start_sha: '3'.repeat(40) },
    };
    const f = agentFixture(
      fixture((_r, p) => {
        if (p.endsWith('/merge_requests/3/diffs')) {
          if (part === 'base') mr.diff_refs.base_sha = '4'.repeat(40);
          if (part === 'start') mr.diff_refs.start_sha = '4'.repeat(40);
          if (part === 'source') mr.source_branch = 'new';
          if (part === 'title') mr.title = 'New';
          return Response.json([]);
        }
        return Response.json(
          p.endsWith('/merge_requests/3') ? mr : { path_with_namespace: 'org/project' },
        );
      }, 'gitlab'),
    );
    const output = await f.run({ kind: 'pr_diff', number: 3 }).catch((e: unknown) => e);
    const title = f.db.conn
      .prepare("select json_extract(payload_json,'$.title') from forge_objects where kind='pull'")
      .pluck()
      .get();
    if (part === 'title') {
      expect(output).toMatchObject({ output: { headSha: sha, files: [] } });
      expect(title).toBe('New');
    } else {
      expect(output).toMatchObject({ code: 'forge.head_changed' });
      expect(title).toBeUndefined();
    }
  },
);
