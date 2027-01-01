import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { pdf } from '../../../../test/fixtures/scanned-pdf';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import { vectorTable } from '../../db';
import { desktopFixture, POLL } from './m4-fixture';
import { chunks, embeddingDesktop, paidFolder, settled } from './m4-knowledge-fixture';

describe(
  'L11 §5.9: keeping the selected space across locked desktop boots',
  { timeout: 60_000 },
  () => {
    it('defers vector search during each locked boot and rechecks the stored provider on unlock', async () => {
      let sent = 0;
      const { t, providerId } = await embeddingDesktop((texts) => {
        sent += texts.length;
      });
      const { agent } = await t.chat();
      const status = () => t.client.memory.embeddingStatus({});
      const provider = async () =>
        (await t.client.providers.list({})).find((p) => p.id === providerId)!;
      const id = (await status()).active!.id;
      const state = () =>
        t.db.prepare('SELECT state FROM embedding_spaces WHERE id=?').pluck().get(id);
      expect((await provider()).status).toBe('connected');
      const credential = (await provider()).credentials[0]!.id;
      /** What a crash does not take away. The provider answers before this. */
      const stored = () =>
        t.db
          .prepare(`SELECT count(*) FROM ${vectorTable('memory', id)}`)
          .pluck()
          .get();
      for (const crash of [false, true]) {
        await t.restart(crash, { locked: true });
        expect((await t.client.vault.status({})).state).toBe('locked');
        expect((await provider()).status).toBe('error');
        expect((await status()).mode).toBe('text-only');
        expect(state()).toBe('active');
        const before = sent;
        await t.client.memory.create({
          agentId: agent.id,
          scope: 'agent',
          kind: 'fact',
          title: 'Waypoint',
          content: 'Route via ' + (crash ? 'north' : 'south'),
        });
        t.clock.advance(10 * 60_000);
        expect((await status()).building).toBeNull();
        expect(sent).toBe(before);
        await t.unlock();
        expect((await provider()).status).toBe('connected');
        expect((await status()).active?.id).toBe(id);
        await expect.poll(stored, POLL).toBe(before + 1);
        expect(sent).toBe(before + 1);
      }
      await t.client.providers.removeCredential({ id: credential });
      expect((await provider()).status).toBe('disconnected');
      expect(state()).toBe('retired');
      expect((await status()).mode).toBe('text-only');
      await t.restart();
      expect((await status()).active).toBeNull();
      expect(sent).toBe(2);
    });

    it('keeps an explicit decision to disable vector search during a locked boot', async () => {
      let sent = 0;
      const { t } = await embeddingDesktop((texts) => {
        sent += texts.length;
      });
      await t.restart(false, { locked: true });
      await t.client.memory.setEmbeddingModel({ kind: 'none' });
      await t.unlock();
      expect(await t.client.memory.embeddingStatus({})).toMatchObject({
        mode: 'text-only',
        active: null,
        building: null,
      });
      expect(sent).toBe(0);
    });

    it('continues a local text-only sync during a locked boot', async () => {
      const t = await desktopFixture(startVisionProvider)();
      const { id, note } = await paidFolder(t, pdf(2, 1));
      const old = chunks(t, id);
      await writeFile(note, 'A local update at Eastport.');
      await t.client.knowledge.syncNow({ id });
      await t.restart(true, { locked: true });
      expect((await t.client.vault.status({})).state).toBe('locked');
      expect((await settled(t, id)).status).toBe('indexed');
      expect(chunks(t, id)).not.toEqual(old);
    });

    it('keeps an autonomous sync queued and its published index intact until unlock', async () => {
      let sent = 0;
      const { t } = await embeddingDesktop((texts) => {
        sent += texts.length;
      });
      const { id, note } = await paidFolder(t, pdf(2, 1));
      const old = chunks(t, id);
      const before = sent;
      await writeFile(note, 'Revised route to Eastport.');
      await t.client.knowledge.syncNow({ id });
      const job = () =>
        t.db
          .prepare(
            'SELECT id,status,attempts FROM jobs WHERE dedup_key=? ORDER BY rowid DESC LIMIT 1',
          )
          .get('knowledge:' + id) as { id: string; status: string; attempts: number };
      const queued = job();
      expect(queued).toMatchObject({ status: 'queued', attempts: 0 });
      await t.restart(true, { locked: true });
      for (let poll = 0; poll < 6; poll++) {
        t.clock.advance(60000);
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      const { value: backup } = await t.client.storage.backup({});
      await t.waitForJob(backup.jobId);
      expect(job()).toEqual(queued);
      expect(chunks(t, id)).toEqual(old);
      expect(sent).toBe(before);
      await t.unlock();
      await t.waitForJob(queued.id);
      expect((await settled(t, id)).status).toBe('indexed');
      expect(job()).toMatchObject({ status: 'done', attempts: 0 });
      expect(chunks(t, id)).not.toEqual(old);
      expect(sent).toBe(before + 1);
    });
  },
);
