import { describe, expect, it, vi } from 'vitest';
import { defaultRoutes, startFakeProviderServer } from '../../../../test/fake-provider-http';
import * as libraries from './libraries';
import { mirrorPair, said } from './m10-mirror-fixture';

const pair = mirrorPair(() => startFakeProviderServer([...defaultRoutes]));

describe.skipIf(process.platform === 'win32')('the end of a run on a host', () => {
  it(
    'L24b §5.27: tells the libraries of the host as well as its link',
    { timeout: 60_000 },
    async () => {
      const build = libraries.buildLibraries;
      const ended: string[][] = [];
      const spy = vi.spyOn(libraries, 'buildLibraries').mockImplementation((...parts) => {
        const made = build(...parts);
        const runs: string[] = [];
        ended.push(runs);
        const { finishRun } = made;
        made.finishRun = (id) => {
          runs.push(id);
          finishRun(id);
        };
        return made;
      });
      try {
        const h = await pair();
        await h.load([said('Done')]);
        const { runId } = await h.send(await h.talk(), 'Work');
        await h.until(() => h.run(runId)?.status).toBe('completed');
        // The desktop was built first. The run was never its own.
        expect(ended.slice(1)).toContainEqual([runId]);
      } finally {
        spy.mockRestore();
      }
    },
  );
});
