import {
  constants as C,
  accessSync,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  writeSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { isId } from '@koda/contracts/ids';
import { SkillSlugSchema } from '@koda/contracts/entities/skills';
import { child, exact, unsafe } from './disk';
import type { Context } from './records';
import type { SkillSession } from './ports';

const ignored = [
  '.claude/skills/koda-*',
  '.agents/skills/koda-*',
  '.koda/skill-edits/',
  '.koda/attachments/',
];

function appendRules(path: string) {
  const fd = openSync(path, C.O_APPEND | C.O_RDWR | C.O_CREAT | C.O_NOFOLLOW | C.O_NONBLOCK, 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024 * 1024) unsafe();
    const contents = Buffer.alloc(stat.size);
    if (readSync(fd, contents) !== contents.length) unsafe();
    const lines = contents.toString('utf8').split(/\r?\n/);
    const missing = ignored.filter((pattern) => !lines.includes(pattern));
    if (!missing.length) return;
    const bytes = Buffer.from((lines.at(-1) ? '\n' : '') + missing.join('\n') + '\n');
    if (writeSync(fd, bytes) !== bytes.length) unsafe();
  } finally {
    closeSync(fd);
  }
}

function gitRoot(ctx: Context, root: string, verifiedCommon?: string) {
  const path = join(root, '.git');
  const git = lstatSync(path, { throwIfNoEntry: false });
  if (!git) return;
  // A text .git file in a linked worktree is not itself authority to write to another root.
  const common = git.isDirectory()
    ? path
    : git.isFile()
      ? (verifiedCommon ?? ctx.cli?.gitCommonDir?.(root))
      : undefined;
  if (!common || !isAbsolute(common)) unsafe();
  if (!ctx.cli?.canGenerate(join(common, 'info', 'exclude'))) unsafe();
  return common;
}

export function checkExclude(ctx: Context, session: SkillSession) {
  const common = gitRoot(ctx, session.root, session.gitCommonDir);
  if (!common) return;
  exact(common);
  const info = join(common, 'info');
  if (!lstatSync(info, { throwIfNoEntry: false })) return accessSync(common, C.W_OK | C.X_OK);
  exact(info);
  const path = join(info, 'exclude');
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (!existing) return accessSync(info, C.W_OK | C.X_OK);
  if (!existing.isFile() || existing.nlink !== 1 || existing.size > 1024 * 1024) unsafe();
  accessSync(path, C.R_OK | C.W_OK);
}
export function exclude(ctx: Context, root: string) {
  const common = gitRoot(ctx, root);
  if (!common) return;
  const info = child(common, 'info');
  const pathName = join(info, 'exclude');
  const existing = lstatSync(pathName, { throwIfNoEntry: false });
  if (existing && (!existing.isFile() || existing.nlink !== 1)) unsafe();
  appendRules(pathName);
  exact(info);
}

export function authorized(ctx: Context, working: string) {
  if (!isAbsolute(working) || !ctx.cli?.canUseRoot(working)) unsafe();
  exact(working);
}
export function family(ctx: Context, session: SkillSession) {
  const working = realpathSync.native(session.root);
  if (relative(working, session.root) !== '') unsafe();
  authorized(ctx, working);
  return familyPath({ ...session, root: working });
}

export function familyPath(session: SkillSession) {
  const working = session.root;
  const outside = basename(dirname(working)) === 'external' && isId('cnv', basename(working));
  if (outside !== Boolean(session.external)) unsafe();
  return join(working, session.runtime === 'claude-cli' ? '.claude' : '.agents', 'skills');
}

export function workingRoot(ctx: Context, root: string) {
  const parent = dirname(root);
  if (basename(root) !== 'skills' || !['.claude', '.agents'].includes(basename(parent))) unsafe();
  const working = dirname(parent);
  if (!ctx.cli?.canGenerate(root)) unsafe();
  authorized(ctx, working);
  return working;
}

export function ensureFamily(ctx: Context, root: string) {
  const working = workingRoot(ctx, root);
  exclude(ctx, working);
  const out = child(child(working, basename(dirname(root))), 'skills');
  if (out !== root) unsafe();
}

export function editRoot(ctx: Context, root: string) {
  const working = workingRoot(ctx, root);
  if (!ctx.cli?.canGenerate(join(working, '.koda', 'skill-edits'))) unsafe();
  return child(child(child(working, '.koda'), 'skill-edits'), basename(dirname(root)));
}

export function owned(ctx: Context, root: string, dir: string) {
  workingRoot(ctx, root);
  exact(root);
  const name = basename(dir);
  if (
    dir !== join(root, name) ||
    !name.startsWith('koda-') ||
    !SkillSlugSchema.safeParse(name.slice(5)).success
  )
    unsafe();
  return name;
}
