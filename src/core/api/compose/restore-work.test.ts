import { nativeDefinition } from '../../../../test/fixtures/tools/catalogue';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { KodaClient } from '@koda/contracts/rpc';
import { tempDir, testKernel } from '../../kernel/testing';
import { storageLayout } from '../../storage';
import {
  createInProcessClient,
  fakeHostBridge,
  fakeOsUser,
  openTestCore,
  testKeyWrapper,
} from '../testing';

let data: ReturnType<typeof tempDir>;
let kernel: ReturnType<typeof testKernel>;
const active = new Set<ReturnType<typeof openTestCore>>();
beforeEach(() => {
  kernel = testKernel();
  data = tempDir();
});
afterEach(() => {
  for (const t of active) t.close();
  active.clear();
  data.cleanup();
});

function open(name: string) {
  const t = openTestCore({}, join(data.path, name), {
    ports: {
      clock: kernel.clock,
      ids: kernel.ids,
      osUser: fakeOsUser({ homeDir: data.path }),
      hostBridge: fakeHostBridge({ 'os.confirm': () => ({ confirmed: true }) }),
      keyWrapper: testKeyWrapper({ backend: 'basic_text', asyncAvailable: false }),
    },
    storage: {
      paths: { redeem: () => ({ path: join(data.path, 'archive.zip'), kind: 'file' }) },
      restart: { request: () => undefined },
    },
  });
  active.add(t);
  return {
    client: createInProcessClient(t.core),
    conn: t.core.db.conn,
    close() {
      if (active.delete(t)) t.close();
    },
  };
}

async function finish(client: KodaClient, jobId: string) {
  kernel.clock.advance(0);
  let status = '';
  for await (const frame of await client.jobs.watch({ jobId })) {
    if (frame.type === 'snapshot') status = frame.value.status;
  }
  expect(status).toBe('done');
}

function fixture(conn: Database.Database) {
  conn.exec(`
    insert into agents (id, name, name_key, role, mascot_seed, mascot_shape, mascot_hue,
       output_dir, sort_key, created_at, updated_at,perm_send,perm_audience,external_memory)
       values ('agt_01J00000000000000000000001','Writer','writer','Writer','s','bean','fog','',1,0,0,1,'anyone','pinned');
    insert into conversations (id,kind,title,created_at,updated_at) values ('cnv_01J00000000000000000000002','dm','Writer',0,0);
    insert into sessions(id,conversation_id,opened_reason,seed,created_at)
       values ('ses_01J00000000000000000000003','cnv_01J00000000000000000000002','new','empty',0);
    insert into runs (id,session_id,conversation_id,agent_id,status,trigger,initiating_principal,
       queue_ord,runtime,model_id,provider_connection_id,effort,permission_mode,root_run_id,queued_at,updated_at)
       values ('run_01J00000000000000000000004','ses_01J00000000000000000000003','cnv_01J00000000000000000000002','agt_01J00000000000000000000001','running','user','local-desktop',1,'native','m','p','medium','ask','run_01J00000000000000000000004',0,0),
              ('run_01J00000000000000000000005','ses_01J00000000000000000000003','cnv_01J00000000000000000000002','agt_01J00000000000000000000001','queued','user','local-desktop',2,'native','m','p','medium','ask','run_01J00000000000000000000005',0,0);
    insert into steps (id,run_id,session_id,ord,kind,status,created_at)
       values ('stp_01J00000000000000000000006','run_01J00000000000000000000004','ses_01J00000000000000000000003',0,'tool','pending',0);
    insert into tool_calls (step_id,run_id,session_id,agent_id,tool_name,args_json,args_digest,classes,view_kind,requested_at)
       values ('stp_01J00000000000000000000006','run_01J00000000000000000000004','ses_01J00000000000000000000003','agt_01J00000000000000000000001','request_input','{}',printf('%064x',0),'[]','input',0);
    insert into agent_inputs (id,step_id,run_id) values ('frm_01J00000000000000000000007','stp_01J00000000000000000000006','run_01J00000000000000000000004');
    insert into secure_forms (id,origin,purpose_key,fields,expires_at,created_at,run_id)
       values ('sfm_01J00000000000000000000008','agent','fixture','[]',9999999999999,0,'run_01J00000000000000000000004');
    insert into approvals (id,kind,blocking,run_id,reason_codes,details,options,requested_at)
       values ('apr_01J00000000000000000000009','tool',1,'run_01J00000000000000000000004','[]','[]','["allow-once"]',0);
    insert into guardrail_rules (id,effect,matcher,tool_name,status,source,created_by,created_at)
       values ('rul_01J00000000000000000000010','ask','{"kind":"tool"}','read_file','active','settings','local-desktop',0);
    insert into budgets (id,scope,agent_id,limit_micro_usd,basis,created_at,updated_at)
       values ('bud_01J00000000000000000000011','agent-day','agt_01J00000000000000000000001',1000000,'billable',0,0);
    insert into unsandboxed_targets (target_key,allow_unsandboxed,ack_at,ack_source)
       values ('local',1,5,'guardrails');
    insert or replace into settings(key,value,updated_at,updated_by)
       values ('guardrails.denylistExtra','[]',0,'local-desktop');
    update tool_definitions set classes_override = '[]' where name='shell';
    update tool_definitions set classes_override = '["read","send"]',enabled=0 where name='read_file';
    insert into sandbox_commands (id, run_id, roots, started_at, approval_id, scan_complete)
       values ('old','run_01J00000000000000000000004','[]',0,'apr_01J00000000000000000000009',1);
    insert into sandbox_instruction_files (command_id,path,identity,fingerprint)
       values ('old','prior-file','prior-identity','prior-version');
  `);
  conn
    .prepare(
      "insert into sandbox_commands (id, run_id, roots, started_at) values ('pending','run_01J00000000000000000000004',?,0)",
    )
    .run(JSON.stringify([join(data.path, 'foreign')]));
}

async function replace(source: 'import' | 'restore') {
  const from = open('source');
  await expect
    .poll(() =>
      from.conn
        .prepare("select value from kernel_meta where key='guardrail.legacySealDone'")
        .pluck()
        .get(),
    )
    .toBe('true');
  // The archive's own process must not sign or repair the raw fixture before the export.
  expect((await from.client.vault.status({})).state).toBe('unavailable');
  fixture(from.conn);
  const disabled = (db: Database.Database) =>
    db
      .prepare("select classes_override,enabled from tool_definitions where name='read_file'")
      .get();
  const restriction = { classes_override: '["read","send"]', enabled: 0 };
  expect(disabled(from.conn), 'source').toEqual(restriction);
  const to = open('target');
  if (source === 'restore') {
    from.close();
    const { manual } = storageLayout(join(data.path, 'target'));
    mkdirSync(manual, { recursive: true });
    copyFileSync(
      storageLayout(join(data.path, 'source')).db,
      join(manual, 'manual-20250101T000000000Z.db'),
    );
    const { items } = await to.client.storage.listBackups({});
    const backup = items.find((row) => row.kind === 'manual');
    if (!backup) throw new Error('missing backup');
    await to.client.storage.restore({ backupId: backup.id, confirm: 'restore' });
  } else {
    const job = await from.client.storage.export({
      destination: 'a'.repeat(22),
      includeWorkspaceFiles: false,
    });
    await finish(from.client, job.value.jobId);
    expect(disabled(from.conn), 'source after export').toEqual(restriction);
    from.close();
    const checked = await to.client.storage.inspectImport({ archive: 'b'.repeat(22) });
    const imported = await to.client.storage.import({
      archiveId: checked.value.archiveId,
      confirm: 'replace',
    });
    await finish(to.client, imported.value.jobId);
  }
  const staged = new Database(storageLayout(join(data.path, 'target')).next, { readonly: true });
  try {
    expect(disabled(staged), 'staged').toEqual(restriction);
  } finally {
    staged.close();
  }
  to.close();
  const { client, conn } = open('target');
  return {
    client,
    row: (query: string) => conn.prepare(query).get(),
    value: (query: string) => conn.prepare(query).pluck().get(),
    rows: (query: string) => conn.prepare(query).all(),
  };
}

describe('foreign replacements', { timeout: 60_000 }, () => {
  it.each(['import', 'restore'] as const)(
    'L02 AC 27: %s cancels requests and reports stopped live work before recovery',
    async (source) => {
      const { client, row, value, rows } = await replace(source);
      expect(rows('select status,error_code from runs order by id')).toEqual([
        { status: 'cancelled', error_code: 'data.replaced' },
        { status: 'cancelled', error_code: 'data.replaced' },
      ]);
      expect(
        row(
          "select state,resolution_reason from approvals where id='apr_01J00000000000000000000009'",
        ),
      ).toEqual({
        state: 'cancelled',
        resolution_reason: 'run_stopped',
      });
      expect(value('select state from agent_inputs')).toBe('cancelled');
      if (source === 'restore') expect(value('select state from secure_forms')).toBe('cancelled');
      else expect(rows('select * from secure_forms')).toEqual([]);
      expect(row('select perm_send,perm_audience,external_memory,perm_mac from agents')).toEqual({
        perm_send: 0,
        perm_audience: 'only-me',
        external_memory: 'off',
        perm_mac: 'unsigned',
      });
      expect(value("select count(*) from session_events where type='tool.cancelled'")).toBe(0);
      expect(row('select status,error_code from tool_calls')).toEqual({
        status: 'cancelled',
        error_code: 'data.replaced',
      });
      const report = await client.storage.lastImportReport({});
      expect(report?.source).toBe(source);
      const ids = report?.disabled.map((row) => row.id);
      expect(ids).toEqual(
        expect.arrayContaining([
          'run_01J00000000000000000000004',
          'run_01J00000000000000000000005',
          'apr_01J00000000000000000000009',
          'agt_01J00000000000000000000001',
          'frm_01J00000000000000000000007',
        ]),
      );
      if (source === 'restore') expect(ids).toContain('sfm_01J00000000000000000000008');
      expect(value("select count(*) from session_events where type='run.state_changed'")).toBe(2);
    },
  );

  it.each(['import', 'restore'] as const)(
    'L02 AC 33: %s drops empty native overrides without releasing genuine restrictions',
    async (source) => {
      const { client, row, value, rows } = await replace(source);
      expect(value("select classes_override from tool_definitions where name='shell'")).toBeNull();
      expect(
        row("select classes_override,enabled from tool_definitions where name='read_file'"),
      ).toEqual({ classes_override: '["read","send"]', enabled: 0 });
      expect(rows('select * from unsandboxed_targets')).toEqual([]);
      expect(value("select value from settings where key='guardrails.denylistExtra'")).toBe('[]');
      await client.vault.setup({ method: 'passphrase', passphrase: 'archive fixture phrase' });
      await expect.poll(() => value('select perm_mac from agents')).toMatch(/^vk_/);
      expect(rows('select id,mac from guardrail_rules')).toEqual([
        { id: 'rul_01J00000000000000000000010', mac: expect.stringMatching(/^vk_/) },
      ]);
      expect(value('select limit_micro_usd from budgets where agent_id is not null')).toBe(1000000);
      expect((await nativeDefinition(client, 'shell'))?.effectiveClasses).toContain('execute');
      expect((await client.guardrails.state({})).integrity).toEqual({
        anchorUnconfirmed: null,
        reviewPending: false,
        resets: [],
      });
      expect(
        rows(
          "select name from events where name in ('row_mac.invalid','guardrails.integrity_failed')",
        ),
      ).toEqual([]);
    },
  );

  it.each(['import', 'restore'] as const)(
    'L02 AC 27: %s cannot resume foreign command scans or reuse their grants',
    async (source) => {
      const { row, value } = await replace(source);
      expect(row("select roots,scan_complete from sandbox_commands where id='pending'")).toEqual({
        roots: '[]',
        scan_complete: 1,
      });
      expect(value("select approval_id from sandbox_commands where id='old'")).toBeNull();
      expect(value('select fingerprint from sandbox_instruction_files')).toBe('prior-version');
    },
  );
});
