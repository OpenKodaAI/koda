import { toast } from '@/design-system/primitives';
import { errorCode, runCommand, ruleNotice, type ApprovalAnswer } from '@/services';
import { translateMessage } from '@/shared/i18n/translate-message';
import { approvalFacts } from '@/shared/lib/approval-facts';
import { answerEntry, holdAnswer, isUnloading } from '@/shared/lib/deferred-answers';

/**
 * Each answerable block carries one id and exactly one command answers it (L06 §5.11.1): an
 * approval (`apr_`, including "Did this happen?"), a decision the agent asked for (`dec_`), a form
 * (`frm_`), a Secure Form (`sfm_`). The first answer wins in the Core; these resolve `true` when it
 * took ours and `false` when it did not (the data layer has shown why). MCP elicitations (`eli_`) always use the sensitive reply command.
 */

export type AnswerValues = Record<string, string | number | boolean | string[]>;

type Kind = 'approval' | 'decision' | 'form' | 'secure-form' | 'elicitation' | 'unsupported';

export function requestKind(id: string): Kind {
  if (id.startsWith('apr_')) return 'approval';
  if (id.startsWith('dec_')) return 'decision';
  if (id.startsWith('frm_')) return 'form';
  if (id.startsWith('sfm_')) return 'secure-form';
  if (id.startsWith('eli_')) return 'elicitation';
  return 'unsupported';
}

/** True when a command exists for the request's id. */
export const canAnswer = (id: string) => requestKind(id) !== 'unsupported';

/**
 * True when the answer may wait for the undo window (L06 §5.11.1). A Secure Form never does: a
 * secret is not held in renderer state, and what it submits cannot be taken back.
 */
export const canUndo = (id: string) => {
  const kind = requestKind(id);
  return kind === 'approval' || kind === 'decision' || kind === 'form';
};

/** Options of an answer's command: posted at once while the page is leaving. */
const leaving = () => (isUnloading() ? { immediate: true } : undefined);

async function settle(call: () => Promise<unknown>): Promise<boolean> {
  try {
    await call();
    return true;
  } catch (error) {
    // The data layer already showed the reason; anything else is a bug that must surface.
    if (errorCode(error) !== undefined) return false;
    throw error;
  }
}

function replyToServer(id: string, action: 'accept' | 'decline', values?: AnswerValues) {
  return settle(() =>
    runCommand('mcp.respondElicitation', {
      id: id as `eli_${string}`,
      action,
      ...(values ? { values } : {}),
    }),
  );
}

/** Answers a decision: an approval's option is the `ApprovalAnswer`, an agent's is its own id. */
export function answerDecision(
  id: string,
  optionId: string,
  /** When the person clicked. The Core checks it while an agent has the screen (L23 §5.7). */
  clickAt?: number,
): Promise<boolean> {
  switch (requestKind(id)) {
    case 'elicitation':
      if (optionId !== 'accept' && optionId !== 'decline') return Promise.resolve(false);
      return replyToServer(id, optionId);
    case 'approval':
      return settle(() =>
        runCommand(
          'approvals.answer',
          {
            approvalId: id as `apr_${string}`,
            answer: optionId as ApprovalAnswer,
            ...(clickAt === undefined ? {} : { clickAt }),
          },
          leaving(),
        ).then((value) => {
          const notice = ruleNotice(value);
          if (notice) toast({ tone: 'warning', title: translateMessage(notice) });
        }),
      );
    case 'decision':
      return settle(() =>
        runCommand('toolInputs.answer', { requestId: id as `dec_${string}`, optionId }, leaving()),
      );
    default:
      return Promise.resolve(false);
  }
}

/** The keyboard path of the pending card: the same held answer a click on the option makes. */
export function deferDecision(id: string, optionId: string, expiresAt?: string | null): void {
  if (answerEntry(id)) return;
  holdAnswer(id, { optionId }, () => answerDecision(id, optionId), {
    expiresAt: approvalFacts(id)?.expiresAt ?? expiresAt,
  });
}

/**
 * Sends a form's answers. A Secure Form goes to `secrets.submitRequested` (sensitive: never queued,
 * resent or cached) and its values are held by nothing but this call's argument.
 */
export function submitForm(id: string, values: AnswerValues): Promise<boolean> {
  switch (requestKind(id)) {
    case 'form':
      return settle(() =>
        runCommand('toolInputs.answer', { requestId: id as `frm_${string}`, values }, leaving()),
      );
    case 'elicitation':
      return replyToServer(id, 'accept', values);
    case 'secure-form': {
      const secrets: Record<string, string> = {};
      for (const [name, value] of Object.entries(values)) secrets[name] = String(value);
      return settle(() =>
        runCommand('secrets.submitRequested', {
          requestId: id as `sfm_${string}`,
          values: secrets,
        }),
      );
    }
    default:
      return Promise.resolve(false);
  }
}

/** Cancels a Secure Form, from any device (L03 §4.2). No other request has a command for it. */
export function cancelOf(id: string): (() => Promise<boolean>) | undefined {
  if (requestKind(id) !== 'secure-form') return undefined;
  return () =>
    settle(() => runCommand('secrets.cancelRequested', { requestId: id as `sfm_${string}` }));
}
