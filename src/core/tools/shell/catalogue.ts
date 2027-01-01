import type { AnyToolSpec } from '../registry/spec';
import { jobTools } from './job-tools';
import { shellTool, type ShellDeps } from './shell';
import type { Db } from '../../db';

/** The `shell` group of L08 §5.10. */
export function shellTools(deps: ShellDeps & { db: Db }): AnyToolSpec[] {
  return [shellTool(deps), ...jobTools(deps)];
}

export { shellChildEnv } from './env';
export type { ShellDeps } from './shell';
