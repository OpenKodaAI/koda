import type { privateValues } from '../fields';
import { discard } from '../installation';
import { onHost, replay, type Deps, type Preview } from '../prepare';
import type { Server } from '../records';
import { masked } from '../views';

/** Starts a server on its host, with the package that was reviewed there. */
export async function openOnHost(
  d: Deps,
  row: Server,
  { args, env }: Pick<ReturnType<typeof privateValues>, 'args' | 'env'>,
  signal: AbortSignal,
  cleanup: (() => void | Promise<void>)[],
  preview?: Preview,
) {
  const { id, pins, config } = row;
  let pkg: Preview | undefined;
  if (config.launch?.kind === 'npm' || config.launch?.kind === 'pypi') {
    pkg = await replay(d, row, config.launch, signal, preview);
    const other = pkg;
    if (preview && other !== preview) cleanup.push(() => discard(other));
  }
  const server = { id, config: masked(row), pins };
  const started = await onHost(d).start(server, { args, env }, pkg, signal);
  return { ...started, firstStart: !!pkg && d.installations.firstStart(pkg) };
}
