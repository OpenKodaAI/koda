import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import type { RequestListener } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zip } from '../../scripts/host-bundle/archive';
import type { RuntimePin } from '../../src/core/hosts/install';
import { TEST_TLS } from '../fake-provider-http/tunnel';
import { hostServer, npmCli } from './m10-host-mcp';
import { windowsNode, windowsUv } from './m10-host-mcp-windows';

/** The archives of Node and uv for Windows: one folder on top of Node, and none of uv. */

export interface WindowsRuntime {
  kind: 'node' | 'uv';
  version: string;
  /** Files besides those of the runtime, or in place of them. Null leaves one out. */
  files?: Record<string, string | Buffer | null>;
  /** The folder on top. Empty for none. */
  top?: string;
}

export function windowsRuntime({ kind, version, files, top }: WindowsRuntime, home = ''): Buffer {
  const own: Record<string, string | Buffer | null> =
    kind === 'node'
      ? {
          'node.exe': windowsNode(version),
          'npm.cmd': '@echo off\r\n',
          'node_modules/npm/bin/npm-cli.js': 'echo npm "$@"\n',
        }
      : { 'uv.exe': windowsUv(home, version), 'uvx.exe': '#!/bin/sh\n' };
  const folder = top ?? (kind === 'node' ? `node-v${version}-win-x64/` : '');
  const all = Object.entries({ ...own, ...files }).flatMap(([path, text]) =>
    text === null
      ? []
      : [
          {
            path: folder + path,
            data: Buffer.from(text as string),
            executable: path.endsWith('.exe'),
          },
        ],
  );
  // The vendor also lists its folders.
  const listed = folder && [{ path: folder, data: Buffer.alloc(0), executable: false }];
  return zip([...(listed || []), ...all], 1_700_000_000);
}

export function windowsPin(of: WindowsRuntime, archive: Buffer, host: string): RuntimePin {
  return {
    ...{ kind: of.kind, version: of.version, size: archive.length },
    sha256: createHash('sha256').update(archive).digest('hex'),
    url: `https://${host}/${of.kind}-${of.version}.zip`,
    mirrorUrl: undefined,
  } as RuntimePin;
}

/** Serves both archives, and notes what npm and uv of these are told. `pins` is for `managed-runtimes`. */
export function windowsVendor() {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'koda-vendor-')));
  hostServer(folder, join(folder, 'mcp-log'));
  const archives = new Map<string, Buffer>();
  const pack = (of: WindowsRuntime) => {
    const archive = windowsRuntime(of, folder);
    const { kind, version, size: bytes, sha256, url } = windowsPin(of, archive, TEST_TLS.host);
    archives.set(new URL(url).pathname, archive);
    const pin = { kind, version, bytes, sha256, os: 'win32' };
    return [
      { ...pin, arch: 'x64', url },
      { ...pin, arch: 'arm64', url: `${url}?arm64` },
    ];
  };
  const files = { 'node_modules/npm/bin/npm-cli.js': npmCli(folder) };
  const pins = [
    ...pack({ kind: 'node', version: '26.15.0', files }),
    ...pack({ kind: 'uv', version: '0.13.16' }),
  ];
  const serve: RequestListener = ({ url = '' }, response) => {
    const archive = archives.get(url);
    response.writeHead(archive ? 200 : 404).end(archive);
  };
  const log = join(folder, 'install-log');
  return {
    ...{ pins, serve },
    installs: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []),
    close: () => rmSync(folder, { recursive: true, force: true }),
  };
}
