import { createHash } from 'node:crypto';
import { constants, lstatSync, mkdirSync, rmdirSync, unlinkSync, type BigIntStats } from 'node:fs';
import { open } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import { KodaError } from '../../kernel';
import { skillDirectories, type SkillCli } from '../../skills';
import { fingerprintOf } from '../../workspace';
import type { CopyData } from './m6-runtime-files-input';
import { copyReceipts, type Copy } from './m6-runtime-files-receipts';
import { refused, type RuntimeFilesDeps } from './m6-runtime-files-scope';
import type { Kernel } from './types';

function identity(stat: BigIntStats) {
  if (!stat.isFile() || stat.ino === 0n || stat.nlink !== 1n) refused();
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}
function version(file: Copy, stat: BigIntStats) {
  if (identity(stat) !== file.key || stat.size !== BigInt(file.size)) refused();
  const stamp = [stat.mtimeNs, stat.ctimeNs].join(':');
  if (file.stamp && file.stamp !== stamp) refused();
  return stamp;
}
const emptyHash = createHash('sha256').digest('hex');
const named = (path: string) => lstatSync(path, { bigint: true });

async function retire(path: string, item: Copy, check: () => Promise<void>) {
  const stat = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!stat) return;
  const stamp = version(item, stat);
  const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (version(item, await fh.stat({ bigint: true })) !== stamp) refused();
    if ((await fingerprintOf(fh)) !== item.hash) refused();
  } finally {
    await fh.close();
  }
  await check();
  if (version(item, named(path)) !== stamp) refused();
  unlinkSync(path);
}

export function attachmentCopies(k: Kernel, d: RuntimeFilesDeps, cli: SkillCli) {
  const held = new Set<string>();
  const allowed = (root: string) =>
    cli.canUseRoot(root) && cli.canGenerate(join(root, '.koda', 'attachments'));
  const journal = copyReceipts(k, d, allowed);
  const { withDirectory } = d.content.files.artifacts;

  async function clean(dir: string, prior?: string) {
    try {
      const { root, proof, items } = journal.verify(dir, prior);
      await withDirectory(root, dir, 'write', async (folder, check) => {
        const verify = async () => {
          await check();
          journal.verify(dir, proof);
        };
        let deferred = false;
        for (const item of items) {
          await verify();
          // A user edit in one slot must not strand other authenticated copies.
          try {
            await retire(join(folder.ref, item.name), item, verify);
          } catch {
            deferred = true;
          }
        }
        if (deferred) refused();
      });
      await withDirectory(root, dirname(dir), 'write', async (parent, check) => {
        await check();
        journal.verify(dir, proof);
        // Only an empty, still owned directory can be retired.
        rmdirSync(join(parent.ref, basename(dir)));
        journal.remove(dir, proof);
      });
    } catch {
      k.logger.warn('Runtime attachment cleanup deferred.');
    } finally {
      held.delete(dir);
    }
  }

  async function stage(
    root: string,
    data: readonly CopyData[],
    check: () => void,
    signal: AbortSignal,
  ) {
    check();
    if (!allowed(root)) refused();
    const { child } = skillDirectories;
    const parent = child(child(root, '.koda'), 'attachments');
    const dir = join(parent, k.ids.ulid());
    mkdirSync(dir, { mode: 0o700 });
    const entries: Copy[] = [];
    let proof = journal.save(root, dir, entries);
    held.add(dir);

    async function publish(ref: string, input: CopyData) {
      check();
      journal.verify(dir, proof);
      const { name, bytes } = input;
      const path = join(ref, name);
      const hash = createHash('sha256').update(bytes).digest('hex');
      const fh = await open(path, 'wx+', 0o600);
      try {
        const key = identity(await fh.stat({ bigint: true }));
        if (identity(named(path)) !== key) refused();
        // An abort during open still needs proof of ownership to retire the empty file.
        const file = { name, key, hash: emptyHash, size: 0 };
        entries.push(file);
        proof = journal.save(root, dir, entries, proof);
        check();
        file.hash = hash;
        file.size = bytes.byteLength;
        proof = journal.save(root, dir, entries, proof);
        // Finish this bounded part before honoring abort. Partial bytes cannot prove ownership.
        await fh.writeFile(bytes);
        if ((await fingerprintOf(fh)) !== hash) refused();
      } finally {
        await fh.close();
      }
      const item = entries.at(-1)!;
      item.stamp = version(item, named(path));
      proof = journal.save(root, dir, entries, proof);
    }
    function paths() {
      check();
      const { items } = journal.verify(dir, proof);
      return items.map((item) => {
        const path = join(dir, item.name);
        version(item, named(path));
        return relative(root, path).split(sep).join('/');
      });
    }
    try {
      await withDirectory(root, dir, 'write', async (folder, recheck) => {
        for (const item of data) {
          await recheck();
          await publish(folder.ref, item);
        }
        await recheck();
      });
      paths();
      return { paths, remove: () => clean(dir, proof) };
    } catch {
      await clean(dir, proof);
      if (signal.aborted) throw new KodaError('rpc.cancelled');
      refused();
    }
  }

  async function recover() {
    for (const { dir } of journal.stale()) if (!held.has(dir)) await clean(dir);
  }
  return { stage, recover };
}
