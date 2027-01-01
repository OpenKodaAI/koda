import { expect, it } from 'vitest';
import { setup } from './testing-compaction';

it('L07 AC 14, L07 AC 24: a shorter tail is covered through the last displaced turn before committing a summary', async () => {
  const { t, agent, key, send, compact, resize, summaries, ledger } = await setup();
  await t.client.agents.update({
    id: agent.id,
    rev: agent.rev,
    patch: { instructions: ' preserve'.repeat(3900) },
  });
  const marker = 'covered-tail-fact';
  await send('opening-constraint' + ' apple'.repeat(2200));
  await send(marker + ' orange'.repeat(230));
  const latest = await send('retained-latest' + ' pear'.repeat(230));
  await t.client.conversations.update({ id: key.conversationId, autoCompact: 0.5 });
  resize(5_400);
  expect(await compact()).toMatchObject({ status: 'applied', strategy: 'summary' });
  const row = t.db
    .prepare(
      "select usage_event_id, json_extract(reinjected,'$.tail') tail from compactions where status='applied'",
    )
    .get();
  expect(row).toMatchObject({ tail: latest });
  const attempts = summaries();
  expect(attempts[0]).toContain('opening-constraint');
  expect(attempts[0]).not.toContain(marker);
  expect(attempts.at(-1)?.includes(marker)).toBe(true);
  expect(attempts.at(-1)).toContain('opening-constraint');
  expect(attempts.at(-1)).not.toContain('retained-latest');
  expect(attempts).toHaveLength(2);
  const charges = ledger();
  expect(charges.map((c) => c.status)).toEqual(['ok', 'ok']);
  expect(row).toMatchObject({ usage_event_id: charges.at(-1)?.id });
});

it('L07 AC 11, L07 AC 24: a malformed summary on a small model still gets its second billed attempt', async () => {
  let attempt = 0;
  const { send, compact, resize, summaries, ledger } = await setup(true, 32000, (valid) =>
    ++attempt === 1 ? '## Goal\nIncomplete' : valid,
  );
  await send('small-window-fact' + ' apple'.repeat(1800));
  await send('retained');
  resize(1_500);
  const result = await compact();
  expect(summaries()).toHaveLength(2);
  expect(summaries().every((body) => body.includes('small-window-fact'))).toBe(true);
  expect(ledger().map((c) => c.status)).toEqual(['ok', 'ok']);
  expect(result).toMatchObject({ status: 'applied', strategy: 'summary' });
});
