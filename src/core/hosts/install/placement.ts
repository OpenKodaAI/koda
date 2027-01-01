import { createHash } from 'node:crypto';
import { Transform, type Readable } from 'node:stream';
import { isKodaError, KodaError } from '../../kernel';
import { failed, type InstallerDeps, type RunStep } from './installer';
import type { PlacedFiles } from './place-scripts';
import type { InstallHost, InstallOptions } from './ports';
import { scriptsOf } from './scripts';

/** One version of something that a release or a vendor publishes as an archive. */
export interface Archive {
  parent: PlacedFiles['parent'];
  name: string;
  size: number;
  sha256: string;
  /** Where it is, the first choice first. Each of them has the same bytes. */
  urls: readonly [string, ...string[]];
  unpack(files: PlacedFiles): string;
  /** Before anything is downloaded. */
  check?(signal: AbortSignal): Promise<void>;
  /** The way through this computer. */
  open(url: string, signal: AbortSignal): Promise<Readable>;
}

/** Brings an archive to a host: from its source if the host can, else through this computer. */
export function createPlacement({ ids }: Pick<InstallerDeps, 'ids'>, run: RunStep) {
  return async function placed(
    host: InstallHost,
    archive: Archive,
    options: InstallOptions,
  ): Promise<{ reused: boolean; path: string }> {
    const { signal } = options;
    const step: NonNullable<InstallOptions['onStep']> = (name, pct) => options.onStep?.(name, pct);
    const { parent, name, size, sha256 } = archive;
    const scripts = scriptsOf(host);
    const files: PlacedFiles = {
      ...{ parent, name, pin: { size, sha256 }, namespace: host.namespace },
      temporary: scripts.temporary(name, host.namespace, ids.ulid()),
    };
    step('inspect', null);
    const found = await run(host, 'inspect', scripts.inspect(files), signal, { minutes: 5 });
    const [state, ...words] = ('words' in found ? found.words : '').split(' ');
    const root = scripts.path.safeParse(words.join(' '));
    if (!root.success) throw failed('inspect', 'home');
    const path = [root.data, parent, name].join(scripts.separator);
    if (state === 'ready') return { reused: true, path };

    await archive.check?.(signal);
    if (!(await fromSource(host, files, archive, options))) {
      await throughHere(host, files, archive, root.data, options);
      step('verify', null);
      await run(host, 'verify', scripts.verify(files), signal, { minutes: 10 });
    }
    step('unpack', null);
    await run(host, 'unpack', archive.unpack(files), signal, { minutes: 20 });
    step('place', null);
    await run(host, 'place', scripts.place(files), signal, { minutes: 10 });
    return { reused: false, path };
  };

  /** False when the host cannot fetch it, or got something else: a proxy may answer for GitHub. */
  async function fromSource(
    host: InstallHost,
    files: PlacedFiles,
    { urls }: Archive,
    { signal, onStep }: InstallOptions,
  ): Promise<boolean> {
    const { download, verify } = scriptsOf(host);
    for (const url of urls) {
      onStep?.('download', null);
      const got = await run(host, 'download', download(files, url), signal, {
        minutes: 60,
        except: ['no_curl', 'download'],
      });
      if ('reason' in got) {
        if (got.reason === 'no_curl') return false;
        continue;
      }
      onStep?.('verify', null);
      const right = await run(host, 'verify', verify(files), signal, {
        minutes: 10,
        except: ['mismatch', 'missing'],
      });
      if ('words' in right) return true;
    }
    return false;
  }

  async function throughHere(
    host: InstallHost,
    files: PlacedFiles,
    archive: Archive,
    root: string,
    { signal, onStep }: InstallOptions,
  ) {
    onStep?.('upload', 0);
    const body = await openAny(archive, signal);
    const pinned = pinnedStream(archive, (pct) => onStep?.('upload', pct));
    body.once('error', (error) => pinned.destroy(error));
    pinned.once('close', () => body.destroy());
    const to = [root, files.parent, files.temporary + '.part'].join(scriptsOf(host).separator);
    try {
      await host.upload(to, body.pipe(pinned), {
        mode: 0o600,
        signal,
      });
    } catch (error) {
      if (pinned.errored instanceof KodaError) throw pinned.errored;
      throw error;
    }
  }
}

async function openAny({ urls, open }: Archive, signal: AbortSignal): Promise<Readable> {
  for (const url of urls) {
    try {
      return await open(url, signal);
    } catch (error) {
      if (signal.aborted || !isKodaError(error)) throw error;
    }
  }
  throw failed('download', 'download');
}

/**
 * Passes on a file of the known size and hash and nothing else. The end is only reached when both
 * are right, so an upload of other bytes fails before the host is asked to look at them.
 */
export function pinnedStream(
  pin: { size: number; sha256: string },
  onPct: (pct: number) => void,
): Transform {
  const hash = createHash('sha256');
  let bytes = 0;
  let last = 0;
  const wrong = () => failed('download', 'mismatch');
  const pinned = new Transform({
    transform(chunk: Buffer, _, done) {
      bytes += chunk.length;
      if (bytes > pin.size) return done(wrong());
      hash.update(chunk);
      const pct = Math.floor((bytes / pin.size) * 100);
      if (pct > last) onPct((last = pct));
      done(null, chunk);
    },
    flush(done) {
      done(bytes === pin.size && hash.digest('hex') === pin.sha256 ? null : wrong());
    },
  });
  // Who writes it opens a file first, and may not read yet when a wrong byte comes. It gets the
  // error with its first read.
  pinned.on('error', () => undefined);
  return pinned;
}
