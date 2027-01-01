import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { createBoundSealer } from '../../secrets';
import type { ArtifactRootProof } from '../../artifacts';
import { artifactAuthority } from './artifact-authority';

const proof: ArtifactRootProof = {
  artifactId: 'one',
  agentId: 'owner',
  root: '/root',
  rootKey: 'd:1',
  fileKey: 'd:2',
  path: '/root/readme.md',
  hash: 'a'.repeat(64),
};

it('checks owner and both physical identities across restarts, lock and key loss', () => {
  let locked = false;
  let active = { id: 'vk_one', key: randomBytes(32) };
  const restart = () =>
    artifactAuthority(
      createBoundSealer(
        {
          activeKey: () => active,
          keyFor: (id) => (id === active.id ? active.key : undefined),
          state: () => (locked ? 'locked' : 'unlocked'),
        },
        randomBytes,
      ),
    );
  const value = restart().issue(proof);
  if (!value) throw new Error('missing proof');
  const verifier = restart();
  expect(verifier.accepts(proof, value)).toBe(true);
  for (const field of Object.keys(proof)) {
    expect(verifier.accepts({ ...proof, [field]: 'different' }, value), field).toBe(false);
  }
  expect(verifier.accepts({ ...proof, fileKey: null }, value)).toBe(false);
  expect(verifier.accepts(proof, value.slice(0, -5))).toBe(false);
  expect(verifier.accepts(proof, 'vk_one:AAAA')).toBe(false);
  locked = true;
  expect(verifier.issue(proof)).toBeNull();
  expect(verifier.accepts(proof, value)).toBe(false);
  locked = false;
  expect(verifier.accepts(proof, value)).toBe(true);
  active = { id: 'vk_two', key: randomBytes(32) };
  expect(verifier.accepts(proof, value)).toBe(false);
});
