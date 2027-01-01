import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { tempDir } from '../../../src/core/kernel/testing';
import { readWorkflow } from '../../fixtures/release/workflow';

/** The step of `integrations.yml` as its runner starts it, with a check and a `gh` that are scripts. */
const [step] = (readWorkflow('integrations.yml').jobs['check']?.steps ?? []).slice(-1);
const TITLE = 'Integration catalogue public check failed';
let temp: ReturnType<typeof tempDir>;
beforeEach(() => {
  temp = tempDir('koda-weekly-');
});
afterEach(() => temp.cleanup());

function run(code: number, issue: string | undefined, open = '') {
  const program = (name: string, text: string) => {
    writeFileSync(join(temp.path, name), `#!/bin/bash\n${text}\n`);
    chmodSync(join(temp.path, name), 0o755);
  };
  writeFileSync(join(temp.path, 'answer.json'), JSON.stringify({ issue }));
  program('node', `cat answer.json; exit ${code.toString()}`);
  program('gh', `printf '%s\\n' "$*" >>asked; [ "$2" != list ] || echo ${open}`);
  const { status } = spawnSync('bash', ['-eo', 'pipefail', '-c', step?.run ?? 'exit 9'], {
    cwd: temp.path,
    env: { PATH: `${temp.path}${delimiter}${process.env['PATH'] ?? ''}` },
  });
  const asked = join(temp.path, 'asked');
  return { status, asked: existsSync(asked) ? readFileSync(asked, 'utf8').trim().split('\n') : [] };
}

it.skipIf(process.platform === 'win32')(
  'L16 AC 14: a difference opens one issue, and says more in it while it is open',
  () => {
    const text = `${TITLE}\n\n- clickup`;
    expect(run(1, text)).toMatchObject({
      status: 0,
      asked: [/^issue list/, `issue create --title ${TITLE} --body-file issue.md`].map((line) =>
        typeof line === 'string' ? line : (expect.stringMatching(line) as unknown),
      ),
    });
    expect(run(1, text, '12').asked.at(-1)).toBe('issue comment 12 --body-file issue.md');
  },
);

it.skipIf(process.platform === 'win32')(
  'L16 AC 14: no difference opens none, and a check that did not work fails the run',
  () => {
    expect(run(0, undefined)).toEqual({ status: 0, asked: [] });
    expect(run(2, undefined)).toEqual({ status: 2, asked: [] });
    expect(run(1, undefined)).toMatchObject({ status: 1, asked: [] });
  },
);
