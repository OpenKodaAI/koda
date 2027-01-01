import { sample as timings } from '../../../../test/fixtures/timing';
import { expect, it } from 'vitest';
import { TOOL_CLASSES } from '@koda/contracts/entities/tool';
import { createKernelMeta } from '../../db';
import { KodaError } from '../../kernel';
import { createRedactor, createSecrets, liveCoveredEntries, redactingLogger } from '../../secrets';
import { migratedTestDb } from '../../db/testing';
import { sessionTools } from '../meta/deferred';
import { toolSearchTool } from '../meta/tool-search';
import { discoveryFixture } from '../testing/dynamic';
import { toolHarness } from '../testing/harness';
import { testSpecs } from '../testing/specs';
import { wrapUntrusted } from '../envelope/envelope';

const measure = it.runIf(process.env['KODA_TOOL_SEARCH_PERF'] === '1');
async function sample<T>(label: string, call: () => T | Promise<T>, verify: (value: T) => void) {
  let value: T;
  const metrics = await timings(
    40,
    async () => {
      value = await call();
    },
    async () => verify(value),
  );
  console.warn(label, metrics);
}

function setup(size: number, dynamic: boolean) {
  const t = migratedTestDb();
  const discovery = discoveryFixture(t);
  const h = toolHarness(t, dynamic ? { dynamic: discovery.source } : {});
  const deps = {
    db: t.db,
    registry: h.registry,
    settings: h.settings,
    log: h.session.log,
    clock: t.clock,
  };
  const echo = testSpecs().echo;
  h.registry.register(toolSearchTool(deps));
  t.db.conn.transaction(() => {
    for (let i = 0; i < size; i++) {
      const name = 'record_' + String(i).padStart(5, '0');
      const description = 'Search café records for project ' + i;
      if (dynamic)
        discovery.add(name, {
          description: wrapUntrusted(description, {
            id: '123456789abcdef0',
            source: name,
            origin: null,
          }),
          tokenEstimate: 100,
        });
      else h.registry.register({ ...echo, name, description, deferred: true });
    }
  })();
  h.registry.sync();
  const ctx = {
    runId: h.runId,
    sessionId: h.sessionId,
    agentId: h.agentId,
    tainted: false,
    visible: TOOL_CLASSES,
    contextWindow: null,
  };
  return { t, h, deps, ctx };
}

async function searches({ t, h, ctx }: ReturnType<typeof setup>, label: string) {
  const signal = new AbortController().signal;
  const clear = t.db.conn.prepare('delete from session_tools where session_id=?');
  for (const query of ['04999', 'cafe']) {
    await sample(
      label + ' search ' + query,
      () => h.pipeline.run(h.call('tool_search', { query }), signal),
      (result) => {
        expect(result.status).toBe('done');
        expect(result.modelResult).toContain(query === 'cafe' ? 'record_00000' : 'record_04999');
        clear.run(ctx.sessionId);
      },
    );
  }
}

for (const dynamic of [false, true]) {
  const label = dynamic ? 'dynamic' : 'native';
  measure('L15 §8 lists 500 ' + label + ' tools in a session', async () => {
    const { t, h, deps, ctx } = setup(500, dynamic);
    try {
      await sample(
        label + ' discover',
        () => h.registry.discover(ctx),
        (rows) => expect(rows).toHaveLength(501),
      );
      await sample(
        label + ' model',
        () => h.registry.modelDefinitions(ctx),
        (rows) => expect(rows).toHaveLength(1),
      );
      await sample(
        label + ' session',
        () => sessionTools(deps, ctx),
        (result) => expect(result.deferred[0]?.count).toBe(500),
      );
    } finally {
      t.close();
    }
  });
  measure('L08 AC 16 searches 5000 ' + label + ' tools', async () => {
    const fixture = setup(5000, dynamic);
    const { t, h, ctx } = fixture;
    try {
      await searches(fixture, label);
      await sample(
        label + ' discover 5000',
        () => h.registry.discover(ctx),
        (rows) => expect(rows).toHaveLength(5001),
      );
    } finally {
      t.close();
    }
  });
}

for (const count of [500, 5000]) {
  const title = count === 500 ? 'L15 §8 lists 500' : 'L08 AC 16 searches 5000';
  measure(title + ' dynamic tools with read-time MAC verification', async () => {
    const fixture = setup(count, true);
    const { t, h, deps, ctx } = fixture;
    const redactor = createRedactor();
    const meta = createKernelMeta({ db: t.db, clock: t.clock });
    for (const key of ['instance.id', 'data.epoch']) {
      t.db.conn
        .prepare('insert or replace into kernel_meta(key,value,updated_at) values(?,?,0)')
        .run(key, JSON.stringify(t.ids.next('vk')));
    }
    const secrets = createSecrets({
      db: t.db,
      feed: t.feed,
      events: h.events,
      meta,
      clock: t.clock,
      ids: t.ids,
      logger: redactingLogger(t.logger, redactor),
      bridge: { call: () => Promise.reject(new KodaError('core.no_host')) },
      keyWrapper: undefined,
      dataDir: t.dir,
      homeDir: () => Promise.resolve(t.dir),
      platform: process.platform,
      redactor,
      scryptCost: { N: 2 ** 10, r: 8, p: 1 },
    });
    try {
      for (const entry of liveCoveredEntries(process.platform)) secrets.coveredRows.register(entry);
      await secrets.rowMac.start();
      await secrets.vault.ready();
      await secrets.vault.setup(
        { method: 'passphrase', passphrase: t.ids.next('vk') },
        'local-desktop',
      );
      expect(await secrets.rowMac.load()).toBe('verified');
      const reader = secrets.rowMac.reader;
      h.covered.covered.checkMissing = () => {
        reader.missing('tool_definitions');
      };
      const permission = (result: ReturnType<typeof reader.effective>) => {
        if (!result) return null;
        return {
          classesOverride:
            typeof result.classes_override === 'string' ? result.classes_override : null,
          enabled: result.enabled === 1 ? 1 : 0,
        };
      };
      h.covered.covered.effective = (row) =>
        permission(reader.effective('tool_definitions', { ...row }));
      const batch = reader.effectiveMany;
      if (!batch) throw new Error('Covered batch reader unavailable');
      h.covered.covered.effectiveMany = (rows) => batch('tool_definitions', rows).map(permission);
      if (count === 5000) await searches(fixture, 'signed');
      else {
        await sample(
          'signed discover',
          () => h.registry.discover(ctx),
          (rows) => expect(rows).toHaveLength(501),
        );
        await sample(
          'signed session',
          () => sessionTools(deps, ctx),
          (result) => expect(result.deferred[0]?.count).toBe(500),
        );
      }
      expect(reader.grantsApply()).toBe(true);
    } finally {
      secrets.close();
      t.close();
    }
  });
}
