/**
 * The relay as one program (L24 §5.8, R4896): a single JavaScript file with `ws` in it, the phone's
 * app next to it with the SHA-256 of each file, the licences and a Dockerfile. Nothing to install.
 *
 *   node --experimental-strip-types scripts/build-relay.ts [--shell out/pwa] [--out release]
 *
 * Two builds of one commit give the same archive.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { build } from 'vite';
import { tarGz, type Entry } from './host-bundle/archive.ts';
import { NOTICES, relayNotices } from './package/notices/index.ts';

const root = fileURLToPath(new URL('..', import.meta.url));
const relay = join(root, 'packages/relay');
const PROGRAM = 'koda-relay.js';
/** The day after 1980 that every file has: an archive says nothing about the machine. */
const SECONDS = 315_619_200;

interface Manifest {
  name: string;
  version: string;
  description: string;
  license: string;
  engines: Record<string, string>;
}
const manifestOf = (folder: string) =>
  JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as Manifest;

async function program(): Promise<Buffer> {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    root: relay,
    // Test hooks have no place in a program for a server.
    mode: 'production',
    ssr: { noExternal: true },
    // `ws` would load two native packages that somebody installed next to it. The relay needs none.
    define: {
      'process.env.WS_NO_BUFFER_UTIL': '"1"',
      'process.env.WS_NO_UTF_8_VALIDATE': '"1"',
    },
    build: {
      ssr: 'src/cli.ts',
      target: 'node24',
      minify: false,
      write: false,
      rollupOptions: { output: { format: 'es', entryFileNames: PROGRAM } },
    },
  });
  const [bundle] = [result].flat();
  const parts = bundle && 'output' in bundle ? bundle.output : [];
  const [chunk] = parts;
  if (parts.length !== 1 || chunk?.type !== 'chunk') throw new Error('The relay is not one file.');
  const required = [...chunk.code.matchAll(/__require\("([^"]+)"\)/g)].map(
    ([, name]) => name ?? '',
  );
  const foreign = [...chunk.imports, ...required].filter((name) => !isBuiltin(name));
  if (foreign.length > 0) throw new Error(`The relay needs ${foreign.join(', ')}.`);
  return Buffer.from(chunk.code);
}

/** The files of the phone's app and the list that the relay checks them with. */
function shellFiles(folder: string): Entry[] {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .map((path) => ({
      name: path.slice(folder.length + 1).replaceAll('\\', '/'),
      data: readFileSync(path),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
  if (!files.some(({ name }) => name === 'index.html'))
    throw new Error(`${folder} has no index.html: build the app of the phone first.`);
  const hashes = files.map(({ name, data }) => [
    name,
    createHash('sha256').update(data).digest('hex'),
  ]);
  const list = JSON.stringify({ files: Object.fromEntries(hashes) as object }, null, 1);
  return [
    ...files.map(({ name, data }) => ({ path: `shell/${name}`, data, executable: false })),
    { path: 'shell/shell.json', data: Buffer.from(list), executable: false },
  ];
}

export interface PackedRelay {
  /** The unpacked package. */
  folder: string;
  archive: string;
}

export async function packRelay(options: { shell: string; out: string }): Promise<PackedRelay> {
  const { name, description, license, engines } = manifestOf(relay);
  const { version } = manifestOf(root);
  // It stays private until there is an account of the registry to publish it with.
  const manifest = {
    ...{ name, version, private: true, description, license, type: 'module' },
    ...{ bin: { [name]: PROGRAM }, engines },
  };
  const plain = (path: string, data: Buffer | string): Entry => ({
    path,
    data: Buffer.from(data),
    executable: false,
  });
  const entries: Entry[] = [
    { path: PROGRAM, data: await program(), executable: true },
    plain('package.json', `${JSON.stringify(manifest, null, 2)}\n`),
    plain('LICENSE', readFileSync(join(root, 'LICENSE'))),
    plain(NOTICES, relayNotices(root)),
    plain('README.md', readFileSync(join(relay, 'README.md'))),
    plain('Dockerfile', readFileSync(join(relay, 'Dockerfile'))),
    ...shellFiles(resolve(options.shell)),
  ];
  const folder = join(resolve(options.out), name);
  rmSync(folder, { recursive: true, force: true });
  for (const { path, data, executable } of entries) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), data, { mode: executable ? 0o755 : 0o644 });
  }
  const archive = join(resolve(options.out), `${name}-${version}.tgz`);
  // The folder that npm expects in an archive.
  const inPackage = entries.map((entry) => ({ ...entry, path: `package/${entry.path}` }));
  writeFileSync(archive, tarGz(inPackage, SECONDS));
  return { folder, archive };
}

const invoked =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  const { shell, out } = parseArgs({
    options: {
      shell: { type: 'string', default: join(root, 'out/pwa') },
      out: { type: 'string', default: join(root, 'release') },
    },
  }).values;
  const packed = await packRelay({ shell, out });
  process.stdout.write(`${packed.archive}\n${packed.folder}\n`);
}
