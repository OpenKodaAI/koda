import { isId } from '@koda/contracts/ids';
import { mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { publishEvent } from '../../db';
import { KodaError } from '../../kernel';
import { isWithin } from '../../workspace';
import type { Kernel } from './types';

const isFolder = (path: string) =>
  statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/**
 * Opens the folder a run works in (L10 §6, R4724). A missing output folder is made again when its
 * parent is there. Without the parent the volume is away, and making the whole path would write to
 * the wrong disk; `~/Koda` is Koda's own and is always made again. The event tells once until the
 * folder can be used.
 */
export function createOutputFolders(
  k: Pick<Kernel, 'db' | 'events' | 'feed' | 'domainBus' | 'ports'>,
) {
  const away = new Set<string>();
  const own = join(k.ports.osUser.homeDir ?? homedir(), 'Koda');
  return {
    open(agentId: string, outputDir: string, root: string): void {
      try {
        if (!isFolder(outputDir) && !isWithin(outputDir, own, process.platform !== 'linux'))
          mkdirSync(outputDir, { mode: 0o700 });
        mkdirSync(root, { recursive: true, mode: 0o700 });
        away.delete(agentId);
      } catch {
        if (isId('agt', agentId) && !away.has(agentId)) {
          away.add(agentId);
          k.db.write((tx) =>
            publishEvent(k, tx, 'agent.output_dir_unavailable', 'system', { agentId }),
          );
        }
        throw new KodaError('storage.dir_unavailable');
      }
    },
  };
}
