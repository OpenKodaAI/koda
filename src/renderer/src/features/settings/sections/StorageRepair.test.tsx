import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { wrapClient } from '@/services/data/test-harness';
import { useToasts } from '@/design-system/primitives';
import { StorageRepair } from './StorageRepair';
import { setupSection } from './settings-test';

const titles = () => useToasts.getState().toasts.map(({ title }) => title);

it('L02 §9: builds every projection again and says so once the job is done', async () => {
  const h = await setupSection({});
  h.show(<StorageRepair />);
  fireEvent.click(await screen.findByRole('button', { name: 'Rebuild' }));
  await waitFor(() => expect(titles()).toContain('Lists and search rebuilt'));
  const { which } = h.callsTo('storage.rebuildProjections')[0]!.input as { which: string[] };
  // All that `ProjectionSchema` knows.
  expect([...which].sort()).toEqual([
    'agent-storage',
    'development',
    'fts',
    'inbox',
    'messages',
    'usage',
    'vectors',
  ]);
});

it('L02 §5.9: a check that found damage is no success', async () => {
  const h = await setupSection(
    {
      client: (core) =>
        wrapClient(core.client, (path, call) =>
          path === 'jobs.watch'
            ? async () =>
                (async function* () {
                  yield { type: 'snapshot', value: { status: 'dead' } };
                })()
            : call,
        ),
    },
    'pt-BR',
  );
  h.show(<StorageRepair />);
  fireEvent.click(await screen.findByRole('button', { name: 'Verificar agora' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('encontrou danos');
  expect(h.callsTo('storage.checkIntegrity')[0]!.input).toMatchObject({ full: true });
  expect(titles()).not.toContain('Nenhum dano encontrado');
});
