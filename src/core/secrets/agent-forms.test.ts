import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * L03 §5.4 step 4 (M3 integration): the vault tables are written by `core/secrets` only. An agent
 * form is opened through `AgentForms.open` and its value is bound to the requesting agent and the
 * target origin inside `secrets.submitRequested`'s transaction; no other module binds, claims or
 * deletes a secret or a Secure Form row. The behaviour itself is covered end to end by
 * `core/tools/secret/request-secret.test.ts` (L03 AC 8, L08 AC 25).
 */

const CORE = join(__dirname, '..');
const WRITE =
  /\b(insert\s+(or\s+\w+\s+)?into|update|delete\s+from|replace\s+into)\s+(secrets|secure_forms)\b/i;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('vault table ownership (L03 §5.4 step 4)', () => {
  it('no module outside core/secrets writes the secrets or secure_forms tables', () => {
    const offenders = sources(CORE)
      .map((path) => relative(CORE, path).split('\\').join('/'))
      .filter((path) => !path.startsWith('secrets/') && !path.startsWith('db/migrations/'))
      .filter((path) => path !== 'db/testing.ts')
      .filter((path) => WRITE.test(readFileSync(join(CORE, path), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
