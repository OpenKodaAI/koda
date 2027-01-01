import { afterEach, expect, it } from 'vitest';
import { usageHarness, type UsageHarness } from '../testing';
import { addDays } from './range';
import { reportsHarness } from './testing';

/** Run with KODA_USAGE_BENCH=local. L21 §8: `reports.usage('90d')` over 60,000 hourly rows and a year of history around them. */

const NOW = Date.UTC(2026, 8, 30, 12);
const RUNS = 20;

let h: (UsageHarness & ReturnType<typeof reportsHarness>) | undefined;
afterEach(async () => {
  await h?.readers.close();
  h?.close();
});

it.runIf(process.env['KODA_USAGE_BENCH'] === 'local')(
  'answers ninety busy days within its budget',
  { timeout: 60_000 },
  async () => {
    const ledger = usageHarness({ start: NOW, timezone: 'UTC' });
    h = { ...ledger, ...reportsHarness(ledger, 'UTC') };
    const insert = ledger.db.conn.prepare(
      `insert into usage_hourly (local_bucket, local_weekday, provider_id, provider_brand,
       provider_label, model_id, model_label, agent_id, project_id, source, purpose, "rows", requests,
       input_tokens, output_tokens, tokens_total, billed_micro)
     values (?, ?, ?, 'openai', 'Work', ?, 'GPT', ?, ?, 'api', ?, 16, 16, 9000, 1000, 10000, 420)`,
    );
    ledger.db.write(() => {
      // 28 rows an hour: 60,480 in the range, and as many in the ninety days before it.
      for (let day = 0; day < 180; day++) {
        const date = addDays('2026-09-30', -day);
        const weekday = (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
        for (let hour = 0; hour < 24; hour++)
          for (let row = 0; row < 28; row++) {
            const provider = `prv_01JT0000000000000000000PB${row % 4}`;
            insert.run(
              `${date}T${String(hour).padStart(2, '0')}`,
              weekday,
              provider,
              `${provider}:m${row % 7}`,
              `agt_01JT0000000000000000000AB${row % 9}`,
              row % 3 ? `rep_${row % 5}` : '',
              row % 2 ? 'chat' : 'title',
            );
          }
      }
    });
    await h.reports.usage({ range: '90d' });
    const samples: number[] = [];
    for (let run = 0; run < RUNS; run++) {
      const start = performance.now();
      const { totals } = await h.reports.usage({ range: '90d' });
      samples.push(performance.now() - start);
      expect(totals.requests).toBe(60_480 * 16);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.ceil(0.95 * RUNS) - 1] ?? Infinity;
    console.warn(
      `[usage] report of 90 days: median ${samples[RUNS / 2]?.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms`,
    );
    expect(p95).toBeLessThan(300);
  },
);
