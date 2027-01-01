import { isId } from '@koda/contracts/ids';
import type { ModelPolicy } from '../../model-policy';
import type { NativeRuntime, OneShotRequest } from '../../runtimes';
import type { RunnerTitles } from '../../engine';
import type { RoleCalls } from './m6-role-call';
import type { Kernel } from './types';

/**
 * The conversation title as one role call (L04 §5.8 `title` role within R97 reach, R115): after the
 * first eligible reply in a conversation awaiting its title (`title_source = 'derived'`,
 * not a DM). The role model comes from `resolveRole('title', { forModelId })`, so a local-model
 * agent never reaches a cloud model it may not reach (L06 AC 73); with no callable role model the
 * degraded rule applies (the first 60 characters of the user message). Never while the kill
 * switch is engaged (L09 §5.16). Purpose `title` on the ledger; 60 s cap (L05 §5.12).
 */

const SYSTEM =
  'Write a short title (at most 6 words) for a conversation that starts with the message below. Reply with the title only, no quotes.';
const MAX_PROMPT = 2_000;
const MAX_TITLE = 60;
const ONE_SHOT_MS = 60_000;

function boundedTitle(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  const chars = Array.from(clean.slice(0, 2 * (MAX_TITLE + 1)));
  if (chars.length <= MAX_TITLE) return clean;
  const prefix = chars.slice(0, MAX_TITLE).join('');
  const space = prefix.lastIndexOf(' ');
  return (space > 0 && chars[MAX_TITLE] !== ' ' ? prefix.slice(0, space) : prefix).trimEnd();
}

export function titlesOf(
  k: Pick<Kernel, 'clock' | 'db' | 'feed'>,
  deps: {
    roleCalls?: () => Pick<RoleCalls, 'oneShot'>;
    runtime: Pick<NativeRuntime, 'oneShot'>;
    policy: Pick<ModelPolicy, 'resolveRole'>;
    killSwitch: { isEngaged(): boolean };
  },
): RunnerTitles {
  const pending = new Set<string>();
  const runRow = k.db.conn.prepare(
    `select r.conversation_id, r.session_id, r.agent_id, r.model_id, r.root_run_id, r.task_id,
       r.automation_run_id, c.kind, c.title_source,
       (select automation_id from automation_runs a where a.id = r.automation_run_id) as automation_id,
       (select w.repo_id from worktrees w where w.id = c.worktree_id) as project_id,
       (select m.text from messages m where m.conversation_id = r.conversation_id
          and m.author_kind = 'user' and m.status = 'complete' and m.branch = 'current'
          order by m.ord,m.id limit 1) as input
       from runs r join conversations c on c.id = r.conversation_id where r.id = ? and r.status = 'completed'`,
  );
  const write = (conversationId: string, title: string) =>
    k.db.write((tx) => {
      const changed = tx.conn
        .prepare(
          `update conversations set title = ?, title_source = 'auto', updated_at = ?
            where id = ? and title_source = 'derived'`,
        )
        .run(title, k.clock.now(), conversationId).changes;
      if (changed > 0)
        k.feed.append(tx, [{ topic: 'conversations', entityId: conversationId, op: 'upsert' }]);
    });
  return {
    async afterFirstReply(runId) {
      if (deps.killSwitch.isEngaged()) return;
      const row = runRow.get(runId) as
        | {
            conversation_id: string;
            session_id: string;
            task_id: string | null;
            automation_id: string | null;
            automation_run_id: string | null;
            project_id: string | null;
            agent_id: string;
            model_id: string;
            root_run_id: string | null;
            kind: string;
            title_source: string;
            input: string | null;
          }
        | undefined;
      if (
        !row ||
        row.kind === 'dm' ||
        row.title_source !== 'derived' ||
        pending.has(row.conversation_id)
      )
        return;
      const input = (row.input ?? '').trim();
      if (input === '') return;
      const role = deps.policy.resolveRole('title', {
        forModelId: row.model_id,
        agentId: row.agent_id,
      });
      if (!role || (!deps.roleCalls && role.runtime !== 'native')) {
        write(row.conversation_id, boundedTitle(input));
        return;
      }
      const cut = new AbortController();
      const cancel = k.clock.setTimer(ONE_SHOT_MS, () => cut.abort('timeout'));
      pending.add(row.conversation_id);
      try {
        const request: OneShotRequest = {
          modelId: role.modelId,
          purpose: 'title',
          system: SYSTEM,
          prompt: input.slice(0, MAX_PROMPT),
          maxOutputTokens: 32,
          signal: cut.signal,
          // L21 §5.1 `title`: all that its run belongs to, so the spend of the agent's day, of the
          // run, of the session and of the work includes the call (adv-m3 renderer #18, R4672).
          attribution: {
            conversationId: row.conversation_id,
            runId,
            rootRunId: row.root_run_id ?? runId,
            sessionId: row.session_id,
            ...(row.task_id ? { taskId: row.task_id } : {}),
            ...(row.automation_id ? { automationId: row.automation_id } : {}),
            ...(row.automation_run_id ? { automationRunId: row.automation_run_id } : {}),
            ...(row.project_id ? { projectId: row.project_id } : {}),
            ...(isId('agt', row.agent_id) ? { agentId: row.agent_id } : {}),
          },
        };
        const out = deps.roleCalls
          ? await deps.roleCalls().oneShot(request, { forModelId: row.model_id, role })
          : await deps.runtime.oneShot(request);
        const title = out.text
          .replace(/\s+/g, ' ')
          .replace(/^["']|["']$/g, '')
          .trim();
        write(row.conversation_id, boundedTitle(title || input));
      } catch {
        // L05 §5.13: a failed role call falls back to the degraded rule for this call only.
        write(row.conversation_id, boundedTitle(input));
      } finally {
        pending.delete(row.conversation_id);
        cancel();
      }
    },
  };
}
