import { createHash, randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { createBoundSealer } from '../../secrets';
import { artifactAuthority } from './artifact-authority';
import { skillOwnership } from './m6-runtime-files-ownership';

it('L12 AC 16: a CLI receipt and an artifact receipt cannot authorize one another even with identical owners and digests', () => {
  let locked = false;
  const key = { id: 'vk_test', key: randomBytes(32) };
  const sealer = createBoundSealer(
    {
      activeKey: () => key,
      keyFor: (id) => (id === key.id ? key.key : undefined),
      state: () => (locked ? 'locked' : 'unlocked'),
    },
    randomBytes,
  );
  const artifacts = artifactAuthority(sealer);
  const skills = skillOwnership(sealer);
  const proof = {
    artifactId: 'shared',
    agentId: 'a',
    root: '/root',
    rootKey: '1',
    fileKey: '2',
    path: '/root/p',
    hash: 'a'.repeat(64),
  };
  const digest = createHash('sha256')
    .update(JSON.stringify(Object.values(proof)))
    .digest('hex');
  const id = proof.artifactId;
  const first = artifacts.issue(proof);
  if (!first) throw new Error('Missing artifact receipt');
  const second = skills.issue(id, digest);
  expect(artifacts.accepts(proof, first)).toBe(true);
  expect(skills.accepts(id, digest, second)).toBe(true);
  expect(artifacts.accepts(proof, second)).toBe(false);
  expect(skills.accepts(id, digest, first)).toBe(false);
  expect(skills.accepts(id, digest + 'a', second)).toBe(false);
  expect(skills.accepts(id + 'a', digest, second)).toBe(false);
  expect(skills.accepts(id, digest, second.repeat(12))).toBe(false);
  locked = true;
  expect(skills.accepts(id, digest, second)).toBe(false);
  expect(() => skills.issue(id, digest)).toThrowError(
    expect.objectContaining({ code: 'vault.locked' }),
  );
});
