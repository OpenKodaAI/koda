import { expect } from 'vitest';
import { nativeDefinitions } from '../fixtures/tools/catalogue';
import type { KodaClient } from '@koda/contracts/rpc';

/** L08 §3 through the same validating client as the UI's scripted runs. */
export async function checkTools(client: KodaClient) {
  const rows = await nativeDefinitions(client);
  const definitions = [];
  for (const row of rows) {
    const detail = await client.tools.get({ name: row.name });
    expect(detail).toMatchObject(row);
    definitions.push(detail);
  }
  const name = 'read_file';
  await expect(client.tools.setOverride({ name, classes: [] })).rejects.toMatchObject({
    code: 'tool.override_narrows_native',
  });
  await client.tools.setOverride({ name, deferred: true });
  expect((await client.tools.get({ name })).deferred).toBe(true);
  await client.tools.setOverride({ name, deferred: null });
  expect((await client.tools.get({ name })).deferred).toBe(false);

  const sessionId = 'ses_01JM3T00000000000000000001';
  const jobId = 'shj_01JM3T00000000000000000001';
  const stepId = 'stp_01JM3T00000000000000000001';
  await expect(client.tools.forSession({ sessionId })).rejects.toMatchObject({
    code: 'session.not_found',
  });
  await expect(client.toolCalls.get({ stepId })).rejects.toMatchObject({
    code: 'tool.call_not_found',
  });
  await expect(client.toolCalls.output({ stepId })).rejects.toMatchObject({
    code: 'tool.call_not_found',
  });
  expect(await client.shellJobs.list({ sessionId })).toEqual({ items: [], nextCursor: null });
  await expect(client.shellJobs.kill({ jobId })).rejects.toMatchObject({
    code: 'tool.job_not_found',
  });
  const open = async () => (await client.shellJobs.output({ jobId })).next();
  await expect(open()).rejects.toMatchObject({ code: 'tool.job_not_found' });
  return definitions;
}
