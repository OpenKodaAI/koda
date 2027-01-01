import { KodaError } from '../../kernel';
import type { BoundSealer } from '../../secrets';
import type { SkillCli } from '../../skills';
import { boundReceipt } from './artifact-authority';

export function skillOwnership(sealer: BoundSealer): SkillCli['ownership'] {
  const receipt = boundReceipt(sealer, 'runtime-skill-v1');
  return {
    issue(skillId, digest) {
      const proof = receipt.issue(skillId, digest);
      if (!proof) throw new KodaError('vault.locked');
      return proof;
    },
    accepts: receipt.accepts,
  };
}
