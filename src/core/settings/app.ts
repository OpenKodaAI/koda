import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseBridgeResult } from '@koda/contracts/host-bridge';
import { principalKind, type Principal } from '@koda/contracts/principal';
import type { KodaInputs, KodaOutputs } from '@koda/contracts/rpc';
import { CONTRACT_VERSION } from '@koda/contracts/version';
import { KodaError } from '../kernel';
import type { CommandResult } from '../db';
import type { SettingsContext } from './context';
import type { BuildInfo } from './ports';
import { readValue } from './values';

/** `app.about`, `app.revealPath`, `app.chooseFolder` (L26 §3, §5.10). */

type About = KodaOutputs['app']['about'];

/** Devices get only `version` and `contractVersion` (§3). */
export function about(ctx: SettingsContext, build: BuildInfo, principal: Principal): About {
  if (principalKind(principal) === 'device') {
    return { version: build.version, contractVersion: CONTRACT_VERSION };
  }
  return {
    ...build,
    contractVersion: CONTRACT_VERSION,
    dataDir: ctx.folders.dataDir,
    logsDir: ctx.folders.logsDir,
    crashDir: ctx.folders.crashDir,
  };
}

async function folderOf(
  ctx: SettingsContext,
  which: 'data' | 'logs' | 'crashes' | 'workspace',
): Promise<string> {
  switch (which) {
    case 'data':
      return ctx.folders.dataDir;
    case 'logs':
      return ctx.folders.logsDir;
    case 'crashes':
      return ctx.folders.crashDir;
    case 'workspace':
      return readValue(ctx.store, await ctx.base(), 'workspaceFolder', 'local-desktop');
  }
}

/** The text itself opens, from the one place where a package has it (L29 §5.12). */
function noticesOf({ folders }: SettingsContext): string {
  const file = folders.resourcesDir && join(folders.resourcesDir, 'THIRD_PARTY_NOTICES.txt');
  if (!file || !existsSync(file)) throw new KodaError('storage.invalid_dir');
  return file;
}

/** Main opens the OS file manager on the folder (`os.showItemInFolder`). */
export async function revealPath(
  ctx: SettingsContext,
  input: KodaInputs['app']['revealPath'],
): Promise<CommandResult<{ ok: true }>> {
  const method = input.which === 'notices' ? 'os.openPath' : 'os.showItemInFolder';
  const path =
    input.which === 'agentOutput'
      ? ctx.agents.outputFolder?.(input.agentId)
      : input.which === 'notices'
        ? noticesOf(ctx)
        : await folderOf(ctx, input.which);
  if (!path) throw new KodaError('storage.invalid_dir');
  const answer = await ctx.host.call(method, { path });
  if (!parseBridgeResult('core-to-main', method, answer).success) {
    throw new KodaError('core.internal', { detail: `${method} answer` });
  }
  return { value: { ok: true }, changeSeq: ctx.feed.head() };
}

const PURPOSE_KEYS = {
  workspace: 'workspaceFolder',
  worktrees: 'git.worktreePath',
  projects: 'git.projectsFolder',
} as const;

/**
 * Main shows the OS folder dialog, opened at the current value. The chosen path is not stored
 * here: the renderer saves it with `settings.set`, which applies the §5.8 rules.
 */
export async function chooseFolder(
  ctx: SettingsContext,
  input: { purpose: 'workspace' | 'worktrees' | 'projects' },
): Promise<CommandResult<{ path: string } | { cancelled: true }>> {
  const current = readValue(
    ctx.store,
    await ctx.base(),
    PURPOSE_KEYS[input.purpose],
    'local-desktop',
  );
  const answer = await ctx.host.call('os.pickFolder', {
    titleKey: `settings.chooseFolder.${input.purpose}`,
    defaultPath: current,
  });
  const parsed = parseBridgeResult('core-to-main', 'os.pickFolder', answer);
  if (!parsed.success) throw new KodaError('core.internal', { detail: 'os.pickFolder answer' });
  const value =
    parsed.data.path === null ? { cancelled: true as const } : { path: parsed.data.path };
  return { value, changeSeq: ctx.feed.head() };
}
