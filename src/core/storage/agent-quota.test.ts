import { existsSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as z from 'zod';
import { topicMatches } from '@koda/contracts/topics';
import { FakeLanguageModel } from '../../../test/fake-model';
import { createEventStore } from '../db';
import { migratedTestDb, seedToolRun, type MigratedTestDb } from '../db/testing';
import { createDomainBus, KodaError } from '../kernel';
import { createDiskMonitor } from './disk';
import { createAgentQuota } from './agent-quota';

const LIMIT = 100 * 1024 * 1024;
let t: MigratedTestDb, agentId: string, workspaceBytes: number;
let free: number | undefined;
let quota: ReturnType<typeof createAgentQuota>;

beforeEach(() => {
  t = migratedTestDb();
  agentId = seedToolRun(t).agentId;
  workspaceBytes = 0;
  free = undefined;
  quota = createAgentQuota({
    disk: createDiskMonitor({ dataDir: t.dir, freeDiskBytes: () => free }),
    ...t,
    events: createEventStore(t),
    domainBus: createDomainBus(),
    workspaceLimit: () => LIMIT * 10,
    workspaceBytes: () => workspaceBytes,
  });
  limit(LIMIT);
});
afterEach(() => t.close());

function limit(next: number | null) {
  t.db.write((tx) => {
    tx.conn.prepare('update agents set storage_limit_bytes=? where id=?').run(next, agentId);
    quota.onLimitChanged(tx, agentId);
  });
}

function measure(artifacts: number) {
  t.db.write((tx) => quota.measured(tx, agentId, { artifacts, knowledge: 0, memory: 0, cache: 0 }));
}

function events() {
  return t.db.conn
    .prepare(
      "select json_extract(payload,'$.from') as previous,json_extract(payload,'$.to') as next from events where name='agent.storage_status_changed' order by seq",
    )
    .all();
}

describe('agent usage projection', () => {
  it('hides unmeasured counters and defers reservations until the first measurement', () => {
    expect(quota.summary(agentId)).toEqual({ status: null, usedBytes: null });
    expect(() => quota.reserve(agentId, 1)).toThrowError(
      expect.objectContaining({ code: 'db.busy' }),
    );
    measure(0);
    expect(quota.summary(agentId)).toEqual({ status: 'ok', usedBytes: 0 });
    expect(() => quota.reserve(t.ids.next('agt'), 1)).toThrowError(
      expect.objectContaining({ code: 'agent.not_found' }),
    );
  });

  it('tracks both thresholds, accepts a reduced limit and keeps bounded memory writable', () => {
    measure(0);
    const start = t.feed.head();
    t.db.write((tx) => quota.applyDelta(tx, agentId, { artifacts: LIMIT * 0.8 }));
    expect(quota.summary(agentId).status).toBe('near');
    t.db.write((tx) => quota.applyDelta(tx, agentId, { knowledge: LIMIT * 0.2 }));
    t.db.write((tx) => quota.applyDelta(tx, agentId, { memory: 20 }));
    expect(quota.summary(agentId)).toEqual({ status: 'full', usedBytes: LIMIT + 20 });
    expect(() => quota.assertQuota(agentId, 0)).not.toThrow();
    limit(null);
    expect(quota.summary(agentId).status).toBe('ok');
    limit(LIMIT);
    limit(LIMIT);
    t.db.write((tx) => quota.applyDelta(tx, agentId, { memory: -20, knowledge: -1 }));
    t.db.write((tx) => quota.applyDelta(tx, agentId, { artifacts: -LIMIT * 0.8 }));
    expect(events()).toEqual([
      { previous: 'ok', next: 'near' },
      { previous: 'near', next: 'full' },
      { previous: 'full', next: 'ok' },
      { previous: 'ok', next: 'full' },
      { previous: 'full', next: 'near' },
      { previous: 'near', next: 'ok' },
    ]);
    const feed = t.feed.read(start, 100);
    if (feed.type !== 'items') throw new Error('feed missing');
    expect(feed.items).toHaveLength(8);
    for (const row of feed.items) {
      expect(topicMatches('agents', row)).toBe(true);
      expect(topicMatches(`agent:${agentId}`, row)).toBe(true);
    }
  });

  it('rolls usage, status events and topics back with the failed owner write', () => {
    measure(0);
    const start = t.feed.head();
    expect(() =>
      t.db.write((tx) => {
        quota.applyDelta(tx, agentId, { artifacts: LIMIT });
        throw new KodaError('db.conflict');
      }),
    ).toThrowError(expect.objectContaining({ code: 'db.conflict' }));
    expect(t.feed.head()).toBe(start);
    expect(events()).toEqual([]);
    expect(quota.summary(agentId)).toEqual({ status: 'ok', usedBytes: 0 });
  });

  it('reserves concurrent growth until release without charging a failed write', () => {
    measure(LIMIT - 7);
    const first = quota.reserve(agentId, 4);
    const second = quota.reserve(agentId, 3);
    expect(() => quota.reserve(agentId, 1)).toThrowError(
      expect.objectContaining({
        code: 'storage.quota_exceeded',
        messageRef: expect.objectContaining({
          params: { agentId, usedBytes: LIMIT - 7, limitBytes: LIMIT },
        }),
      }),
    );
    second.release();
    second.release();
    expect(() => quota.reserve(agentId, 4)).toThrowError(
      expect.objectContaining({ code: 'storage.quota_exceeded' }),
    );
    t.db.write((tx) => quota.applyDelta(tx, agentId, { artifacts: 3 }));
    first.release();
    quota.reserve(agentId, 4).release();
    expect(quota.summary(agentId).usedBytes).toBe(LIMIT - 4);
  });

  it('refuses workspace staging on full or critical disk even when quota remains', () => {
    for (const value of [400, 50]) {
      free = value * 1024 * 1024;
      expect(() => quota.reserveWorkspace(1, 'upload')).toThrowError(
        expect.objectContaining({ code: 'storage.disk_full' }),
      );
      expect(() => quota.reserveWorkspace(1, 'artifact')).toThrowError(
        expect.objectContaining({ code: 'storage.disk_full' }),
      );
    }
  });

  it('does not present an undercount after a larger owner deletion or a folder change', () => {
    measure(42);
    t.db.write((tx) => quota.applyDelta(tx, agentId, { artifacts: -43 }));
    expect(quota.summary(agentId)).toEqual({ usedBytes: null, status: null });
    measure(12);
    t.db.write((tx) => quota.invalidate(tx, agentId));
    expect(quota.summary(agentId)).toEqual({ usedBytes: null, status: null });
  });

  it('shares pending workspace reservations between uploads and artifacts', () => {
    workspaceBytes = LIMIT * 10 - 8;
    const pending = quota.reserveWorkspace(8, 'upload');
    expect(() => quota.reserveWorkspace(1, 'artifact')).toThrowError(
      expect.objectContaining({ code: 'storage.workspace_full' }),
    );
    expect(() => quota.reserveWorkspace(1, 'upload')).toThrowError(
      expect.objectContaining({ code: 'upload.quota' }),
    );
    pending.release();
    quota.reserveWorkspace(8, 'artifact').release();
    expect(() => quota.reserveWorkspace(-1, 'upload')).toThrow();
  });

  it('L02 AC 16, L10 AC 15: the storage fixture returns a full-agent create_artifact error to the model and finishes', async () => {
    const existing = join(t.dir, 'existing');
    writeFileSync(existing, '');
    truncateSync(existing, LIMIT);
    measure(statSync(existing).size);
    const out = join(t.dir, 'new');
    const before = quota.read(agentId);
    const model = new FakeLanguageModel({
      turns: [
        { stream: [{ toolCall: { name: 'create_artifact', args: { content: 'abc' } } }] },
        { stream: [{ text: 'Finished without a file.' }] },
      ],
    });
    const request = await model.doGenerate({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Save a note.' }] }],
    });
    const call = request.content[0];
    if (call?.type !== 'tool-call' || call.toolName !== 'create_artifact')
      throw new Error('expected fixture call');
    const input = z.object({ content: z.string() }).parse(JSON.parse(call.input));
    let value: string;
    try {
      const bytes = Buffer.byteLength(input.content);
      const space = quota.reserve(agentId, bytes);
      try {
        writeFileSync(out, input.content);
        t.db.write((tx) => quota.applyDelta(tx, agentId, { artifacts: bytes }));
        value = 'written';
      } finally {
        space.release();
      }
    } catch (error) {
      if (!(error instanceof KodaError)) throw error;
      value = error.code;
    }
    expect(value).toBe('storage.quota_exceeded');
    const result = await model.doGenerate({
      prompt: [
        { role: 'assistant', content: [{ ...call, input }] },
        {
          role: 'tool',
          content: [
            {
              type: 'tool-result',
              toolCallId: call.toolCallId,
              toolName: call.toolName,
              output: { type: 'error-text', value },
            },
          ],
        },
      ],
    });
    expect(result.finishReason.unified).toBe('stop');
    expect(result.content).toMatchObject([{ text: 'Finished without a file.' }]);
    expect(model.calls).toHaveLength(2);
    expect(JSON.stringify(model.calls[1]?.prompt)).toContain('storage.quota_exceeded');
    expect(existsSync(out)).toBe(false);
    expect(quota.read(agentId)).toEqual(before);
    measure(LIMIT);
    expect(events()).toEqual([{ previous: 'ok', next: 'full' }]);
  });
});
