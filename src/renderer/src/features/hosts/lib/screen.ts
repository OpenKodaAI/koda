import type { HostDetailView } from '@/services';

/** What an agent can do with the screen of a host, or the reason why it can do nothing (L23 §5.11). */
export type HostScreen =
  | 'unknown'
  | 'none'
  | 'wayland'
  | 'processor'
  | 'macInstall'
  | 'windowsInstall'
  | 'off'
  | 'ready'
  | 'macReady'
  | 'windowsReady';

const PROCESSORS = ['x86_64', 'amd64', 'x64', 'aarch64', 'arm64'];

/**
 * Koda has a driver for X11 on Linux, for macOS and for Windows. SSH alone is not in the session of a
 * person at a Mac or at Windows, so those two need the Koda of the host. `on` is the switch of the
 * person for the control of a screen.
 */
export function hostScreen(
  {
    capabilities: caps,
    mode,
    coreVersion,
  }: Pick<HostDetailView, 'capabilities' | 'mode' | 'coreVersion'>,
  on: boolean | undefined,
): HostScreen {
  if (!caps) return 'unknown';
  const { kind } = caps.display;
  if (kind === null) return 'none';
  if (kind === 'wayland') return 'wayland';
  if (!PROCESSORS.includes(caps.arch.toLowerCase())) return 'processor';
  if (kind === 'x11') return caps.os === 'Linux' ? switched(on, 'ready') : 'processor';
  const system = kind === 'aqua' ? 'mac' : 'windows';
  if (mode !== 'remote-core' || coreVersion === undefined) return `${system}Install`;
  return switched(on, `${system}Ready`);
}

const switched = (on: boolean | undefined, ready: HostScreen): HostScreen =>
  on === undefined ? 'unknown' : on ? ready : 'off';
