import type { HostTarget } from '@koda/contracts/host-builds';
import { createDeskPlatform, type DeskPipe, type DesktopPlatform } from '../../computer';
import { compiledFor, hostTargetOf, openHostDesk, type HostLink } from '../../hosts';
import { KodaError } from '../../kernel';
import { createLanguages } from '../../settings';
import type { HostLinks } from './m10-hosts';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/** The screens of the hosts, which `koda-desk` serves (L23 §5.11). */

/** A slow link needs some minutes for the program. */
const PLACE_MS = 300_000;

const KINDS = new Set<string | null>(['x11', 'aqua', 'win-interactive']);

type Desk = ReturnType<typeof createDeskPlatform>;

export interface HostDesks {
  /** The host has a screen that this version of Koda can use over SSH alone. */
  has(hostId: string): boolean;
  /** For a run that this computer works on: the host has no Core. */
  of(hostId: string): DesktopPlatform | undefined;
  /**
   * Puts the program where the Core of the host finds it. False: a run there has no screen. It
   * fails when the connection went meanwhile: a bundle is made once, and would never have one.
   */
  ready(hostId: string): Promise<boolean>;
  close(): void;
}

export function hostDesks(
  k: Pick<Kernel, 'clock' | 'db' | 'logger' | 'meta' | 'settings'>,
  { rows, links, desk }: Pick<HostLinks, 'rows' | 'links' | 'desk'>,
): HostDesks {
  const over = new AbortController();
  const desks = new Map<string, Desk>();
  const placed = new WeakMap<HostLink, Promise<string | undefined>>();

  /** The program for this host, when a person is at a screen of a kind that Koda can use. */
  function targetOf(hostId: string): HostTarget | null {
    const { capabilities: caps } = rows.find(hostId) ?? {};
    if (!caps || !KINDS.has(caps.display.kind)) return null;
    const arm = caps.arch.toUpperCase() === 'ARM64';
    const target =
      caps.platform === 'windows'
        ? (`win32-${arm ? 'arm64' : 'x64'}` as const)
        : compiledFor(hostTargetOf(caps.os, caps.arch, caps.glibc !== undefined));
    return target !== null && desk.offered(target) ? target : null;
  }
  /** SSH alone is not in the session of a person at a Mac or at Windows, so those need a Core. */
  const has = (hostId: string) =>
    rows.find(hostId)?.capabilities?.display.kind === 'x11' && targetOf(hostId) !== null;
  /** One attempt for each connection. */
  function place(link: HostLink): Promise<string | undefined> {
    const target = targetOf(link.hostId);
    if (target === null) return Promise.resolve(undefined);
    const signal = AbortSignal.any([over.signal, AbortSignal.timeout(PLACE_MS)]);
    const path = placed.get(link) ?? desk.place(link.hostId, target, signal);
    placed.set(link, path);
    path.catch(() => placed.delete(link));
    return path;
  }
  async function open(hostId: string): Promise<DeskPipe> {
    const link = await links.need(hostId, over.signal);
    const program = await place(link);
    if (program === undefined) throw new KodaError('computer.unsupported');
    return openHostDesk(link, program, over.signal);
  }

  return {
    has,
    of(hostId) {
      const known = desks.get(hostId);
      if (known || !rows.find(hostId)) return known;
      const made = createDeskPlatform({
        clock: k.clock,
        platform: 'linux',
        screen: () => has(hostId),
        locale: createLanguages(k).app,
        open: () => open(hostId),
      });
      desks.set(hostId, made);
      return made;
    },
    async ready(hostId) {
      const link = links.current(hostId);
      if (!settingOf(k, 'computer.desktop.enabled') || !link) return false;
      try {
        return (await place(link)) !== undefined;
      } catch (error) {
        if (links.current(hostId) !== link)
          throw new KodaError('host.offline', { params: { hostId } });
        k.logger.warn('koda-desk is not on a host', { module: 'computer', hostId, error });
        return false;
      }
    },
    close() {
      over.abort();
      for (const one of desks.values()) one.close();
      desks.clear();
    },
  };
}
