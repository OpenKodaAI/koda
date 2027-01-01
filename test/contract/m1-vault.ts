import { mkdtemp, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { PASSPHRASE_MIN_CHARS } from '@koda/contracts/entities/vault';
import { makeCanary } from '../canaries';
import type { ContractBackend } from './transport';

const marker = 'contract-only-placeholder';

/** L03 §3 and AC 46. No native prompts or real credentials on either transport. */
export async function checkVault({ client, home }: ContractBackend): Promise<void> {
  const passphrase = 'correct horse battery staple';
  expect((await client.vault.unlock({ passphrase })).value.ok).toBe(true);
  await expect(client.vault.reset({ confirm: 'RESET' })).rejects.toMatchObject({
    code: 'vault.invalid_state',
  });
  // Ordinary dictionary words can already occur in earlier onboarding and settings responses.
  const weak = makeCanary().slice(1 - PASSPHRASE_MIN_CHARS);
  await expect(client.vault.setRecoveryPassphrase({ passphrase: weak })).rejects.toMatchObject({
    code: 'vault.weak_passphrase',
  });
  await expect(client.vault.rekey({ passphrase: marker })).rejects.toMatchObject({
    code: 'vault.wrong_passphrase',
  });
  await client.vault.setRecoveryPassphrase({ passphrase });
  expect((await client.vault.status({})).recoverySet).toBe(true);
  await expect(client.vault.rekey({ passphrase })).rejects.toMatchObject({
    code: 'rpc.invalid_input',
  });

  const input = {
    kind: 'generic',
    label: 'Contract temporary item',
    value: marker,
    ownerKind: 'workspace',
    ownerId: 'contract',
    idempotencyKey: '01JM0CK0000000000000000076',
  } as const;
  const first = (await client.secrets.set(input)).value;
  expect(first.hint).toBeNull();
  expect((await client.secrets.set(input)).value.ref).not.toBe(first.ref);
  const rows = await client.secrets.list({ ownerKind: 'workspace', ownerId: 'contract' });
  expect(rows.items).toHaveLength(2);
  expect(JSON.stringify(rows)).not.toContain(marker);
  const row = rows.items.find(({ id }) => first.ref === `secret://${id}`);
  if (!row) throw new Error('set must return a reference to the created item');
  const { id } = row;
  await client.secrets.set({ ...input, id, expectedRev: row.rev });
  await expect(client.secrets.set({ ...input, id, expectedRev: row.rev })).rejects.toMatchObject({
    code: 'db.conflict',
  });
  await expect(client.secrets.copy({ id })).rejects.toMatchObject({
    code: 'secret.not_revealable',
  });
  await expect(client.secrets.reveal({ id })).rejects.toMatchObject({
    code: 'secret.not_revealable',
  });
  // Only a sign-in may leave for the browser of a host.
  await expect(client.secrets.setAllowOnHosts({ id, allow: true })).rejects.toMatchObject({
    code: 'secret.kind_not_host_allowed',
  });
  const changed = await client.vault.rekey({ passphrase, dropRecovery: true });
  expect(changed.value.rewrapped).toBeGreaterThanOrEqual(2);
  expect((await client.vault.status({})).recoverySet).toBe(false);
  for (const item of rows.items) await client.secrets.delete({ id: item.id });
  await expect(client.secrets.delete({ id })).rejects.toMatchObject({ code: 'secret.not_found' });

  const path = home ? await realpath(await mkdtemp(join(home, 'contract-'))) : '/home/you/contract';
  const trusted = (await client.folders.trust({ path })).value;
  expect(trusted.configFiles).toEqual([]);
  expect((await client.folders.list({})).items).toContainEqual(
    expect.objectContaining({ path: trusted.path }),
  );
  await client.folders.untrust({ path });
  expect((await client.folders.list({})).items.some((entry) => entry.path === trusted.path)).toBe(
    false,
  );
  const audit = await client.audit.list({});
  expect(audit.items.map((item) => item.name)).toEqual(
    expect.arrayContaining([
      'secret.created',
      'secret.updated',
      'secret.deleted',
      'folder.trusted',
      'folder.untrusted',
    ]),
  );
  expect(JSON.stringify(audit)).not.toContain(marker);
  expect(JSON.stringify(audit)).not.toContain(passphrase);
}
