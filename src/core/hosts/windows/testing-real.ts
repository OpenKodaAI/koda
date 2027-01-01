import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { runs } from '../../../../test/fake-windows/runner';
import { windowsHost } from '../../../../test/ssh-windows';
import { createIdGenerator, realClock } from '../../kernel';
import type { HostDriver, HostLink } from '../ports';
import { linkTo } from '../ssh/testing';
import { openWindowsDriver, type OpenWindowsOptions } from './driver';
import { buildsOf } from './testing';

/** The OpenSSH Server of the runner of `ssh-windows`, reached as a person without rights. */

const HELPER = resolve(import.meta.dirname, '../../../../out/helpers/win32-x64/koda-winsup.exe');
/** A folder that the runner and the signed-in person may both write to. */
const BASE = 'C:\\koda-tests';
/** What Windows starts in the place of a program of this name: the policy of the fixture. */
const POLICY =
  'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Image File Execution Options\\koda-winsup.exe';

export interface RealWindows {
  link: HostLink;
  driver: HostDriver;
  /** The exact exec requests, in order. */
  requests: string[];
  /** A new folder that both may use. */
  folder(name: string): string;
  /** The same host over a new connection, as after a cut. */
  again(options?: Partial<OpenWindowsOptions>): Promise<{ link: HostLink; driver: HostDriver }>;
  /** Ends every connection at once, without a word to the host. */
  cut(): void;
  close(): void;
}

/** `blocked`: Koda brings its helper and the policy of the host does not let it start. */
export async function realWindows(blocked: boolean): Promise<RealWindows> {
  const host = windowsHost();
  if (blocked) runs('reg.exe', 'add', POLICY, '/v', 'Debugger', '/d', 'C:\\none.exe', '/f');
  // Links need the Developer Mode or a right that a person without rights does not have.
  const mode = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock';
  const on = ['/v', 'AllowDevelopmentWithoutDevLicense', '/t', 'REG_DWORD', '/d', '1', '/f'];
  runs('reg.exe', 'add', mode, ...on);
  mkdirSync(BASE, { recursive: true });
  runs('icacls.exe', BASE, '/grant', `${host.user}:(OI)(CI)F`);

  const ends: (() => void)[] = [];
  const requests: string[] = [];
  const ids = createIdGenerator(realClock);
  const deps = { clock: realClock, ids, builds: buildsOf(HELPER) };
  async function again(options: Partial<OpenWindowsOptions> = {}) {
    const privateKey = readFileSync(host.key, 'utf8');
    const to = { host: host.host, port: host.port, username: host.user, privateKey };
    const opened = await linkTo(to, { platform: 'windows' });
    ends.push(opened.end);
    const link: HostLink = {
      ...opened.link,
      exec(command, use) {
        requests.push(command);
        return opened.link.exec(command, use);
      },
    };
    const signal = new AbortController().signal;
    const driver = await openWindowsDriver(link, deps, {
      open: [],
      trashDays: 7,
      signal,
      ...options,
    });
    return { link, driver };
  }
  const cut = () => ends.splice(0).forEach((end) => end());
  const first = await again();
  return {
    ...first,
    requests,
    again,
    cut,
    folder(name) {
      const path = join(BASE, `${name}-${ids.ulid()}`);
      mkdirSync(path);
      return path;
    },
    close() {
      cut();
      if (blocked) runs('reg.exe', 'delete', POLICY, '/f');
      rmSync(BASE, { recursive: true, force: true });
    },
  };
}
