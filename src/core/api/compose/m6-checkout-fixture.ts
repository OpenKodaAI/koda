import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { checkoutFixture } from '../../../../test/fixtures/git';
import type { Desktop } from './m4-fixture';

type LocalProject = Awaited<ReturnType<typeof checkoutFixture>>;
export async function localCheckout(
  t: Desktop,
  format: 'sha1' | 'sha256',
  prepare?: (project: LocalProject) => Promise<void>,
  folder?: string,
) {
  const dir = folder ? join(t.home, folder) : t.home;
  if (folder) await mkdir(dir);
  const project = await checkoutFixture(dir, format);
  await prepare?.(project);
  const { code } = t.client;
  const { value: repo } = await code.addProject({ path: await t.grant(project.root, 'directory') });
  const repoId = repo.id;
  const { preview } = await code.getRepo({ repoId, preview: true });
  const tree = repo.worktrees.find((w) => w.primary);
  if (!preview || !tree) throw new Error('Missing project review');
  await code.trustProject({ repoId, reviewHash: preview.reviewHash });
  return { root: project.root, git: project.git, repoId, worktreeId: tree.id };
}
