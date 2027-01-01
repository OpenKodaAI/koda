import { expect, onTestFinished } from 'vitest';
import type { StatusSnapshotEntity } from '@koda/contracts/entities/status';
import type { KodaClient } from '@koda/contracts/rpc';
import { POLL } from './m4-fixture';

type Watch = Parameters<KodaClient['status']['watch']>[0];

/** What a window shows: every item of its stream applied to the first snapshot. */
export async function statusWindow(
  t: { client: KodaClient; clock: { advance(ms: number): void } },
  input: Partial<Watch> = {},
) {
  const controller = new AbortController();
  const frames = await t.client.status.watch(
    { clientId: 'in-process', visible: true, focused: true, ...input },
    { signal: controller.signal },
  );
  let first: StatusSnapshotEntity | undefined;
  let held: StatusSnapshotEntity | undefined;
  const done = (async () => {
    for await (const item of frames) {
      if ('full' in item) {
        held = item.full;
        first ??= item.full;
      } else if (held) held = { ...held, ...(item.patch as Partial<StatusSnapshotEntity>) };
    }
  })().catch(() => undefined);
  const close = async () => {
    controller.abort();
    await done;
  };
  onTestFinished(close);
  await expect.poll(() => held).toBeDefined();
  const now = () => held as StatusSnapshotEntity;
  return {
    now,
    first: () => first as StatusSnapshotEntity,
    close,
    /** Files, processes and the forge answer in real time. The timers of the Core do not. */
    shows: (expected: Partial<StatusSnapshotEntity>, step = 300) =>
      expect
        .poll(() => {
          t.clock.advance(step);
          return now();
        }, POLL)
        .toMatchObject(expected),
  };
}
