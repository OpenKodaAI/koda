import { createHash } from 'node:crypto';
import * as z from 'zod';
import type { ArtifactDeps, ArtifactRootProof } from '../../artifacts';
import type { BoundSealer } from '../../secrets';

const receipt = z.tuple([z.string().regex(/^vk_[A-Za-z0-9]{1,64}$/), z.base64().max(256)]);

function digest(p: ArtifactRootProof) {
  const binding = [p.artifactId, p.agentId, p.root, p.rootKey, p.fileKey, p.path, p.hash];
  return createHash('sha256').update(JSON.stringify(binding)).digest('hex');
}

export function boundReceipt(sealer: BoundSealer, purpose: string) {
  return {
    issue(owner: string, hash: string) {
      const sealed = sealer.seal(purpose, owner, hash);
      if (!sealed) return null;
      return sealed.keyId + ':' + sealed.packed.toString('base64');
    },
    accepts(owner: string, hash: string, tag: string) {
      if (typeof tag !== 'string' || tag.length > 384) return false;
      const pair = receipt.safeParse(tag.split(':'));
      if (!pair.success) return false;
      const [keyId, encoded] = pair.data;
      const packed = Buffer.from(encoded, 'base64');
      if (packed.toString('base64') !== encoded) return false;
      const result = sealer.open(purpose, owner, { keyId, packed });
      return result.kind === 'ok' && result.value === hash;
    },
  };
}

export function artifactAuthority(sealer: BoundSealer): ArtifactDeps['authority'] {
  const receipt = boundReceipt(sealer, 'artifact-location-v1');
  return {
    issue: (proof) => receipt.issue(proof.artifactId, digest(proof)),
    accepts: (proof, tag) => receipt.accepts(proof.artifactId, digest(proof), tag),
  };
}
