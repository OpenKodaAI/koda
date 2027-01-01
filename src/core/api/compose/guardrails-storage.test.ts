import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { usageOver } from './guardrails-storage';

/** Step 8 (`storage_full`) measures the output folder (adv-m3 guardrails #15). */
describe('agent storage quota (L09 §5.2 step 8)', () => {
  let dir: ReturnType<typeof tempDir> | undefined;
  afterEach(() => dir?.cleanup());

  it('counts regular files below the folder by lstat and stops past the limit', () => {
    dir = tempDir('koda-quota-');
    mkdirSync(join(dir.path, 'a', 'b'), { recursive: true });
    writeFileSync(join(dir.path, 'a', 'one'), Buffer.alloc(600));
    writeFileSync(join(dir.path, 'a', 'b', 'two'), Buffer.alloc(600));
    expect(usageOver(dir.path, 2_000)).toBe(false);
    expect(usageOver(dir.path, 1_000)).toBe(true);
    expect(usageOver(join(dir.path, 'missing'), 0)).toBe(false);
  });
});
