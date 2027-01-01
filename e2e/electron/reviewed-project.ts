import type { BaseWindow, OpenDialogOptions } from 'electron';
import { expect, type ElectronApplication } from '@playwright/test';
import type { KodaOutputs } from '@koda/contracts/rpc';
import { rpc } from './launch';

export async function reviewedProject(app: ElectronApplication, root: string) {
  await app.evaluate(({ dialog }, folder) => {
    const open = dialog.showOpenDialog;
    dialog.showOpenDialog = (...args: [OpenDialogOptions] | [BaseWindow, OpenDialogOptions]) => {
      dialog.showOpenDialog = open;
      const options = args.length === 2 ? args[1] : args[0];
      if (!options.properties?.includes('openDirectory')) throw new Error('Expected folder picker');
      return Promise.resolve({ canceled: false, filePaths: [folder] });
    };
  }, root);
  const { value } = await rpc<KodaOutputs['app']['pickGrants']>(app, 'app.pickGrants', {
    kind: 'directory',
  });
  const [path] = value.grants;
  if (!path || path === root || value.grants.length !== 1)
    throw new Error('Expected a folder grant');
  const { value: repo } = await rpc<KodaOutputs['code']['addProject']>(app, 'code.addProject', {
    path,
  });
  expect(repo).toMatchObject({ objectFormat: 'sha256', trust: 'untrusted' });
  const tree = repo.worktrees.find((w) => w.primary);
  const { preview } = await rpc<KodaOutputs['code']['getRepo']>(app, 'code.getRepo', {
    repoId: repo.id,
    preview: true,
  });
  if (!tree || !preview || preview.realpath !== root || preview.setup || preview.archive)
    throw new Error('Unexpected project review');
  await rpc(app, 'code.trustProject', { repoId: repo.id, reviewHash: preview.reviewHash });
  return { repoId: repo.id, worktreeId: tree.id };
}
