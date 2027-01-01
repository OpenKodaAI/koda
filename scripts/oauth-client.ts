import { realpathSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  KODA_CIMD_URL,
  oauthClientDocument,
  validateClientDocument,
} from '../src/contracts/oauth.ts';

export async function writePublicClient(root: string, config: string | undefined) {
  if (config === undefined) return 'unconfigured';
  let document: ReturnType<typeof oauthClientDocument>;
  try {
    document = oauthClientDocument(config);
  } catch {
    return 'invalid';
  }
  if (!validateClientDocument(config, document)) return 'invalid';
  const dir = join(root, 'site', 'oauth');
  await mkdir(dir, { recursive: true });
  // An existing URL can still identify earlier grants during a domain change.
  await writeFile(join(dir, 'client.json'), JSON.stringify(document, null, 2) + '\n', {
    flag: 'wx',
  });
  return 'created';
}

async function run() {
  if (process.argv.length !== 2) {
    console.error(
      'This command accepts no arguments. Review KODA_CIMD_URL in src/contracts/oauth.ts.',
    );
    process.exitCode = 2;
    return;
  }
  const status = await writePublicClient(resolve(import.meta.dirname, '..'), KODA_CIMD_URL);
  if (status !== 'created') {
    console.error(status === 'unconfigured' ? 'KODA_CIMD_URL is unset.' : 'Invalid KODA_CIMD_URL.');
    process.exitCode = 2;
    return;
  }
  process.stdout.write(
    'Created site/oauth/client.json. Review the file and run pnpm check before publication.\n',
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  run().catch(() => {
    console.error('Could not create site/oauth/client.json. Existing files are never replaced.');
    process.exitCode = 1;
  });
}
