import { chmod, open, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { KodaError } from '@koda/contracts/errors';
import { SIGNATURE_MAX_BYTES } from './feed';
import { fetchSmall, limited, openSecurely, HttpStatus, TooLarge, type Open } from './fetch';
import { hashesOf } from './hashes';
import type { Offer } from './machine';
import { verifyMinisign } from './minisign';
import { fileUrl, type Arch } from './names';
import type { Installer } from './ports';

interface AppImageDeps {
  open: Open;
  page: string;
  publicKey: string;
  arch: Arch;
  /** The file that is this app. */
  file: string;
  relaunch(file: string): void;
  quit(): void;
  log(message: string): void;
}

/**
 * Koda replaces an AppImage itself (R5457): `electron-updater` deletes the running file before it
 * moves the new one, so a full disk or a cut leaves no Koda at all. Here the new file lies beside the
 * old one, is checked and written through, and takes its name in one step. The running app keeps the
 * old file until it ends.
 */
export function appImageInstaller(deps: AppImageDeps): Installer {
  const { file, log } = deps;
  // The same folder: a rename across two disks is a copy.
  const part = join(dirname(file), `.${basename(file)}.koda-update`);
  let verified: { offer: Offer; signature: string } | undefined;
  const discard = () => {
    verified = undefined;
    return rm(part, { force: true });
  };

  return {
    onQuit: false,
    discard,
    async download(offer, progress, signal) {
      const { url: name, size } = offer.file;
      const url = fileUrl(deps.page, offer.version, name);
      await discard();
      try {
        const signature = await signatureOf(deps.open, url, signal);
        const answer = await openSecurely(deps.open, url, signal);
        if (answer.status !== 200) throw new HttpStatus(answer.status);
        const handle = await open(part, 'wx', 0o600);
        try {
          let bytes = 0;
          for await (const piece of limited(answer.body, size)) {
            signal.throwIfAborted();
            await handle.writeFile(piece);
            bytes += piece.byteLength;
            progress(bytes);
          }
          await handle.sync();
        } finally {
          await handle.close();
        }
        // What is on the disk, not what came: a full disk can end a file early.
        if (!(await isGenuine(part, offer, signature, deps)))
          throw new KodaError('update.verify_failed');
        // Kept for `prepare`, which asks the same again.
        verified = { offer, signature };
      } catch (error) {
        await discard().catch(() => undefined);
        if (error instanceof TooLarge) throw new KodaError('update.verify_failed');
        throw error;
      }
    },
    async prepare(offer) {
      // Hours can lie between the download and this. The folder is open to other programs.
      if (
        verified?.offer !== offer ||
        !(await isGenuine(part, offer, verified.signature, deps).catch(() => false))
      ) {
        await discard();
        throw new KodaError('update.verify_failed');
      }
      const { mode } = await stat(file);
      await chmod(part, (mode & 0o777) | 0o100);
      await rename(part, file);
      const folder = await open(dirname(file), 'r');
      await folder.sync().catch(() => undefined);
      await folder.close();
      log(`installed ${offer.version}`);
    },
    launch(restart) {
      if (restart) deps.relaunch(file);
      deps.quit();
    },
  };
}

async function signatureOf(open: Open, url: string, signal: AbortSignal): Promise<string> {
  try {
    return (await fetchSmall(open, `${url}.minisig`, SIGNATURE_MAX_BYTES, signal)).toString('utf8');
  } catch (error) {
    // Every AppImage of a release has one.
    if (error instanceof HttpStatus && error.status === 404)
      throw new KodaError('update.verify_failed');
    throw error;
  }
}

/** L29 §5.5: the hash of the feed, a signature of the project, and a comment that names both. */
async function isGenuine(
  part: string,
  offer: Offer,
  signature: string,
  deps: Pick<AppImageDeps, 'publicKey' | 'arch' | 'log'>,
): Promise<boolean> {
  const { bytes, sha512, blake2b } = await hashesOf(part);
  const { size, sha512: expected, url: name } = offer.file;
  const refuse = (reason: string) => (deps.log(`AppImage refused: ${reason}`), false);
  if (bytes !== size) return refuse('size');
  if (sha512 !== expected) return refuse('hash');
  const comment = verifyMinisign(blake2b, signature, deps.publicKey);
  if (comment === undefined) return refuse('signature');
  const names = [deps.arch, 'all'].map((arch) => `koda ${offer.version} ${arch} ${name}`);
  return names.includes(comment) || refuse('comment');
}
