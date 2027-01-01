/** Software in a package that is no dependency of it: what it runs in, and what a compiler adds. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Notice {
  name: string;
  version: string;
  licence: string;
  text: string;
}

export const textFile = (name: string): string =>
  readFileSync(join(import.meta.dirname, 'texts', `${name}.txt`), 'utf8');

const versionOf = (folder: string): string =>
  (JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { version: string }).version;
const zigOf = (root: string): string =>
  (JSON.parse(readFileSync(join(root, 'scripts/zig.json'), 'utf8')) as { version: string }).version;
const nodeOf = (root: string): string =>
  (
    JSON.parse(readFileSync(join(root, 'scripts/host-bundle/node.json'), 'utf8')) as {
      version: string;
    }
  ).version;

const CHROMIUM = `Koda runs in Electron, which holds Chromium and the libraries that Chromium brings. Their notices are
long and Electron writes them itself: the file LICENSES.chromium.html lies next to the program of
Koda on Windows and Linux, and in the folder Contents/Resources of Koda.app on macOS.
`;

/** The style reset of the screens. */
const tailwind = (root: string): Notice => ({
  name: 'tailwindcss',
  version: versionOf(join(root, 'node_modules/tailwindcss')),
  licence: 'MIT',
  text: readFileSync(join(root, 'node_modules/tailwindcss/LICENSE'), 'utf8'),
});

/** The drawings of the last effort level are a translation of its own (R5785). */
const nocthly: Notice = {
  name: 'Nocthly, the effort control',
  version: 'of 31 December 2026',
  licence: 'MIT',
  text: textFile('nocthly'),
};

const models: Notice = {
  name: 'models.dev, the list of models',
  version: 'a copy of the day of the release',
  licence: 'MIT',
  text: textFile('models-dev'),
};

const node = (version: string): Notice => ({
  ...{ name: 'Node.js, with the libraries it brings', version },
  ...{ licence: 'MIT AND others', text: textFile('node') },
});

/** The helpers for hosts are linked with these. */
const compilers = (root: string): Notice[] => [
  { name: 'Zig, its libraries', version: zigOf(root), licence: 'MIT', text: textFile('zig') },
  { name: 'musl', version: 'of the compiler', licence: 'MIT', text: textFile('musl') },
  {
    ...{ name: 'MinGW-w64 runtime', version: 'of the compiler', licence: 'ZPL-2.1 AND others' },
    text: textFile('mingw-w64'),
  },
];

/** The desktop. uv is no part of the package: Koda downloads it, from its own release too. */
export const inDesktop = (root: string): Notice[] => {
  const electron = join(root, 'node_modules/electron');
  const version = versionOf(electron);
  return [
    {
      ...{ name: 'Electron', version, licence: 'MIT' },
      text: readFileSync(join(electron, 'LICENSE'), 'utf8'),
    },
    { name: 'Chromium', version: `of Electron ${version}`, licence: 'several', text: CHROMIUM },
    node(`of Electron ${version}`),
    { name: 'uv', version: 'of managed-runtimes.json', licence: 'MIT', text: textFile('uv') },
    ...compilers(root),
    models,
    nocthly,
    tailwind(root),
  ];
};

/** The Core for a host. `portable` runs with the Node.js of the host. */
export const inHostBundle = (root: string, portable: boolean): Notice[] => [
  ...(portable ? [] : [node(nodeOf(root)), ...compilers(root)]),
  models,
];

export const inRelay = (root: string): Notice[] => [nocthly, tailwind(root)];
