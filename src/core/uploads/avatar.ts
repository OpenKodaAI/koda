import type { User } from '@koda/contracts/entities/profile';
import type { ContextService } from '@koda/contracts/rpc/context-service';
import type { WriteTx } from '../db';
import { KodaError } from '../kernel';
import type { UploadClaims } from './ports';
import { discardReceipt } from './receipts';
import type { UploadResources } from './resources';
import { readBlob } from './source';

export interface AvatarProfile {
  profile(): Promise<User>;
  changed(): void;
}
const avatarOwner = { kind: 'avatar', id: 'usr_local' } as const;

export function createAvatar(deps: UploadResources, claims: UploadClaims, settings: AvatarProfile) {
  function replace(tx: WriteTx, blobId: string | null) {
    const old = tx.conn
      .prepare('SELECT avatar_blob FROM profile WHERE id=?')
      .pluck()
      .get(avatarOwner.id);
    if (old === undefined) throw new KodaError('profile.avatar_invalid');
    if (typeof old === 'string' && old !== blobId) deps.blobs.removeRef(tx, old, avatarOwner);
    tx.conn
      .prepare('UPDATE profile SET avatar_blob=?,updated_at=? WHERE id=?')
      .run(blobId, deps.clock.now(), avatarOwner.id);
    tx.afterCommit(() => settings.changed());
    return deps.feed.append(tx, [{ topic: 'profile', entityId: avatarOwner.id, op: 'upsert' }]);
  }
  async function clearAvatar() {
    await settings.profile();
    const changeSeq = deps.db.write((tx) => replace(tx, null));
    return { value: await settings.profile(), changeSeq };
  }
  const profile: ContextService<'profile'> = {
    async setAvatar({ uploadId }, { principal }) {
      if (principal !== 'local-desktop') throw new KodaError('rpc.forbidden');
      await settings.profile();
      const receipt = claims.inspect(principal, uploadId);
      if (!receipt.mime.startsWith('image/')) throw new KodaError('profile.avatar_invalid');
      const bytes = await readBlob(deps, receipt.blobId);
      const png = await deps.media.image(bytes, 'avatar').catch(() => {
        throw new KodaError('profile.avatar_invalid');
      });
      const hold = deps.quota.reserveWorkspace(png.data.byteLength, 'upload');
      try {
        let changeSeq = 0;
        await deps.blobs.put(png.data, avatarOwner, {
          mime: 'image/png',
          bind(tx, id) {
            if (claims.inspect(principal, uploadId).blobId !== receipt.blobId)
              throw new KodaError('upload.not_found');
            discardReceipt(deps, tx, uploadId);
            changeSeq = replace(tx, id);
          },
        });
        return { value: await settings.profile(), changeSeq };
      } finally {
        hold.release();
      }
    },
  };
  return { profile, clearAvatar };
}
