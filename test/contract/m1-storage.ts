import { expect } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';

export async function completed(client: KodaClient, jobId: `job_${string}`) {
  const outcomes: string[] = [];
  for await (const frame of await client.jobs.watch({ jobId })) {
    if (frame.type === 'snapshot') outcomes.push(frame.value.status);
    if (frame.type === 'end') outcomes.push(frame.reason);
  }
  expect(outcomes.slice(-2)).toEqual(['done', 'completed']);
}

/** L02 §3. These legs run in a disposable workspace with no native dialog or host grants. */
export async function checkStorage(client: KodaClient): Promise<void> {
  const stats = await client.storage.stats({});
  const summary = await client.app.storageStats({});
  expect(summary.dataDir).toBe(stats.dataDir);
  expect(summary.blobBytes).toBe(stats.blobsBytes);
  expect(await client.storage.lastImportReport({})).toBeNull();
  const before = (await client.storage.listBackups({})).items;
  const { jobId } = (await client.storage.backup({})).value;
  await completed(client, jobId);
  const after = (await client.storage.listBackups({})).items;
  const created = after.find(
    (item) => item.kind === 'manual' && !before.some((b) => b.id === item.id),
  );
  if (!created) throw new Error('the completed backup must be present in the list');
  await expect(
    client.storage.restore({ backupId: 'absent', confirm: 'restore' }),
  ).rejects.toMatchObject({
    code: 'rpc.not_found',
  });
  await expect(
    client.storage.restore({ backupId: created.id, confirm: 'restore' }),
  ).rejects.toMatchObject({
    code: 'core.no_host',
  });
  await expect(client.storage.deleteBackup({ id: created.id })).rejects.toMatchObject({
    code: 'core.no_host',
  });
  await expect(
    client.storage.wipe({ confirm: 'delete-all', alsoWorkspaceFiles: false }),
  ).rejects.toMatchObject({
    code: 'core.no_host',
  });
  await expect(
    client.storage.export({ destination: { pick: true }, includeWorkspaceFiles: false }),
  ).rejects.toMatchObject({ code: 'core.no_host' });
  const grant = 'AbCdEfGhIjKlMnOpQrSt_-';
  await expect(
    client.storage.export({ destination: grant, includeWorkspaceFiles: false }),
  ).rejects.toMatchObject({
    code: 'path.grant_invalid',
  });
  await expect(client.storage.inspectImport({ archive: grant })).rejects.toMatchObject({
    code: 'path.grant_invalid',
  });
  await expect(
    client.storage.import({ archiveId: grant, confirm: 'replace' }),
  ).rejects.toMatchObject({
    code: 'path.grant_invalid',
  });
  const [agent] = (await client.agents.list({})).items;
  if (!agent) throw new Error('Expected an agent from team setup');
  await expect(
    client.storage.importAgents({ archiveId: grant, agentIds: [agent.id] }),
  ).rejects.toMatchObject({ code: 'path.grant_invalid' });
  await completed(client, (await client.storage.checkIntegrity({ full: false })).value.jobId);
  await completed(
    client,
    (await client.storage.rebuildProjections({ which: ['fts'] })).value.jobId,
  );
  expect((await client.storage.clearCache({})).value.freedBytes).toBeGreaterThanOrEqual(0);
  await completed(client, (await client.storage.recount({})).value.jobId);
}
