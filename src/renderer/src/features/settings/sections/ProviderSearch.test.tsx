import { fireEvent, screen, waitFor } from '@testing-library/react';
import { it, expect } from 'vitest';
import { wrapClient, fixtureId } from '@/services/data/test-harness';
import { usePreferences } from '@/shared/preferences';
import { MemorySection } from './MemorySection';
import { setupSection } from './settings-test';

const offered = fixtureId('ems', 'offer');
const id = fixtureId('prv', 'connected');
const resume = 'Resume Demo · Demo text';

async function pausedSpace() {
  let current = offered;
  const attempts: unknown[] = [];
  const h = await setupSection({
    client: (core) =>
      wrapClient(core.client, (path, call) => {
        if (path === 'providers.list')
          return async () => [
            {
              id,
              name: 'Demo',
              enabled: true,
              status: 'connected',
              brand: 'openai',
              models: [],
              credentials: [],
              usage: [],
            },
          ];
        if (path === 'providers.models')
          return async () => [
            {
              id: id + ':demo',
              providerId: id,
              name: 'Demo text',
              tier: 'balanced',
              contextWindow: 8192,
              inputPricePerMTok: null,
              outputPricePerMTok: null,
              kind: 'embedding',
              slug: 'demo',
              enabled: true,
              available: true,
            },
          ];
        if (path === 'memory.embeddingStatus')
          return async () => {
            const base = await core.client.memory.embeddingStatus({});
            return {
              ...base,
              building: {
                id: current,
                kind: 'provider',
                model: 'demo',
                providerId: id,
                progress: 0.5,
                paused: { reason: 'budget', tokens: 2000, costMicro: 1_750_000 },
              },
            };
          };
        if (path === 'memory.resumeEmbedding')
          return async (input) => {
            attempts.push(input);
            return { value: null, changeSeq: 0 };
          };
        return call;
      }),
  });
  usePreferences.setState({ theme: 'light', reduceMotion: true });
  h.show(<MemorySection />);
  fireEvent.click(await screen.findByRole('button', { name: resume }));
  expect(await screen.findByRole('dialog')).toHaveTextContent('$1.75');
  return {
    attempts,
    change: () => {
      current = fixtureId('ems', 'other');
    },
  };
}

it('resumes only the paused space shown with the budget and estimate', async () => {
  const { attempts } = await pausedSpace();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and start' }));
  await waitFor(() => expect(attempts).toHaveLength(1));
  expect(attempts[0]).toMatchObject({ expectedSpaceId: offered, confirmEstimate: true });
});
it('rechecks the offered space immediately before resuming after a change in another window', async () => {
  const { attempts, change } = await pausedSpace();
  change();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm and start' }));
  await screen.findByText(/provider or indexing job changed/i);
  expect(attempts).toHaveLength(0);
});

it('returns to the resume button without charging on Escape', async () => {
  const { attempts } = await pausedSpace();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  await waitFor(() => expect(screen.getByRole('button', { name: resume })).toHaveFocus());
  expect(attempts).toHaveLength(0);
});
