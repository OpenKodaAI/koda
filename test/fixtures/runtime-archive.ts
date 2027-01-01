import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  lutimesSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { RuntimePin } from '../../src/core/hosts/install';

/** An archive as Node and uv publish them: one folder on top, and the links of npm. */
export interface RuntimeArchive {
  kind: 'node' | 'uv';
  version: string;
  /** What the program says when it is asked for its version. */
  says?: string;
  /** What the loader of the system says instead of running it. */
  fails?: string;
  /** Files besides those of the runtime, or in place of them, by their path below the top folder. */
  files?: Record<string, string>;
  links?: Record<string, string>;
  /** Programs that the archive leaves out. */
  without?: readonly string[];
  /** A second folder on top. */
  second?: boolean;
}

export function runtimeArchive(of: RuntimeArchive): Buffer {
  const { kind, version } = of;
  const root = mkdtempSync(join(tmpdir(), 'koda-runtime-'));
  const top = `${kind}-${version}-linux-x64`;
  const said =
    of.says ?? (kind === 'node' ? `v${version}` : `uv ${version} (0a1b2c3d4 2026-01-01)`);
  // It runs what it is given, as Node does with a script of npm.
  const program = `#!/bin/sh\n[ "$1" = --version ] && { ${of.fails === undefined ? `echo '${said}'; exit 0` : `echo '${of.fails}' >&2; exit 127`}; }\nexec /bin/sh "$@"\n`;
  const files: Record<string, string> =
    kind === 'node'
      ? {
          'bin/node': program,
          'lib/node_modules/npm/bin/npm-cli.js': 'echo npm "$@"\n',
        }
      : { uv: program, uvx: program };
  const links = kind === 'node' ? { 'bin/npm': '../lib/node_modules/npm/bin/npm-cli.js' } : {};
  try {
    for (const [path, text] of Object.entries({ ...files, ...of.files })) {
      if (of.without?.includes(path)) continue;
      mkdirSync(join(root, top, dirname(path)), { recursive: true });
      writeFileSync(join(root, top, path), text, { mode: path.includes('.') ? 0o644 : 0o755 });
    }
    for (const [path, to] of Object.entries({ ...links, ...of.links })) {
      mkdirSync(join(root, top, dirname(path)), { recursive: true });
      symlinkSync(to, join(root, top, path));
    }
    if (of.second) mkdirSync(join(root, 'other'));
    // The same bytes in every second, as the archive of a release has.
    for (const name of readdirSync(root, { recursive: true, encoding: 'utf8' }))
      lutimesSync(join(root, name), 1_700_000_000, 1_700_000_000);
    // `tar -z` of macOS writes the time into the header of gzip.
    const tar = spawnSync('tar', ['-cf', 'a.tar', ...tops(top, of)], { cwd: root });
    if (tar.status !== 0) throw new Error('tar: ' + tar.stderr.toString());
    return gzipSync(readFileSync(join(root, 'a.tar')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const tops = (top: string, { second }: RuntimeArchive) => (second ? [top, 'other'] : [top]);

export function runtimePin(of: RuntimeArchive, archive: Buffer): RuntimePin {
  const file = `${of.kind}-v${of.version}-linux-x64.tar.gz`;
  return {
    kind: of.kind,
    version: of.version,
    size: archive.length,
    sha256: createHash('sha256').update(archive).digest('hex'),
    url: `https://runtimes.example.com/${of.version}/${file}`,
    mirrorUrl: `https://mirror.example.com/${file}`,
  };
}
