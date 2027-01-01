import { constants, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isId } from '@koda/contracts/ids';
import type { ArtifactFiles } from '../../artifacts';
import { KodaError } from '../../kernel';
import { blobPath, storageLayout } from '../../storage';
import type { UploadFiles } from '../../uploads';
import {
  checkVersion,
  isWithin,
  openVerified,
  recheckDir,
  rootsGuard,
  scopeRace,
  withDir,
  writeAtomic,
  type FsEnv,
} from '../../workspace';

interface FileOptions {
  dataDir: string;
  platform: NodeJS.Platform;
  denylist(): string[];
  review: ArtifactFiles['review'];
}
type Access = 'read' | 'write';
const NONBLOCK = constants.O_NONBLOCK ?? 0;

function preview(parts: string[], directory: boolean) {
  const [id, subdir] = parts;
  if (!id) return directory;
  if (!isId('agt', id)) return false;
  if (!subdir) return directory;
  return subdir === 'previews' && parts.length === (directory ? 2 : 3);
}
function trash(parts: string[], directory: boolean) {
  const [id, name] = parts;
  if (!id) return directory;
  if (!isId('art', id)) return false;
  if (directory) return parts.length === 1;
  return parts.length === 2 && (name === 'content' || name === 'receipt.json');
}

function internalArtifact(root: string, path: string, directory: boolean) {
  if (path === root) return directory;
  const [area, group, ...parts] = relative(root, path).split(sep);
  if (area !== 'cache' && area !== 'trash') return false;
  if (!group) return directory;
  if (area === 'trash') return group === 'artifacts' && trash(parts, directory);
  if (group === 'artifact-frames') return parts.length === (directory ? 0 : 1);
  return group === 'agents' && preview(parts, directory);
}

export function contentFiles({ dataDir, platform, denylist, review }: FileOptions) {
  const layout = storageLayout(dataDir);
  const uploads = join(layout.blobs, 'uploads');
  const fold = platform !== 'linux';
  function allowed(path: string) {
    return (
      isAbsolute(path) &&
      resolve(path) === path &&
      rootsGuard({
        readRoots: [path],
        writeRoots: [],
        denylist: denylist(),
        caseInsensitive: fold,
      })(path, 'read') === 'ok'
    );
  }
  function verifySource(path: string) {
    if (!allowed(path) || realpathSync.native(path) !== path)
      throw new KodaError('path.grant_invalid');
    const stat = lstatSync(path);
    if (
      !stat.isDirectory() &&
      (!stat.isFile() || stat.nlink !== 1 || review(path, stat) === 'deny')
    )
      throw new KodaError('path.grant_invalid');
  }
  function environment(root: string, path: string, internal: boolean): FsEnv {
    if (!isAbsolute(path) || resolve(path) !== path || !isWithin(path, root, fold))
      throw scopeRace(path);
    if (!internal && !allowed(path)) throw new KodaError('guardrail.denylisted_path');
    return {
      platform,
      procRoot: '/proc',
      review,
      guard(real, access) {
        if (real !== path) return 'outside_scope';
        const denied = internal ? [] : denylist();
        return rootsGuard({
          readRoots: [],
          writeRoots: [root],
          denylist: denied,
          caseInsensitive: fold,
        })(real, access);
      },
    };
  }
  function artifactEnv(root: string, path: string, dir: boolean) {
    const internal = root === dataDir;
    if (internal && !internalArtifact(root, path, dir)) throw scopeRace(path);
    return environment(root, path, internal);
  }
  async function regular(env: FsEnv, path: string, access: Access, writable = false) {
    const flags = (writable ? constants.O_RDWR : constants.O_RDONLY) | NONBLOCK;
    const file = await openVerified(env, path, access, flags);
    try {
      if (!file.stat.isFile() || file.stat.nlink !== 1) throw scopeRace(path);
      await checkVersion(review, file);
      return file;
    } catch (error) {
      await file.fh.close();
      throw error;
    }
  }
  const artifacts: ArtifactFiles = {
    review,
    openFile: async (root, path, access) => regular(artifactEnv(root, path, false), path, access),
    async withDirectory(root, path, access, fn) {
      const env = artifactEnv(root, path, true);
      return withDir(env, path, access, async (v) => {
        if (!v.stat.isDirectory()) throw scopeRace(path);
        return fn({ stat: v.stat, real: v.real, ref: v.ref }, () => recheckDir(env, v, access));
      });
    },
  };
  function blob(path: string) {
    const hex = basename(path);
    return /^[a-f0-9]{64}$/.test(hex) && path === blobPath(layout, hex);
  }
  const upload: Pick<UploadFiles, 'openFile' | 'withUploadDir'> = {
    async openFile(path, write) {
      const staging = dirname(path) === uploads && isId('upl', basename(path));
      if (write && !staging) throw scopeRace(path);
      const internal = staging || blob(path);
      return regular(environment(path, path, internal), path, write ? 'write' : 'read', write);
    },
    async withUploadDir(path, fn) {
      if (path !== layout.blobs && path !== uploads) throw scopeRace(path);
      const env = environment(layout.blobs, path, true);
      return withDir(env, path, 'write', async (dir) => {
        if (!dir.stat.isDirectory()) throw scopeRace(path);
        const result = await fn(dir.ref);
        await recheckDir(env, dir, 'write');
        return result;
      });
    },
  };
  function save(
    path: string,
    data: AsyncIterable<Uint8Array>,
    token: () => string,
    beforeCommit: () => void,
  ) {
    const directory = dirname(path);
    const parent = environment(directory, directory, false);
    const leaf = environment(directory, path, false);
    return writeAtomic(
      {
        ...leaf,
        token,
        guard(real, access) {
          return (real === directory ? parent : leaf).guard(real, access);
        },
      },
      path,
      data,
      { mode: 0o600, beforeCommit },
    );
  }
  return { upload, artifacts, allowed, verifySource, save };
}
