/**
 * Do the packages of the local MCP servers of the catalogue still have the hashes that are written
 * there (L16 §5.4)? It downloads each archive and hashes it. Nothing is installed or started.
 *
 *   node --experimental-strip-types --no-warnings scripts/check-integration-packages.ts
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as z from 'zod';

const Launch = z.object({
  kind: z.enum(['npm', 'pypi']),
  name: z.string().regex(/^(?:@[a-z0-9-]+\/)?[a-z0-9._-]+$/),
  version: z.string().regex(/^\d+\.\d+\.\d+[\w.+-]*$/),
  integrity: z.string().regex(/^(?:sha512-[A-Za-z0-9+/]{86}==|sha256:[0-9a-f]{64})$/),
});
export type Launch = z.infer<typeof Launch>;
const Entries = z.object({
  entries: z.array(
    z.object({
      mcp: z.object({ launch: z.object({ kind: z.string() }).loose().optional() }).optional(),
    }),
  ),
});
const Npm = z.object({ dist: z.object({ tarball: z.url() }) });
const PyPi = z.object({ urls: z.array(z.object({ url: z.url(), packagetype: z.string() })) });

/** Only these two answer, and an archive that is somewhere else is not taken. */
const HOSTS = {
  npm: { list: 'https://registry.npmjs.org', files: 'https://registry.npmjs.org/' },
  pypi: { list: 'https://pypi.org/pypi', files: 'https://files.pythonhosted.org/' },
};
const MOST_BYTES = 100 * 1024 * 1024;
export type Get = (url: string) => Promise<Buffer>;

export function packagesOf(catalogue: unknown): Launch[] {
  return Entries.parse(catalogue).entries.flatMap(({ mcp }) =>
    mcp?.launch && ['npm', 'pypi'].includes(mcp.launch.kind) ? [Launch.parse(mcp.launch)] : [],
  );
}

/** Null when the archive has the hash of the catalogue. */
export async function wrongWith(launch: Launch, get: Get): Promise<string | null> {
  const { kind, name, version, integrity } = launch;
  const { list, files } = HOSTS[kind];
  const page = `${list}/${name}/${version}${kind === 'pypi' ? '/json' : ''}`;
  const said: unknown = JSON.parse((await get(page)).toString('utf8'));
  const archive =
    kind === 'npm'
      ? Npm.parse(said).dist.tarball
      : PyPi.parse(said).urls.find(({ packagetype }) => packagetype === 'bdist_wheel')?.url;
  if (!archive?.startsWith(files)) return 'has no archive at its registry';
  const bytes = await get(archive);
  const got =
    kind === 'npm'
      ? `sha512-${createHash('sha512').update(bytes).digest('base64')}`
      : `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  return got === integrity ? null : `has the hash ${got}`;
}

const download: Get = async (url) => {
  const answer = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) });
  if (!answer.ok) throw new Error(`${new URL(url).host} answered ${answer.status.toString()}`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  if (bytes.length > MOST_BYTES) throw new Error(`${new URL(url).host} sent too much`);
  return bytes;
};

async function main() {
  const file = new URL('../resources/catalogue/integrations.json', import.meta.url);
  for (const launch of packagesOf(JSON.parse(readFileSync(file, 'utf8')))) {
    const wrong = await wrongWith(launch, download);
    process.stdout.write(
      `${launch.name} ${launch.version} ${wrong ?? 'has the hash of the catalogue'}\n`,
    );
    if (wrong) process.exitCode = 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
