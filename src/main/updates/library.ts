import { readFile } from 'node:fs/promises';
import type { AppUpdater, UpdateInfo } from 'electron-updater';
import { parse } from 'yaml';
import * as z from 'zod';
import { KodaError } from '@koda/contracts/errors';
import { hashesOf } from './hashes';
import type { Offer } from './machine';
import { fileUrl } from './names';
import type { Installer } from './ports';

/** `app-update.yml`, which the package has from electron-builder. */
const ConfigSchema = z.object({
  updaterCacheDirName: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  publisherName: z.array(z.string().trim().min(1)).min(1).optional(),
});

interface LibraryDeps {
  updater: AppUpdater;
  platform: 'darwin' | 'win32';
  /** `app-update.yml`. */
  configFile: string;
  page: string;
  /** macOS: has Squirrel take the file and check its signature. */
  handToSystem?(): Promise<void>;
  discard(): Promise<void>;
  log(message: string): void;
}

/** What the library would ask a server for. It gets the version and one file that Koda has checked. */
const providerOf = (offer: Offer, page: string) => {
  const url = fileUrl(page, offer.version, offer.file.url);
  const info: UpdateInfo = {
    version: offer.version,
    // The three fields and no other one of the feed: a feed could ask for rights or a web installer.
    files: [{ url: offer.file.url, sha512: offer.file.sha512, size: offer.file.size }],
    path: offer.file.url,
    sha512: offer.file.sha512,
    releaseDate: '',
  };
  return { info, files: [{ url: new URL(url), info: info.files[0] }] };
};

/**
 * `electron-updater` on macOS and Windows (L29 §5.5). It fetches the file, in parts where a part is
 * enough, checks its SHA-512 and who signed it, and starts the installer.
 *
 * Three guards against what it does by itself (R5457):
 * - Windows: without `publisherName` it takes an installer that anybody signed, or nobody. Here such a
 *   package installs nothing.
 * - Setting `channel` allows an older version. Koda never sets it: the feed is of one channel.
 * - An AppImage does not come here (`appimage.ts`).
 */
export function libraryInstaller(deps: LibraryDeps): Installer {
  const { updater, page, log } = deps;
  updater.autoDownload = false;
  // Main decides at the end of the app, when it knows whether agents worked (L01 §5.5).
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.disableWebInstaller = true;
  // The groups of a rollout are main's (`bucket.ts`), and the library would write an id for its own.
  updater.isUserWithinRollout = () => true;
  // It writes whole addresses and stacks.
  updater.logger = null;
  let fetched: { offer: Offer; file: string } | undefined;

  const usable = async () => {
    const config = ConfigSchema.safeParse(parse(await readFile(deps.configFile, 'utf8')));
    if (!config.success) return false;
    return deps.platform !== 'win32' || config.data.publisherName !== undefined;
  };

  return {
    onQuit: true,
    async discard() {
      fetched = undefined;
      await deps.discard();
    },
    async download(offer, progress, signal) {
      fetched = undefined;
      if (!(await usable().catch(() => false))) {
        log('app-update.yml does not say who signs Koda');
        throw new KodaError('update.verify_failed');
      }
      const { info, files } = providerOf(offer, page);
      class Checked {
        readonly isUseMultipleRangeRequest = false;
        readonly fileExtraDownloadHeaders = null;
        getLatestVersion = () => Promise.resolve(info);
        resolveFiles = () => files;
        setRequestHeaders = () => undefined;
        getBlockMapFiles = () => [
          // The one of this version lies in its own release.
          new URL(
            `${fileUrl(page, current, offer.file.url.replaceAll(offer.version, current))}.blockmap`,
          ),
          new URL(`${fileUrl(page, offer.version, offer.file.url)}.blockmap`),
        ];
      }
      const current = updater.currentVersion.version;
      updater.setFeedURL({
        provider: 'custom',
        // The library calls what is above and nothing else of its own class.
        updateProvider: Checked as never,
      });
      const found = await updater.checkForUpdates();
      const token = found?.cancellationToken;
      if (!found?.isUpdateAvailable || !token) throw new KodaError('update.not_available');
      let tooLarge = false;
      const onProgress = ({ transferred }: { transferred: number }) => {
        if (transferred > offer.file.size) {
          tooLarge = true;
          token.cancel();
        } else progress(transferred);
      };
      const cancel = () => token.cancel();
      updater.on('download-progress', onProgress);
      signal.addEventListener('abort', cancel, { once: true });
      try {
        signal.throwIfAborted();
        const [file] = await updater.downloadUpdate(token);
        if (!file) throw new KodaError('update.verify_failed');
        fetched = { offer, file };
      } catch (error) {
        if (tooLarge) throw new KodaError('update.verify_failed');
        throw translated(error);
      } finally {
        updater.off('download-progress', onProgress);
        signal.removeEventListener('abort', cancel);
      }
    },
    async prepare(offer) {
      // Hours can lie between the download and this.
      const file = fetched?.offer === offer ? fetched.file : undefined;
      const hashes = file ? await hashesOf(file).catch(() => undefined) : undefined;
      if (hashes?.sha512 !== offer.file.sha512) throw new KodaError('update.verify_failed');
      await deps.handToSystem?.();
    },
    launch(restart) {
      // macOS reads the property, Windows the two arguments: without questions, and start again.
      updater.autoRunAppAfterInstall = restart;
      updater.quitAndInstall(true, restart);
    },
  };
}

function translated(error: unknown): unknown {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'ERR_CHECKSUM_MISMATCH' || code === 'ERR_UPDATER_INVALID_SIGNATURE'
    ? new KodaError('update.verify_failed')
    : error;
}
