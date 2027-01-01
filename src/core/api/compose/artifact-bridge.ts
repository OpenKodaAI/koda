import { createHash } from 'node:crypto';
import type { ArtifactBridge } from '../../artifacts';
import { KodaError } from '../../kernel';
import { checkedFile, sourceChunks } from '../../uploads';
import type { HostBridge } from '../ports';
import type { contentFiles } from './content-files';

type Copy = Parameters<ArtifactBridge['save']>[1];
interface DesktopFiles {
  host?: HostBridge | undefined;
  files: ReturnType<typeof contentFiles>;
  token(): string;
  pathOf(id: string): string;
  openUrl(url: string): Promise<void>;
}

function forbidden(): never {
  throw new KodaError('artifact.path_forbidden');
}

async function* copyBytes({ files, pathOf }: DesktopFiles, source: Copy) {
  const path = source.blobId ? pathOf(source.blobId) : source.path;
  if (!path) forbidden();
  const file = await checkedFile(files.upload, path).catch(forbidden);
  try {
    if (file.stat.size !== source.size) forbidden();
    const hash = createHash('sha256');
    for await (const chunk of sourceChunks(file)) {
      hash.update(chunk);
      yield chunk;
    }
    if (hash.digest('hex') !== source.hash) forbidden();
  } catch {
    forbidden();
  } finally {
    await file.fh.close();
  }
}

export function artifactBridge(deps: DesktopFiles): ArtifactBridge | null {
  const { host, files, token, openUrl } = deps;
  if (!host) return null;
  const dialogs = {
    page: { titleKey: 'artifact.confirm.page.title', detailKey: 'artifact.confirm.page.detail' },
    workbook: {
      titleKey: 'artifact.confirm.workbook.title',
      detailKey: 'artifact.confirm.workbook.detail',
    },
  };
  const confirm = async (kind: keyof typeof dialogs, path: string) => {
    const { confirmed } = await host.call('os.confirm', {
      ...dialogs[kind],
      params: { path },
    });
    return confirmed;
  };
  return {
    reveal: async (path) => {
      await host.call('os.showItemInFolder', { path });
    },
    open: async (path) => {
      await host.call('os.openPath', { path });
    },
    confirmPage: (path) => confirm('page', path),
    confirmWorkbook: async (path) => ((await confirm('workbook', path)) ? 'open' : 'cancel'),
    trash: async (path) => {
      await host.call('os.trashItem', { path });
    },
    openUrl,
    async save(title, source) {
      const { path } = await host.call('os.pickSave', {
        titleKey: 'artifact.save.title',
        defaultName: title,
      });
      if (!path) throw new KodaError('export.cancelled');
      source.check();
      await files.save(path, copyBytes(deps, source), token, source.check);
      return path;
    },
  };
}
