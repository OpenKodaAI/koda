import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  blobsOfContent,
  InstallContentV1Schema,
  type InstallContentV1,
} from '@koda/contracts/link/automations';
import type { WriteTx } from '../../db';
import { canonicalJson, KodaError } from '../../kernel';
import type { HostInstallsDeps } from './ports';

/**
 * What a desktop put for an install: one file that its digest names, and the files that it names
 * (L24b §5.33.4). They belong to the version, so the one at work stays while the next one arrives.
 */

const KIND = 'link_install';
const JSON_MIME = 'application/json';
const ownerOf = (installId: string, sha256: string) => `${installId}:${sha256}`;

const textOfContent = (content: InstallContentV1): { text: string; sha256: string } => {
  const text = canonicalJson(content);
  return { text, sha256: createHash('sha256').update(text).digest('hex') };
};

export function createContents({ db, blobs }: Pick<HostInstallsDeps, 'db' | 'blobs'>) {
  const refs = db.conn.prepare<[string, string], { blob_id: string; owner_id: string }>(
    'select blob_id, owner_id from blob_refs where owner_kind = ? and owner_id glob ?',
  );

  return {
    async put(
      installId: string,
      content: InstallContentV1,
      bind: (tx: WriteTx, sha256: string) => void,
    ): Promise<void> {
      const { text, sha256 } = textOfContent(content);
      const files = blobsOfContent(content);
      const lost = files.find((id) => blobs.info(id)?.status !== 'ok');
      if (lost !== undefined) throw new KodaError('blob.not_found', { params: { id: lost } });
      const owner = { kind: KIND, id: ownerOf(installId, sha256) } as const;
      await blobs.put(Buffer.from(text, 'utf8'), owner, {
        ...{ mime: JSON_MIME, expectedId: `blb_${sha256}` },
        bind(tx) {
          for (const id of files) blobs.addRef(tx, id, owner);
          bind(tx, sha256);
        },
      });
    },
    /** Undefined for one that is not here whole. */
    async read(sha256: string): Promise<InstallContentV1 | undefined> {
      const id = `blb_${sha256}`;
      if (blobs.info(id)?.status !== 'ok') return undefined;
      const bytes = await readFile(blobs.pathOf(id)).catch(() => undefined);
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== sha256) return undefined;
      const content = InstallContentV1Schema.safeParse(JSON.parse(bytes.toString('utf8'))).data;
      const whole =
        content && blobsOfContent(content).every((at) => blobs.info(at)?.status === 'ok');
      return whole ? content : undefined;
    },
    /** Every other version of the install goes. */
    keepOnly(tx: WriteTx, installId: string, versions: readonly string[]): void {
      const kept = new Set(versions.map((sha256) => ownerOf(installId, sha256)));
      for (const { blob_id: blobId, owner_id: id } of refs.all(KIND, `${installId}:*`))
        if (!kept.has(id)) blobs.removeRef(tx, blobId, { kind: KIND, id });
    },
  };
}
export type Contents = ReturnType<typeof createContents>;
