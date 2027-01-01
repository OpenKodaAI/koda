import { groupJobs } from './sync-jobs';

describe('jobs grouped by kind (L22 §5.6)', () => {
  it('counts what fails and dates a kind by its oldest success', () => {
    const groups = groupJobs([
      { kind: 'forge', state: 'failing', lastSuccessAt: '2026-07-20T10:00:00.000Z' },
      { kind: 'forge', state: 'idle', lastSuccessAt: '2026-07-20T09:00:00.000Z' },
      { kind: 'knowledge', state: 'running', lastSuccessAt: null },
    ]);
    expect(groups).toEqual([
      {
        kind: 'forge',
        jobs: 2,
        failing: 1,
        state: 'failing',
        lastSuccessAt: '2026-07-20T09:00:00.000Z',
      },
      { kind: 'knowledge', jobs: 1, failing: 0, state: 'running', lastSuccessAt: null },
    ]);
  });
});
