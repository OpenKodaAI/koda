import type { Db } from '../../db';
import {
  connectedSearchSpec,
  webSearchTool,
  type AnyToolSpec,
  type ConnectedSearchPort,
  type NativeToolSpec,
} from '../../tools';

export type { ConnectedSearchPort, SearchCandidate } from '../../tools';

/** The native entry owns the alias even when a connected route is available. */
export function runnerSearch(
  db: Db,
  adapt: <I, O>(spec: NativeToolSpec<I, O>) => AnyToolSpec,
  port?: ConnectedSearchPort,
): AnyToolSpec {
  const native = adapt(webSearchTool());
  return port ? connectedSearchSpec(db, native, port) : native;
}
