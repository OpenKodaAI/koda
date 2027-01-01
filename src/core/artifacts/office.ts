import { extname } from 'node:path';
import type { Stats } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { readValidatedZip } from '../storage';
import { VERSION_LIMIT, zipExtension } from './file-types';
import type { ArtifactDeps, ArtifactFile } from './ports';
import { forbidden, readBytes, sameFile } from './paths';

const zipLimits = { maxFiles: 2000, maxFileBytes: VERSION_LIMIT, maxTotalBytes: VERSION_LIMIT };
const extension = (title: string) => extname(title).slice(1).toLowerCase();

export async function readOffice(deps: ArtifactDeps, path: string, title: string, stat: Stats) {
  const mime = deps.media.officeType(extension(title));
  if (!mime || !sameFile(stat, await lstat(path))) return undefined;
  const files = await readValidatedZip(path, zipLimits).catch(() => undefined);
  if (!files || deps.media.officeMime(files) !== mime || !sameFile(stat, await lstat(path)))
    return undefined;
  return { mime, files };
}
export type OfficePackage = Awaited<ReturnType<typeof readOffice>>;

export async function inspectFile(deps: ArtifactDeps, file: ArtifactFile, title: string) {
  const header = await readBytes(file, 8193);
  const { mime, flags } = await deps.media.probe(header, title);
  if (!zipExtension(extension(title))) return { mime, flags, header, archive: undefined };
  const archive = await readOffice(deps, file.real, title, file.stat);
  return { mime: archive?.mime ?? 'application/octet-stream', flags, header, archive };
}

export async function checkStagedOffice(
  deps: ArtifactDeps,
  path: string,
  title: string,
  stat: Stats,
) {
  if (zipExtension(extension(title)) && !(await readOffice(deps, path, title, stat))) forbidden();
}
