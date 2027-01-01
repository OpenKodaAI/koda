/** What `electron-updater` finds in a package, and what the feeds of a release are called (L29 §5.5). */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Configuration } from 'electron-builder';
import { repositoryPage } from '../../src/main/updates/names.ts';

/**
 * Written out because electron-builder looks for tokens of six services in the environment when this
 * is absent. The kind `generic` has no upload and no token. The address is in `app-update.yml` of every
 * package and nobody asks it: the app gives the updater a feed that it has checked itself (R5454).
 *
 * Every version has the feed `latest*.yml`. Otherwise a beta would write `beta*.yml`.
 */
export function updater(root: string): Pick<Configuration, 'publish' | 'detectUpdateChannel'> {
  const { repository } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    repository: { url: string };
  };
  const url = `${repositoryPage(repository.url)}/releases/latest/download`;
  return { publish: { provider: 'generic', url }, detectUpdateChannel: false };
}
