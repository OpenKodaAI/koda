import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { WriteTx } from '../../db';
import { writeSetting } from './m10-host-policy';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/** How the computer of a host may be used: as the settings of the desktop say (R5107). */

type Rules = NonNullable<RunBundleV1['computer']>;

const KEYS = {
  headless: 'computer.browser.headless',
  idleMinutes: 'computer.browser.contextIdleMinutes',
  browserMinutes: 'computer.browser.maxSessionMinutes',
  takeOverMinutes: 'computer.browser.takeOverMinutes',
  desktopMinutes: 'computer.desktop.maxSessionMinutes',
  desktopActions: 'computer.desktop.maxActions',
  typeDelayMs: 'computer.desktop.typeDelayMs',
} as const satisfies Record<keyof Rules, string>;
/** The desktop decides by the tools that it names, so a host has nothing of its own to turn on. */
const NAMED = ['computer.browser.enabled', 'computer.desktop.enabled'] as const;

/** For the bundle of a run, and for the template of an automation that a host starts by itself. */
export function computerRules(k: Pick<Kernel, 'settings'>): Rules {
  return {
    headless: settingOf(k, KEYS.headless),
    idleMinutes: settingOf(k, KEYS.idleMinutes),
    browserMinutes: settingOf(k, KEYS.browserMinutes),
    takeOverMinutes: settingOf(k, KEYS.takeOverMinutes),
    desktopMinutes: settingOf(k, KEYS.desktopMinutes),
    desktopActions: settingOf(k, KEYS.desktopActions),
    typeDelayMs: settingOf(k, KEYS.typeDelayMs),
  };
}

/** On the host. Without them the defaults apply, also after a bundle that had some. */
export function writeComputerRules(tx: WriteTx, now: number, rules: Rules | undefined): void {
  const forget = tx.conn.prepare('delete from settings where key = ?');
  for (const [field, key] of Object.entries(KEYS)) {
    const value = rules?.[field as keyof Rules];
    if (value === undefined) forget.run(key);
    else writeSetting(tx, now, key, value);
  }
  for (const key of NAMED) writeSetting(tx, now, key, true);
}
