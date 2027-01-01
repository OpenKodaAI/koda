import { describe, expect, it } from 'vitest';
import { hash, manifest, reviewFile, validatePaths } from './files';
import { validateArchiveEntries } from '../storage';

const plain = Buffer.from('read it');
describe('skill support files', () => {
  it('classifies scripts from the path, content and mode regardless of metadata', () => {
    for (const item of [
      { name: 'scripts/guide.txt', bytes: plain, mode: 0 },
      { name: 'thing.PS1', bytes: plain, mode: 0 },
      { name: 'helper.txt', bytes: Buffer.from('#!/bin/sh'), mode: 0 },
      { name: 'file', bytes: plain, mode: 0o100755 },
    ])
      expect(manifest(item).script).toBe(true);
    expect(manifest({ name: 'docs/explanation.md', bytes: plain, mode: 0o644 }).script).toBe(false);
  });
  it('requires paths under the skill root, without reserved manifest names or aliases', () => {
    for (const names of [
      ['Skill.md'],
      ['../a'],
      ['references/one', 'References/One'],
      ['A', 'a/b'],
      ['NUL'],
    ]) {
      expect(() =>
        validatePaths(
          validateArchiveEntries,
          names.map((path) => ({ path, sizeBytes: 2 })),
        ),
      ).toThrow();
    }
  });
  it('describes binary data by size and digest and preserves the complete text of non-scripts', () => {
    const bytes = Buffer.from([0, 255, 100]);
    const binary = reviewFile({ name: 'a.png', bytes, mode: 0 });
    expect(binary).toMatchObject({
      name: 'a.png',
      sha256: hash(bytes),
      sizeBytes: 3,
      script: false,
    });
    expect(binary).not.toHaveProperty('text');
    expect(reviewFile({ name: 'a.md', bytes: plain, mode: 0 }).text).toBe('read it');
  });
});
