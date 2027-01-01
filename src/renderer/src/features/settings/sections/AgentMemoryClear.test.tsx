import { fireEvent, screen, waitFor } from '@testing-library/react';
import { it, expect } from 'vitest';
import { wrapClient } from '@/services/data/test-harness';
import { PrivacySection } from './PrivacySection';
import { setupSection } from './settings-test';
import type { OutputOf } from '@/services';

type Target = OutputOf<'agents.list'>['items'][number];
it('L11 AC 13 clears only individually confirmed agents across pages and retries only failures', async () => {
  const rows: Target[] = [];
  const submitted: string[] = [];
  let failures = 0;
  const h = await setupSection({
    client: (core) =>
      wrapClient(core.client, (path, call) => {
        if (path === 'agents.list')
          return async (input) => {
            const { state, cursor } = input as { state?: string; cursor?: string };
            if (!state) return call(input);
            if (state === 'archived')
              return { items: rows.slice(2, 3).map((row) => ({ ...row, state: 'archived' })) };
            return cursor
              ? { items: rows.slice(1, 2) }
              : { items: rows.slice(0, 1), nextCursor: 'second' };
          };
        if (path === 'memory.clear')
          return async (input) => {
            const { agentId } = input as { agentId: string };
            submitted.push(agentId);
            if (agentId === rows[1]?.id && !failures++)
              throw {
                data: {
                  code: 'agent.confirm_mismatch',
                  message: { key: 'agent.confirm_mismatch' },
                  retryable: false,
                },
              };
            return call(input);
          };
        return call;
      }),
  });
  rows.push(...(await h.core.client.agents.list({})).items.slice(0, 3));
  expect(rows).toHaveLength(3);
  const note = { kind: 'fact' as const, title: 'Office', content: 'Monday' };
  for (const row of rows)
    await h.client.memory.create({ ...note, agentId: row.id, scope: 'agent' });
  await h.client.memory.create({ ...note, scope: 'workspace' });
  h.show(<PrivacySection />);
  fireEvent.click(await screen.findByRole('button', { name: 'Clear memory' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'All agents' }));
  const confirm = screen.getByRole('button', { name: 'Clear selected memories' });
  for (const { name } of rows) {
    expect(confirm).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Type ' + name + ' to confirm'), {
      target: { value: name },
    });
  }
  expect(submitted).toEqual([]);
  fireEvent.click(confirm);
  fireEvent.click(await screen.findByRole('button', { name: 'Retry failed agents' }));
  await screen.findByText(/3 succeeded · 0 failed · 3 memories cleared/);
  expect(submitted).toEqual([...rows.map((row) => row.id), rows[1]?.id]);
  expect((await h.client.memory.list({ scope: 'workspace' })).items).toHaveLength(1);
  await waitFor(() =>
    expect(screen.queryByRole('button', { name: 'Retry failed agents' })).not.toBeInTheDocument(),
  );
});
it('does not start a partial clear when a page cannot be loaded', async () => {
  const h = await setupSection({
    client: (core) =>
      wrapClient(core.client, (path, call) =>
        path === 'agents.list'
          ? async (input) => {
              if ((input as { state?: string }).state === 'archived') throw new Error('failed');
              return call(input);
            }
          : call,
      ),
  });
  h.show(<PrivacySection />);
  fireEvent.click(await screen.findByRole('button', { name: 'Clear memory' }));
  await screen.findByRole('button', { name: 'Retry' });
  expect(screen.queryByRole('button', { name: 'Clear selected memories' })).not.toBeInTheDocument();
  expect(h.callsTo('memory.clear')).toHaveLength(0);
});
