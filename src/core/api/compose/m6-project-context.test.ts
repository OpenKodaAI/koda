import { mkdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import { desktopFixture, turn } from './m4-fixture';
import { localCheckout } from './m6-checkout-fixture';

/** What a native run of a checkout is told about it (L07 §5.1 rows 4 and 6). */

const desktop = desktopFixture(() => startFakeProviderServer([...defaultRoutes]));

it('L07 §5.1: a run knows its checkout, its branch and the instructions of the project', async () => {
  const t = await desktop();
  const { agent } = await t.chat();
  const { root, git, worktreeId } = await localCheckout(t, 'sha1');
  const branch = (await git('branch', '--show-current')).trim();
  const { value } = await t.client.conversations.create({
    kind: 'session',
    title: 'Work',
    agentIds: [agent.id],
    worktreeId,
  });
  const file = (name: string) => join(root, name);
  /** The parts of the context that do not change while the project stays as it is. */
  async function told() {
    await t.load([turn([{ text: 'Done.' }])]);
    const { runId } = (
      await t.client.sessions.send({
        conversationId: value.id,
        text: 'Look around',
        uploadIds: [],
        delivery: 'queue',
      })
    ).value;
    await t.waitForRun(runId);
    const prompt = (await t.calls()).at(-1)?.['prompt'] as { role: string; content: unknown }[];
    return prompt
      .filter(({ role }) => role === 'system')
      .map(({ content }) => String(content))
      .join('\n');
  }

  const plain = await told();
  expect(plain).toContain(`- Working directory: ${root}\n- Branch: ${branch}\n`);
  expect(plain).not.toContain('Project instructions');

  await writeFile(file('CLAUDE.md'), 'Use spaces.');
  expect(await told()).toContain('Use spaces.');
  await writeFile(file('AGENTS.md'), 'Use tabs.');
  const both = await told();
  expect(both).toContain('Use tabs.');
  expect(both).not.toContain('Use spaces.');

  // A link could lead to any file, so what it leads to is not read.
  await mkdir(file('docs'));
  await rename(file('AGENTS.md'), file('docs/rules.md'));
  await symlink('docs/rules.md', file('AGENTS.md'));
  await rm(file('CLAUDE.md'));
  expect(await told()).not.toContain('Use tabs.');
});
