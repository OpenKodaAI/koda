import { isDeepStrictEqual } from 'node:util';
import type { NativeContext } from '../../integrations';
import { KodaError, toIso } from '../../kernel';
import {
  denied,
  type AccessDeps,
  type Authority,
  type Invocation,
} from './m6-native-access-authority';
import type { Kernel } from './types';

const origin = 'https://api.vercel.com';
type Request = Parameters<NonNullable<NativeContext['environmentValue']>>[0];

function requestForm(k: Kernel, d: AccessDeps, i: Invocation, access: Authority, input: Request) {
  const { runner, engineRuns: engine } = d.active();
  const limits = d.m3.safety.limits.loop;
  const { runId, stepId, sessionId, agentId } = i.call;
  const { accountId, teamId, projectId, key, target, signal } = input;
  const message = runner.driver.messageOf(runId) ?? denied();
  const owner = k.db.conn.prepare(`select 1 from steps s join messages m on m.id=s.message_id
    where s.id=? and m.id=? and m.run_id=? and m.session_id=? and m.author_agent_id=?
    and m.conversation_id=? and m.status='streaming' and m.branch='current'`);
  const visible = () =>
    owner.get(stepId, message, runId, sessionId, agentId, access.owner.conversationId);
  const shown = k.db.conn.prepare('select json_extract(blocks,?) from messages where id=?').pluck();
  function submit() {
    signal.throwIfAborted();
    access.check('waiting_input');
    const current = shown.get('$[' + index + ']', message);
    if (!visible() || typeof current !== 'string' || !isDeepStrictEqual(JSON.parse(current), block))
      return denied();
  }
  const { form, index, block } = k.db.write((tx) => {
    if (!visible()) return denied();
    const form = d.secrets.agentForms.openOnce(
      tx,
      {
        agentId,
        runId,
        conversationId: access.owner.conversationId,
        name: 'Vercel',
        origin,
      },
      submit,
    );
    const block = {
      type: 'form' as const,
      id: form.id,
      requestingAgentId: agentId,
      targetOrigin: origin,
      expiresAt: toIso(form.expiresAt),
      title: ['Vercel', key, target].join(' · '),
      description: new URLSearchParams({ accountId, teamId, projectId, agentId, runId }).toString(),
      fields: [
        {
          id: form.field.name,
          label: form.field.label,
          kind: 'secret' as const,
          required: true,
          help: origin,
        },
      ],
      submitLabel: '',
    };
    engine.transitions.apply(runId, 'input_requested', 'system', {}, tx);
    tx.afterCommit(() => limits.leaveRunning(runId));
    engine.log.append(tx, sessionId, {
      type: 'input.requested',
      runId,
      stepId,
      principal: 'system',
      payload: { requestId: form.id, kind: 'secure_form' },
    });
    return { form, block, index: engine.writer.appendIn(tx, message, block, stepId) };
  });
  function close(state: 'submitted' | 'cancelled' | 'expired') {
    if (!k.db.conn.open) return;
    const status = () => k.db.conn.prepare('select status from runs where id=?').pluck().get(runId);
    k.db.write((tx) => {
      const before = status();
      if (before !== 'waiting_input' && before !== 'paused') return;
      const expired = state === 'expired';
      const answered = state === 'submitted';
      const current = shown.get('$[' + index + '].id', message);
      if (visible() && current === form.id) {
        const updated = answered
          ? { ...block, submitted: true }
          : {
              ...block,
              closedReason: state,
              expiresAt: toIso(Math.min(form.expiresAt, k.clock.now())),
            };
        engine.writer.updateIn(tx, message, index, updated, 'system');
      }
      engine.log.append(tx, sessionId, {
        type: expired ? 'input.expired' : 'input.answered',
        runId,
        stepId,
        principal: answered ? 'local-desktop' : 'system',
        payload: { requestId: form.id, kind: 'secure_form' },
      });
      engine.transitions.apply(
        runId,
        expired && before === 'waiting_input' ? 'input_expired' : 'answered',
        'system',
        {},
        tx,
      );
      tx.afterCommit(() => {
        if (status() === 'running') limits.enterRunning(runId);
      });
    });
  }
  return { form, close };
}

export function environment(
  k: Kernel,
  d: AccessDeps,
  i: Invocation,
  access: Authority,
): NonNullable<NativeContext['environmentValue']> {
  let issued = false;
  return async (input) => {
    const { origin: destination, accountId, signal, ...args } = input;
    signal.throwIfAborted();
    access.check();
    if (
      issued ||
      destination !== origin ||
      accountId !== i.accountId ||
      !isDeepStrictEqual(access.args, args)
    )
      return denied();
    issued = true;
    const { form, close } = requestForm(k, d, i, access, input);
    const answer = await form.wait(signal);
    close(answer.state);
    signal.throwIfAborted();
    if (answer.state === 'expired') throw new KodaError('secure_form.expired');
    if (answer.state !== 'submitted') throw new KodaError('rpc.cancelled');
    access.check();
    return answer.value;
  };
}
