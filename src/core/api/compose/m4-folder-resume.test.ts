import { writeFile } from 'node:fs/promises';
import { describe, it, expect } from 'vitest';
import { pdf } from '../../../../test/fixtures/scanned-pdf';
import { startVisionProvider } from '../../../../test/fixtures/knowledge-provider';
import { desktopFixture } from './m4-fixture';
import { paidFolder, settled, embeddingDesktop, ocrLedger } from './m4-knowledge-fixture';

describe('L13 §5.3: resuming a folder sync', { timeout: 90_000 }, () => {
  it('AC 4, 5, 20: resume embeds the quoted changes without repeating OCR after reboot', async () => {
    const sent: string[] = [];
    let scans = 0;
    const { t } = await embeddingDesktop(
      (texts) => {
        for (const text of texts) sent.push(text.split('\n')[0]!);
      },
      (req) => {
        if (req.path.endsWith('/chat/completions')) scans++;
        return undefined;
      },
    );
    const { id, note, enable } = await paidFolder(t, pdf(2, 1));
    await enable();
    expect(await settled(t, id)).toMatchObject({ status: 'indexed', syncing: false });
    expect(ocrLedger(t)).toHaveLength(1);
    sent.length = 0;

    // Distinct headings keep all 1,700 passages uncached, above the real confirmation threshold.
    const passages = Array.from(
      { length: 1700 },
      (_, n) => `# Section ${n}\n${' apple'.repeat(595)}`,
    );
    await writeFile(note, passages.join('\n\n'));
    await t.client.knowledge.syncNow({ id });
    const { paused } = await settled(t, id);
    expect(paused).toMatchObject({ purpose: 'embedding', reason: 'confirm' });
    expect(paused?.tokens).toBeGreaterThan(1_000_000);
    expect(sent).toHaveLength(0);
    expect(ocrLedger(t)).toHaveLength(1);
    const selected = (await t.client.memory.embeddingStatus({})).active;
    expect(selected).toBeTruthy();
    await t.restart('restore', { locked: true });
    await expect(
      t.other.knowledge.resume({ id, confirmEstimate: true, estimateId: paused?.estimateId }),
    ).rejects.toMatchObject({ code: 'vault.locked' });
    expect((await t.client.knowledge.get({ id })).paused).toEqual(paused);
    expect(sent).toHaveLength(0);
    await t.unlock();
    expect((await t.client.memory.embeddingStatus({})).active?.id === selected?.id).toBe(true);
    await t.client.knowledge.resume({ id, confirmEstimate: true, estimateId: paused?.estimateId });
    await t.restart(true, { locked: true });
    t.clock.advance(120_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(
      t.db
        .prepare('SELECT status,attempts FROM jobs WHERE dedup_key=? ORDER BY rowid DESC LIMIT 1')
        .get('knowledge:' + id),
    ).toEqual({ status: 'queued', attempts: 0 });
    expect(sent).toHaveLength(0);
    await t.unlock();
    const result = await settled(t, id);
    expect(ocrLedger(t)).toHaveLength(1);
    expect(scans).toBe(1);
    expect(result.paused).toBeUndefined();
    expect(result).toMatchObject({ status: 'indexed', syncing: false, warnings: [] });
    expect(sent).toHaveLength(passages.length);
    expect(new Set(sent).size).toBe(passages.length);
    expect(sent.every((heading) => heading.includes('Section '))).toBe(true);
  });

  it.each(['current', 'legacy', 'scoped-job', 'expired'])(
    'recovers forced media reading only with evidence (profile %s)',
    async (format) => {
      const t = await desktopFixture(startVisionProvider)();
      const { id, enable } = await paidFolder(t, pdf(202, 201));
      await enable();
      const { paused } = await settled(t, id);
      expect(paused).toMatchObject({ reason: 'confirm', purpose: 'ocr', pages: 201 });
      if (format !== 'current') {
        // Older profiles retained only the quote and the job payload.
        t.db
          .prepare('delete from kernel_meta where key glob ? and key<>?')
          .run('knowledge-consent:' + id + ':*', 'knowledge-consent:' + id + ':offer');
      }
      if (format === 'legacy') {
        t.db
          .prepare("UPDATE jobs SET payload=json_remove(payload,'$.reader') WHERE dedup_key=?")
          .run('knowledge:' + id);
      }
      if (['current', 'expired'].includes(format)) {
        const deleted = t.db
          .prepare("delete from jobs where dedup_key=? and status='done'")
          .run('knowledge:' + id);
        expect(deleted.changes).toBeGreaterThan(0);
      }
      await t.restart();
      const current = (await t.other.knowledge.get({ id })).paused;
      expect(current?.estimateId).toMatch(/^[0-9a-f]{64}$/);
      if (format !== 'current') expect(current?.estimateId).not.toBe(paused?.estimateId);
      await t.other.knowledge.resume({
        id,
        confirmEstimate: true,
        estimateId: current?.estimateId,
      });
      expect(
        t.db
          .prepare(
            "select json_extract(payload,'$.force') from jobs where dedup_key=? and status='queued'",
          )
          .pluck()
          .get('knowledge:' + id),
      ).toBe(format === 'expired' ? 0 : 1);
      expect(
        t.db
          .prepare(
            "SELECT json_extract(payload,'$.reader') FROM jobs WHERE dedup_key=? AND status='queued'",
          )
          .pluck()
          .get('knowledge:' + id),
      ).toBe(['current', 'scoped-job'].includes(format) ? 'images' : null);
      expect(ocrLedger(t)).toHaveLength(0);
    },
  );
});
