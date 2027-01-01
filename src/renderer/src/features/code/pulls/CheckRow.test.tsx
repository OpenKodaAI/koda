import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import { DataLayerProvider } from '@/services';
import { codePeer, examplePull as pr } from '@/services/data/code-test-peer';
import type { Harness } from '@/services/data/test-harness';
import { CheckRow } from './CheckRow';

let peer: Harness;
afterEach(() => {
  peer?.layer.dispose();
  peer?.core.dispose();
});
it.each([
  ['7', 1],
  ['check:7', 0],
  ['status:7', 0],
])('L20 §5.9 / R4077: the failed check %s offers "Fix" %d times', (id, count) => {
  peer = codePeer({});
  render(
    <MemoryRouter>
      <DataLayerProvider layer={peer.layer}>
        <CheckRow
          check={{ id, name: 'test', status: 'failure' }}
          pr={pr}
          disabled={false}
          onRerun={() => {}}
        />
      </DataLayerProvider>
    </MemoryRouter>,
  );
  expect(screen.queryAllByRole('button', { name: 'checks.fix' })).toHaveLength(count);
  expect(screen.getByRole('button', { name: 'checks.rerun' })).toBeEnabled();
});
