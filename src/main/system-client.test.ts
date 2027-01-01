import { MessageChannel } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { FakeMainClock } from './fake-core.test-support';
import { createSystemClient } from './system-client';

describe("main's own client", () => {
  it('L02 AC 30: whoever follows a Core is told when it is gone, and gets the client of the next', () => {
    const seen: AbortSignal[] = [];
    const system = createSystemClient(new FakeMainClock(), (_client, signal) => seen.push(signal));
    const channels = [new MessageChannel(), new MessageChannel()];
    try {
      const [first, second] = channels.map(({ port1 }) => port1 as never);
      system.setPort(first);
      expect(seen.map(({ aborted }) => aborted)).toEqual([false]);
      system.setPort(undefined);
      expect(seen.map(({ aborted }) => aborted)).toEqual([true]);
      system.setPort(second);
      expect(seen.map(({ aborted }) => aborted)).toEqual([true, false]);
      system.setPort(undefined);
      expect(seen.map(({ aborted }) => aborted)).toEqual([true, true]);
    } finally {
      for (const { port1 } of channels) port1.close();
    }
  });
});
