import { join } from 'node:path';
import type { SkillForm } from '@koda/contracts/entities/skills';
import type { UploadRef } from '@koda/contracts/entities/uploads';
import type { ContextCaller } from '@koda/contracts/rpc/context-service';
import { createKernelMeta, createEventStore, MIGRATIONS, type Db, type ChangeFeed } from '../db';
import { createDomainBus, KodaError, seededRandom, type IdGenerator, type Logger } from '../kernel';
import { tempDir } from '../kernel/testing';
import { disabledSkillRevisions } from '../agents';
import * as archives from '../storage';
import type { SkillsDeps, SkillSession } from './ports';

export const local = { principal: 'local-desktop', clientId: 'here' } as const;
export const device: ContextCaller = {
  principal: 'device:dev_01J00000000000000000000000',
  clientId: 'phone',
};
export function form(name: string, agentId?: SkillForm['agentId']): SkillForm {
  return {
    name,
    title: 'Weekly plan',
    description: 'Plan the week for our team.',
    instructions: 'Plan it.',
    tools: [],
    files: [],
    ...(agentId ? { scope: 'agent', agentId } : { scope: 'global' }),
  };
}

interface TestDb {
  dir: string;
  db: Db;
  feed: ChangeFeed;
  ids: IdGenerator;
  logger: Logger;
  clock: SkillsDeps['clock'];
  close(): void;
}
export function fixture(t: TestDb) {
  const out = tempDir();
  const dataDir = t.dir;
  const info = {
    ...t,
    meta: createKernelMeta(t),
    events: createEventStore(t),
    domainBus: createDomainBus(),
  };
  const storage = archives.createStorage({
    ...info,
    random: seededRandom(1),
    randomToken: () => t.ids.ulid(),
    appVersion: 'test',
    dataDir,
    osTmpDir: out.path,
    migrations: MIGRATIONS,
    bridge: {
      call: async () => {
        throw new KodaError('core.no_host');
      },
    },
    restart: { request() {} },
    freeDiskBytes: () => undefined,
    settings: {
      workspaceFolder: async () => out.path,
      backupAuto: () => false,
      backupKeep: () => 1,
    },
  });
  const { ids, db } = t;
  const { blobs } = storage;
  const sessions = new Map<string, SkillSession>();
  const warnings: string[] = [];
  const taints: string[] = [];
  const pending = new Map<string, UploadRef>();
  const sources = new Set<string>();
  const grants = new Map<string, { path: string; kind: 'file' | 'directory' }>();
  const target = join(out.path, 'skills.zip');
  const deps: SkillsDeps = {
    ...info,
    dataDir,
    archives,
    blobs,
    timezone: () => t.clock.zone(),
    resourcesDirs: [],
    reviseDisabledSkills: disabledSkillRevisions(t),
    required: () => ({ granted: true, connected: true }),
    redact: (text) => text,
    verifySource(path) {
      if (sources.has(path)) throw new KodaError('guardrail.denied');
    },
    cli: {
      ownership: {
        issue: (id, digest) => id + digest,
        accepts: (id, digest, proof) => proof === id + digest,
      },
      canGenerate: () => true,
      reviewed: () => true,
      session: (_, id) => sessions.get(id),
      canUseRoot: (path) => path === out.path || path.startsWith(join(out.path, 'work')),
      taint: (tx, id) => tx.afterCommit(() => taints.push(id)),
      warn: (id) => warnings.push(id),
    },
    bridge: { call: async () => ({ path: target }) as never },
    paths: {
      redeem(token, client) {
        const item = grants.get(token);
        if (!item || client !== local.clientId) throw new KodaError('path.grant_invalid');
        grants.delete(token);
        return item;
      },
    },
    claims: {
      inspect(_, id) {
        const upload = pending.get(id);
        if (!upload) throw new KodaError('upload.expired');
        return upload;
      },
      claim(tx, p, id, owner) {
        const upload = this.inspect(p, id);
        blobs.addRef(tx, upload.blobId, owner);
        blobs.removeRef(tx, upload.blobId, { kind: 'upload', id });
        tx.afterCommit(() => pending.delete(id));
        return upload;
      },
    },
    approvals: {
      supersedeProposal(tx, id) {
        return (
          tx.conn
            .prepare(
              "update approvals set state='cancelled',resolution_reason='superseded' where id=? and state='pending' and kind='skill.write'",
            )
            .run(id).changes === 1
        );
      },
      raise(input, tx) {
        const approvalId = ids.next('apr');
        tx.conn
          .prepare(
            `insert into approvals(id,kind,blocking,run_id,agent_id,subject_ref,reason_codes,details,options,requested_at)
          select ?,?,0,id,agent_id,?,?,?,?,? from runs where id=?`,
          )
          .run(
            approvalId,
            input.kind,
            input.subjectRef ?? null,
            JSON.stringify(input.reasonCodes),
            JSON.stringify(input.details.rows),
            JSON.stringify(input.options),
            t.clock.now(),
            input.runId,
          );
        return { approvalId };
      },
    },
  };
  return {
    deps,
    db,
    out,
    storage,
    warnings,
    taints,
    sessions,
    grants,
    sources,
    target,
    async upload(name: string, text: string) {
      const uploadId = ids.next('upl');
      const blob = await blobs.put(Buffer.from(text), { kind: 'upload', id: uploadId });
      const ref = {
        name,
        uploadId,
        blobId: blob.id,
        sizeBytes: blob.sizeBytes,
        flags: {},
        mime: 'text/plain',
      };
      pending.set(uploadId, ref);
      return ref;
    },
    close() {
      storage.stop();
      out.cleanup();
      t.close();
    },
  };
}
