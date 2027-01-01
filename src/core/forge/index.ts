import { issueList, pipelineList, pullList } from './lists';
import { publishEvent } from '../db';
import { AsyncIteratorClass } from '@orpc/contract';
import { idSchema } from '@koda/contracts/schemas/ids';
export type * from './ports';
export { context as reviewContext } from './diff';
export { eligibleAgent } from './target';
export type * from './agent-ports';
import { agentTools } from './agent';
import type { ForgeDeps, ForgeService, IssueSource, ProjectForge } from './ports';
import { Pool } from './quota';
import { Client } from './client';
import { dropUnusable, settleJobs, Sync } from './sync';
import { search } from './cache';
import { detail, pulls, source } from './pulls';
import { timeline } from './reviews';
import { reach, slice } from './pages';
import { files } from './diff';
import { issue, issues } from './issues';
import { pipeline, pipelines } from './pipelines';
import { cancel, dispatch } from './pipeline-actions';
import { partlyDone, retry } from './retries';
import { deleteMergedBranch } from './branches';
import { merge, auto } from './merge';
import { create, request, update } from './changes';
import { submit, inlineNote, thread } from './notes';
import { pullNotes, comments, explain, fix, review, stream } from './sessions';
import { log } from './logs';
import { fail, parse } from './protocol';
import { eventsFor } from './events';
import { createEventSource } from './event-source';
import { branchChecks } from './branch-checks';
import { runNow } from './run-now';
function iter<T>(open: (s: AbortSignal) => AsyncGenerator<T, void, unknown>, signal?: AbortSignal) {
  const cancel = new AbortController();
  const reader = open(signal ? AbortSignal.any([cancel.signal, signal]) : cancel.signal);
  return new AsyncIteratorClass(
    () => reader.next(),
    async () => {
      cancel.abort();
      await reader.return();
    },
  );
}
export function createForge(d: ForgeDeps) {
  const pool = new Pool(d),
    sync = new Sync();
  settleJobs(d);
  function client(i: { repoId: string }, caller: { signal?: AbortSignal | undefined }) {
    return new Client(pool, i.repoId, caller.signal);
  }
  function write<T>(c: Client, work: (c: Client) => Promise<T>) {
    return c.receipts.verify(() => work(c));
  }
  function result<T>(value: T) {
    return { value, changeSeq: d.feed.head() };
  }
  function ok() {
    return result({ ok: true as const });
  }
  const events = eventsFor(pool, sync);
  const projects: ProjectForge = {
    status: (id) => pool.status(id),
    cacheScope: (id, tree) => pool.cacheScope(id, tree),
    pullSource: (id, n, s) => source(new Client(pool, id, s), n),
    issueTitle: async (id, n, s) => (await issue(new Client(pool, id, s), n)).item.title,
    refresh: (id) => pool.background(events.poll(id)),
  };
  const issueSource: IssueSource = {
    read: async (id, n, s) => (await issue(new Client(pool, id, s), n)).item,
  };
  const service: ForgeService = {
    forgeStatus: (i) => projects.status(i.repoId),
    async listPulls(i, a) {
      const c = client(i, a);
      if (i.state === 'all') return pullList(c, 'all', i.cursor) ?? { items: [], nextCursor: null };
      if (events.watching(i.repoId)) {
        const cached = pullList(c, i.state, i.cursor);
        if (cached) return cached;
      }
      return sync.poll(c, 'pulls', async () => {
        const { items, more } = await pulls(c, i.state, reach(i.cursor, 30));
        return slice(c, 'pulls:' + i.state, items, i.cursor, 30, more);
      });
    },
    async getPull(i, a) {
      const c = client(i, a);
      return sync.poll(c, 'pull:' + i.number, () => detail(c, i.number));
    },
    async pullFiles(i, a) {
      const c = client(i, a);
      const list = (await files(c, i.number)).map(
        ({ path, status, added, removed, previousPath }) => ({
          path,
          status,
          added,
          removed,
          previousPath,
        }),
      );
      return slice(c, 'files:' + i.number, list, i.cursor, 100);
    },
    async pullDiff(i, a) {
      return (
        (await files(client(i, a), i.number)).find((f) => f.path === i.path) ??
        fail('forge.not_found')
      );
    },
    async pullTimeline(i, a) {
      const c = client(i, a);
      return slice(c, 'timeline:' + i.number, (await timeline(c, i.number)).items, i.cursor, 50);
    },
    async listIssues(i, a) {
      const c = client(i, a);
      if (events.watching(i.repoId)) {
        const cached = issueList(c, i.state, i.cursor);
        if (cached) return cached;
      }
      return sync.poll(c, 'issues', async () => {
        const { items, more } = await issues(c, i.state, reach(i.cursor, 100));
        return slice(c, 'issues:' + i.state, items, i.cursor, 100, more);
      });
    },
    async getIssue(i, a) {
      const { item } = await issue(client(i, a), i.number);
      return { ...item, assignmentAvailable: !!d.issues };
    },
    async listPipelines(i, a) {
      const c = client(i, a);
      if (events.watching(i.repoId)) {
        const cached = pipelineList(c, i.branch, i.cursor);
        if (cached) return cached;
      }
      return sync.poll(c, 'pipelines', async () => {
        const { items, more } = await pipelines(c, i.branch, reach(i.cursor, 100));
        return slice(c, 'pipelines:' + i.branch, items, i.cursor, 100, more);
      });
    },
    async getPipeline(i, a) {
      const c = client(i, a);
      return sync.poll(c, 'pipeline:' + i.pipelineId, () => pipeline(c, i.pipelineId));
    },
    async createPull(i, a) {
      const id = d.db.conn
        .prepare("select repo_id from worktrees where id=? and state='ready'")
        .pluck()
        .get(i.worktreeId);
      if (typeof id !== 'string') fail('forge.not_found');
      return result(await write(new Client(pool, id, a.signal, i.worktreeId), (c) => create(c, i)));
    },
    async updatePull(i, a) {
      return result(await write(client(i, a), (c) => update(c, i)));
    },
    async submitReview(i, a) {
      return result(await write(client(i, a), (c) => submit(c, i)));
    },
    async addReviewComment(i, a) {
      return result(await write(client(i, a), (c) => inlineNote(c, i)));
    },
    async replyThread(i, a) {
      return result(await write(client(i, a), (c) => thread(c, i)));
    },
    async resolveThread(i, a) {
      return result(await write(client(i, a), (c) => thread(c, i)));
    },
    async sendCommentsToAgent(i, a) {
      return result(await comments(client(i, a), i, a));
    },
    async requestReview(i, a) {
      const c = client(i, a);
      return result(
        await write(c, () =>
          'login' in i.reviewer
            ? request(c, i.number, i.reviewer.login)
            : review(c, i.number, i.reviewer.agentId, a),
        ),
      );
    },
    async merge(i, a) {
      return result(await write(client(i, a), (c) => merge(c, i)));
    },
    async deleteMergedBranch(i, a) {
      await write(client(i, a), (c) => deleteMergedBranch(c, i));
      return ok();
    },
    async setAutoMerge(i, a) {
      return result(await write(client(i, a), (c) => auto(c, i)));
    },
    async rerunChecks(i, a) {
      const refresh = () => pool.background(events.poll(i.repoId, 'pipelines'));
      await write(client(i, a), (c) => retry(c, i.ids, i.failedOnly)).catch((error: unknown) => {
        if (partlyDone(error)) refresh();
        throw error;
      });
      refresh();
      return ok();
    },
    async cancelPipeline(i, a) {
      await write(client(i, a), (c) => cancel(c, i.pipelineId));
      pool.background(events.poll(i.repoId, 'pipelines'));
      return ok();
    },
    async dispatchWorkflow(i, a) {
      await write(client(i, a), (c) => dispatch(c, i.workflow, i.ref, i.inputs));
      pool.background(events.poll(i.repoId, 'pipelines'));
      return ok();
    },
    async fixChecks(i, a) {
      return result(await fix(client(i, a), i, a));
    },
    async explainFailure(i, a) {
      return result(await explain(client(i, a), i, a));
    },
    async assignIssue(i, a) {
      if (!d.issues) fail('forge.action_unsupported');
      const c = client(i, a),
        { item, url } = await issue(c, i.number);
      c.check();
      const assigned = await d.issues.assign(
        {
          repoId: i.repoId,
          agentId: i.agentId,
          number: i.number,
          title: item.title,
          url,
          principal: a.principal,
        },
        c.signal,
      );
      c.check();
      d.db.write((tx) =>
        publishEvent(d, tx, 'issue.assigned', a.principal, {
          repoId: item.repoId,
          number: item.number,
          agentId: parse(idSchema('agt'), i.agentId),
          authorLogin: item.author,
          createdByKoda: false,
        }),
      );
      return result({
        taskId: parse(idSchema('tsk'), assigned.taskId),
        worktreeId: parse(idSchema('wtr'), assigned.worktreeId),
      });
    },
    async refreshForge(i, a) {
      await events.poll(i.repoId, i.resource, a.signal);
      return ok();
    },
    jobLog: (i, a) => iter((s) => log(new Client(pool, i.repoId, s), i.jobId, i.after), a.signal),
    explanation(i, a) {
      const repo = d.db.conn
        .prepare('select repo_id from pipeline_explanations where id=?')
        .pluck()
        .get(i.explanationId);
      if (typeof repo !== 'string') fail('forge.not_found');
      return iter((s) => stream(new Client(pool, repo, s), i.explanationId), a.signal);
    },
  };
  return {
    service,
    agentTools: agentTools(pool),
    projects,
    issues: issueSource,
    sendNotes(
      repoId: string,
      number: number,
      notes: Parameters<typeof pullNotes>[2],
      caller: Parameters<typeof pullNotes>[3],
    ) {
      return pullNotes(client({ repoId }, caller), number, notes, caller);
    },
    search: search(d),
    events: { ...events, ...createEventSource(pool, events.refresh) },
    sync: { kind: 'forge' as const, runNow: runNow(pool, projects.refresh) },
    /** An account was removed or changed its state. */
    accountsChanged: () => dropUnusable(d),
    branchChecks: branchChecks(pool),
    start() {
      // The projects are not there yet when the module is made.
      settleJobs(d);
      events.start();
    },
    visible: events.visible,
    close: () => pool.close(),
  };
}
