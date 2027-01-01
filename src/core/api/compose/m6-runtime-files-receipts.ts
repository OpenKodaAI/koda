import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { skillDirectories } from '../../skills';
import { FILE_BYTES } from '../../uploads';
import { boundReceipt } from './artifact-authority';
import { refused, type RuntimeFilesDeps } from './m6-runtime-files-scope';
import type { Kernel } from './types';

const copies = z
  .array(
    z.strictObject({
      name: z.string().regex(/^[0-9]\.(?:jpg|png|txt|pdf|wav|mp3|m4a|ogg|flac|webm|audio)$/),
      key: z.string().max(96),
      hash: z.string().regex(/^[0-9a-f]{64}$/),
      size: z.int().nonnegative().max(FILE_BYTES),
      stamp: z.string().max(96).optional(),
    }),
  )
  .max(10);
const receipt = z.tuple([z.string().max(384), copies]);

export type Copy = z.infer<typeof copies>[number];
interface Row {
  root: string;
  dir: string;
  proof: string;
}

export function copyReceipts(k: Kernel, d: RuntimeFilesDeps, allowed: (root: string) => boolean) {
  const codec = boundReceipt(d.secrets.bound, 'runtime-attachment-v1');
  function digest(root: string, dir: string, items: Copy[]) {
    if (
      !allowed(root) ||
      dir !== join(root, '.koda', 'attachments', basename(dir)) ||
      !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(basename(dir))
    )
      refused();
    const keys = [root, dirname(dirname(dir)), dirname(dir), dir].map(skillDirectories.key);
    return createHash('sha256')
      .update(JSON.stringify([root, dir, keys, items]))
      .digest('hex');
  }
  function verify(dir: string, prior?: string) {
    const row = k.db.conn
      .prepare<[string], Row>('select * from cli_attachment_copies where dir=?')
      .get(dir);
    if (!row || row.proof.length > 8192 || (prior && row.proof !== prior)) refused();
    const [tag, items] = receipt.parse(JSON.parse(row.proof));
    if (!codec.accepts(basename(dir), digest(row.root, dir, items), tag)) refused();
    return { ...row, items };
  }
  function save(root: string, dir: string, items: Copy[], prior?: string) {
    if (prior) verify(dir, prior);
    const checked = copies.parse(items);
    const tag = codec.issue(basename(dir), digest(root, dir, checked));
    if (!tag) throw new KodaError('vault.locked');
    const proof = JSON.stringify([tag, checked]);
    k.db.write(({ conn }) => {
      if (!prior)
        conn
          .prepare('insert into cli_attachment_copies(dir,root,proof) values(?,?,?)')
          .run(dir, root, proof);
      else if (
        !conn
          .prepare('update cli_attachment_copies set proof=? where dir=? and proof=?')
          .run(proof, dir, prior).changes
      )
        refused();
    });
    return proof;
  }
  function remove(dir: string, proof: string) {
    k.db.write(({ conn }) => {
      conn.prepare('delete from cli_attachment_copies where dir=? and proof=?').run(dir, proof);
    });
  }
  function stale() {
    return k.db.conn.prepare<[], { dir: string }>('select dir from cli_attachment_copies').all();
  }
  return { verify, save, remove, stale };
}
