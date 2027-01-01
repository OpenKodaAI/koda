import { bound, bindExplanation } from './explanations';
import { idSchema } from '@koda/contracts/schemas/ids';
import * as z from 'zod';
import type { ConnectionCaller } from '@koda/contracts/rpc/connection-service';
import type { KodaInputs } from '@koda/contracts/rpc';
import type { Client } from './client';
import { role, target } from './target';
import { context } from './diff';
import { reviewSource, reviewedFiles } from './revisions';
import { timeline } from './reviews';
import { checkedPull } from './pulls';
import { submit } from './notes';
import { pipeline } from './pipelines';
import { tails, tail } from './logs';
import { fail, parse, wait } from './protocol';
type Code = KodaInputs['code'];
export async function comments(
  c: Client,
  i: Code['sendCommentsToAgent'],
  caller: ConnectionCaller,
) {
  const { pull: p, revision } = await reviewSource(c, i.number);
  const data = await timeline(c, i.number);
  const list = await reviewedFiles(c, i.number, revision);
  const notes = data.items.flatMap((v) => [v, ...(v.replies ?? [])]);
  const selected = [...new Set(i.commentIds)].map((id) => {
    const note = notes.find((v) => v.id === id) ?? fail('forge.not_found');
    return {
      path: note.path,
      line: note.line,
      side: note.side,
      body: note.body,
      codeContext: context(list, note),
    };
  });
  return sendFeedback(c, caller, i.number, p.sourceBranch, selected);
}

type Feedback = {
  path?: string | undefined;
  line?: number | undefined;
  side?: string | undefined;
  body: string;
};

export async function pullNotes(
  c: Client,
  number: number,
  notes: readonly (Feedback & { commitSha?: string | undefined })[],
  caller: ConnectionCaller,
) {
  const { pull: p, revision } = await reviewSource(c, number);
  if (notes.some((n) => n.commitSha !== undefined && n.commitSha !== p.headSha))
    fail('forge.head_changed');
  const list = await reviewedFiles(c, number, revision);
  const selected = notes.map(({ path, line, side, body }) => ({
    path,
    line,
    side,
    body,
    codeContext: context(list, { path, line, side }),
  }));
  return sendFeedback(c, caller, number, p.sourceBranch, selected);
}

async function sendFeedback(
  c: Client,
  caller: ConnectionCaller,
  number: number,
  branch: string,
  selected: readonly (Feedback & { codeContext: string[] })[],
) {
  c.check();
  const result = await c.d.run(
    {
      ...target(c, number, branch, true),
      caller,
      purpose: 'comments',
      ephemeral: false,
      readOnly: false,
      untrusted: JSON.stringify(selected),
    },
    c.signal,
  );
  return { sessionId: parse(idSchema('ses'), result.sessionId) };
}
export async function review(c: Client, n: number, agentId: string, caller: ConnectionCaller) {
  const { pull: p, revision } = await reviewSource(c, n);
  const diff = await reviewedFiles(c, n, revision);
  c.check();
  const result = await c.d.run(
    {
      ...target(c, n, p.sourceBranch, true, agentId),
      caller,
      purpose: 'review',
      ephemeral: true,
      readOnly: true,
      untrusted: JSON.stringify(diff),
    },
    c.signal,
  );
  if (!result.answer) fail();
  return submit(
    c,
    { repoId: p.repoId, number: n, body: result.answer, action: 'comment' },
    revision,
  );
}
export async function fix(c: Client, i: Code['fixChecks'], caller: ConnectionCaller) {
  const source = i.number ? await checkedPull(c, i.number) : null;
  const pull = source?.pull;
  const run = i.pipelineId ? await pipeline(c, i.pipelineId) : null;
  if (pull && run && pull.headSha !== run.commitSha) fail('forge.head_changed');
  const input = pull
    ? target(c, pull.number, pull.sourceBranch, false, i.agentId)
    : { repoId: i.repoId, agentId: i.agentId ?? role(c) };
  const logs = await tails(c, run ?? source ?? fail('forge.not_found'), i.checkIds, 65536);
  c.check();
  const { runId, sessionId } = await c.d.run(
    {
      ...input,
      caller,
      purpose: 'fix',
      ephemeral: false,
      readOnly: false,
      untrusted: JSON.stringify(logs),
    },
    c.signal,
  );
  return { runId: parse(idSchema('run'), runId), sessionId: parse(idSchema('ses'), sessionId) };
}
export async function explain(c: Client, i: Code['explainFailure'], caller: ConnectionCaller) {
  const agentId = role(c),
    { db, clock } = c.d;
  const p = await pipeline(c, i.pipelineId);
  const previous = db.conn
    .prepare(
      "select id from pipeline_explanations where repo_id=? and pipeline_id=? and job_id is ? and state<>'failed' and created_at>=?",
    )
    .pluck()
    .get(i.repoId, i.pipelineId, i.jobId ?? null, Date.parse(p.startedAt));
  if (typeof previous === 'string' && bound(c, p.id, previous))
    return { explanationId: parse(idSchema('pxp'), previous) };
  const explanationId = c.d.ids.next('pxp');
  db.write((tx) => {
    bindExplanation(tx, c, p.id, explanationId);
    tx.conn
      .prepare(
        "insert or replace into pipeline_explanations(id,repo_id,pipeline_id,job_id,agent_id,state,created_at) values(?,?,?,?,?,'running',?)",
      )
      .run(explanationId, i.repoId, p.id, i.jobId ?? null, agentId, clock.now());
  });
  async function launch() {
    const logs = await tails(c, p, i.jobId ? [i.jobId] : undefined, 32768);
    c.check();
    const result = await c.d.run(
      {
        repoId: i.repoId,
        agentId,
        caller,
        purpose: 'explain-failure',
        ephemeral: true,
        readOnly: true,
        untrusted: JSON.stringify({ message: p.commitMessage, logs }),
      },
      c.signal,
    );
    c.check();
    const answer = result.answer || fail();
    db.write((tx) => {
      tx.conn
        .prepare("update pipeline_explanations set state='done',run_id=?,summary=? where id=?")
        .run(result.runId, tail(answer, 65536), explanationId);
      c.d.feed.append(tx, [{ topic: 'pipelines', entityId: i.repoId + '#' + p.id, op: 'upsert' }]);
    });
  }
  c.pool.background(
    launch().catch(() => {
      db.write(({ conn }) =>
        conn
          .prepare("update pipeline_explanations set state='failed' where id=?")
          .run(explanationId),
      );
    }),
  );
  return { explanationId };
}
const explanation = z.object({
  repo_id: z.string(),
  pipeline_id: z.string(),
  state: z.enum(['running', 'failed', 'done']),
  summary: z.string().nullable(),
});
export async function* stream(c: Client, explanationId: string) {
  let cursor = 0;
  for (;;) {
    c.check();
    const v = parse(
      explanation,
      c.d.db.conn
        .prepare('select * from pipeline_explanations where id=? and repo_id=?')
        .get(explanationId, c.t.repoId),
    );
    if (!bound(c, v.pipeline_id, explanationId)) fail('forge.not_found');
    if (!cursor || v.state !== 'running')
      yield {
        type: 'items' as const,
        cursor: ++cursor,
        items: [{ state: v.state, ...(v.summary ? { summaryDelta: v.summary } : {}) }],
      };
    if (v.state !== 'running') break;
    await wait(c.d.clock, 250, c.signal);
  }
  yield { type: 'end' as const, reason: 'completed' as const };
}
