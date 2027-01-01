import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { CorePorts } from '../api';

/**
 * `koda-disclaim` in the bundle of a host with macOS, beside its Node (L23 §5.11). The app has none:
 * macOS shows the person Koda itself for what a child of the app wants.
 */
export function disclaimer(
  platform: NodeJS.Platform,
  node: string,
  electron: boolean,
): Pick<CorePorts, 'disclaim'> {
  const file = join(dirname(node), 'koda-disclaim');
  return platform === 'darwin' && !electron && existsSync(file) ? { disclaim: file } : {};
}
