import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import type { Secrets } from '../../secrets';
import type { Storage } from '../../storage';
import type {
  AutomationSecrets,
  AutomationSettings,
  ImportedRoutines,
  PayloadStore,
  RunCost,
} from '../../work/automations';
import type { UsageReader } from '../../usage';
import { settingOf } from './setting-of';
import type { Kernel } from './types';

/** The small adapters of the automations: secrets, payloads, settings, cost and imports. */

const OWNER = 'automation';
const secretId = (ref: string) => ref.slice('secret://'.length);

export function automationSecrets(secrets: Secrets): AutomationSecrets {
  const write = async (
    automationId: string,
    principal: Parameters<AutomationSecrets['create']>[1],
    id?: string,
  ) => {
    const { value } = await secrets.api.setSecret(
      {
        ...(id === undefined ? {} : { id }),
        kind: 'webhook-secret',
        label: automationId,
        value: `whsec_${randomBytes(32).toString('base64')}`,
        ownerKind: OWNER,
        ownerId: automationId,
      },
      principal,
    );
    return value.ref;
  };
  return {
    create: (automationId, principal) => write(automationId, principal),
    async rotate(ref, automationId, principal) {
      await write(automationId, principal, secretId(ref));
    },
    read: (ref) => secrets.store.resolve(ref),
    async reveal(ref, principal) {
      return (await secrets.api.revealSecret({ id: secretId(ref) }, principal)).value.value;
    },
    health: (ref) => secrets.info.health(secretId(ref)),
    claim(tx, formId, automationId) {
      const refs = secrets.store.claimForm(tx, formId, { ownerKind: OWNER, ownerId: automationId });
      const [ref, second] = Object.values(refs);
      if (ref === undefined || second !== undefined)
        throw new KodaError('rpc.invalid_input', { detail: 'secretFormId' });
      return ref;
    },
    remove: (tx, automationId, principal) =>
      void secrets.store.deleteOwned(tx, OWNER, automationId, principal),
  };
}

export function payloadStore(blobs: Storage['blobs']): PayloadStore {
  const owner = (id: string) => ({ kind: 'automation_payload' as const, id });
  return {
    async put(automationRunId, json, bind) {
      await blobs.put(Buffer.from(json), owner(automationRunId), {
        mime: 'application/json',
        bind: (tx, blobId) => bind(tx, blobId),
      });
    },
    async read(blobId) {
      const blob = blobs.resolve(blobId);
      return blob ? readFile(blob.path, 'utf8') : null;
    },
    share: (tx, blobId, automationRunId) => blobs.addRef(tx, blobId, owner(automationRunId)),
    drop: (tx, blobId, automationRunId) => blobs.removeRef(tx, blobId, owner(automationRunId)),
  };
}

export function automationSettings(k: Pick<Kernel, 'settings'>): AutomationSettings {
  return {
    maxRunsPerHour: () => settingOf(k, 'automations.maxRunsPerHour'),
    autoPauseAfter: () => settingOf(k, 'automations.autoPauseAfter'),
    wakeToRun: () => settingOf(k, 'automations.wakeToRun'),
    unattendedSeconds: () => settingOf(k, 'guardrails.limits.unattendedWallMinutes') * 60,
  };
}

const usd = (micro: number | null) => (micro === null ? null : micro / 1_000_000);

/** Before its first model call nothing is known about a run, so nothing is claimed (L21 §5.3). */
export function automationCost(reader: UsageReader, automationRunId: string): RunCost {
  const { requests, tokens, billedMicro, equivalentMicro } =
    reader.costOfAutomationRun(automationRunId);
  if (requests === 0) return { tokens: null, billedUsd: null, equivalentUsd: null };
  return { tokens, billedUsd: usd(billedMicro), equivalentUsd: usd(equivalentMicro) };
}

const ManifestSchema = z.looseObject({ agentId: z.string(), routines: z.array(z.unknown()) });

/** The paused lists that L10 keeps of imported agents (R4120). */
export const importedRoutineLists: ImportedRoutines = {
  lists(tx) {
    const rows = tx.conn
      .prepare(
        `select i.id, i.manifest from agent_imports i join agents a
           on a.id = json_extract(i.manifest, '$.agentId') where i.state = 'committed'`,
      )
      .all() as { id: string; manifest: string }[];
    return rows.flatMap(({ id, manifest }) => {
      const parsed = ManifestSchema.safeParse(JSON.parse(manifest));
      return parsed.success ? [{ id, ...parsed.data }] : [];
    });
  },
  keep(tx, id, routines) {
    if (routines.length === 0) tx.conn.prepare('delete from agent_imports where id = ?').run(id);
    else
      tx.conn
        .prepare(
          "update agent_imports set manifest = json_set(manifest, '$.routines', json(?)) where id = ?",
        )
        .run(JSON.stringify(routines), id);
  },
};
