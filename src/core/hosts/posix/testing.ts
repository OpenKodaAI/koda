import { createIdGenerator, realClock, type Clock } from '../../kernel';
import type { HostDriver, HostLink } from '../ports';
import { fakeLink, linkTo } from '../ssh/testing';
import { openPosixDriver, type OpenOptions, type PosixDriverDeps } from './driver';

export { linkTo };
export { hostRig } from '../registry/testing';
export { systemRig } from '../ssh/system/testing';
/** Tests of other modules reach the helpers of this one through this file alone. */
export {
  fakeWindows,
  hasPowerShell,
  hasWine,
  ownName,
  windowsName,
  windowsSystem,
} from '../windows/testing';
export { pinOf, smallWindowsBundle } from '../install/windows/testing';
export { realWindows, type RealWindows } from '../windows/testing-real';

/** The work on a host over a link, without the manager of the links. */
export function driverOn(
  link: HostLink,
  deps: Partial<PosixDriverDeps> = {},
  more: Partial<OpenOptions> = {},
): Promise<HostDriver> {
  const { clock = realClock } = deps;
  const none = () => Promise.resolve(undefined);
  return openPosixDriver(
    link,
    { clock, ids: createIdGenerator(clock), streamSupervisor: '', helper: none, ...deps },
    { open: [], trashDays: 7, signal: new AbortController().signal, ...more },
  );
}

/** A host on this computer: real shells behind a fake server, with a home folder of its own. */
export async function fakeDriver(
  options: Parameters<typeof fakeLink>[0] & {
    clock?: Clock;
    helper?: PosixDriverDeps['helper'];
    streamSupervisor?: string | undefined;
  } = {},
) {
  const { clock = realClock, helper, streamSupervisor, ...ssh } = options;
  const fake = await fakeLink(ssh);
  const ids = createIdGenerator(clock);
  const deps = { clock, ids, streamSupervisor, ...(helper ? { helper } : {}) };
  const open = (link: HostLink = fake.link, more: Partial<OpenOptions> = {}): Promise<HostDriver> =>
    driverOn(link, deps, more);
  return { ...fake, ids, open, driver: await open() };
}
