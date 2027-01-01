import type { ApprovalAnswer } from '@koda/contracts/entities/approval';
import type { ToolClass } from '@koda/contracts/entities/tool';
import type { Decision, DecisionInput, RaiseApprovalInput } from '../../guardrails';
import type { IdGenerator } from '../../kernel';
import { Buffer } from 'node:buffer';
import { createBoundSealer } from '../../secrets';
import type {
  ToolApprovals,
  ToolArgsSealer,
  ToolBlobs,
  ToolCoveredWrites,
  ToolGuardrails,
  ToolTaint,
} from '../ports';
import type { TestDb } from './run';

/**
 * Test-only fakes for the ports T consumes from G, A, M and storage (M3 breakdown §2.6). Each
 * validates what it is handed the way the real module will.
 */

/** G: `decide` scripted per call (default allow); shell lines classed `execute`. */
export function fakeGuardrails(decide?: (input: DecisionInput) => Partial<Decision>) {
  const inputs: DecisionInput[] = [];
  const decisions: { stepId: string; decision: Decision['decision']; approvalId: string | null }[] =
    [];
  const guardrails: ToolGuardrails = {
    recordDecision: (_tx, input, decision, approvalId) =>
      decisions.push({ stepId: input.stepId, decision: decision.decision, approvalId }),
    decide(input) {
      inputs.push(input);
      return {
        decision: 'allow',
        reasonCodes: [],
        effectiveMode: 'ask',
        taint: 'clean',
        ruleId: null,
        details: null,
        ...decide?.(input),
      };
    },
    shellClasses: (command): readonly ToolClass[] =>
      /^(ls|cat|echo|pwd|git status)\b/.test(command) ? ['read'] : ['execute'],
  };
  return { guardrails, inputs, decisions };
}

/** A: approvals held in memory; the test answers them. */
export function fakeApprovals(ids: IdGenerator) {
  const raised: (RaiseApprovalInput & { approvalId: string })[] = [];
  const waiters = new Map<string, (a: ApprovalAnswer | 'expired' | 'cancelled') => void>();
  const answers = new Map<string, ApprovalAnswer | 'expired' | 'cancelled'>();
  const approvals: ToolApprovals = {
    raise(input) {
      const approvalId = ids.next('apr');
      raised.push({ ...input, approvalId });
      return { approvalId };
    },
    wait(approvalId, signal) {
      const known = answers.get(approvalId);
      if (known) return Promise.resolve(known);
      return new Promise((resolve) => {
        waiters.set(approvalId, resolve);
        signal.addEventListener('abort', () => resolve('cancelled'), { once: true });
      });
    },
  };
  const answer = (approvalId: string, a: ApprovalAnswer | 'expired' | 'cancelled') => {
    answers.set(approvalId, a);
    waiters.get(approvalId)?.(a);
  };
  return { approvals, raised, answer };
}

/** G: taint recorded in memory. */
export function fakeTaint() {
  const untrusted: { sessionId: string; source: string; origin: string | null }[] = [];
  const taintedFiles = new Set<string>();
  const taint: ToolTaint = {
    recordUntrusted: (_tx, input) => untrusted.push(input),
    fileTainted: (realPath, sha) => taintedFiles.has(`${realPath}#${sha}`),
  };
  return { taint, untrusted, taintedFiles };
}

/** M: the covered-write protocol, with a lock switch and an in-memory overlay. */
export function fakeCovered() {
  const state = { unlocked: true };
  const macs: string[] = [];
  const overlays = new Map<string, { classesOverride?: string; enabled?: string }>();
  const covered: ToolCoveredWrites = {
    vaultUnlocked: () => state.unlocked,
    prepare: (change) => Promise.resolve({ ticket: change.key }),
    rowMac: (_tx, key) => macs.push(key),
    narrow(_tx, key, column, value) {
      const o = overlays.get(key) ?? {};
      overlays.set(
        key,
        column === 'enabled' ? { ...o, enabled: value } : { ...o, classesOverride: value },
      );
    },
    overlay: (key) => overlays.get(key) ?? null,
  };
  return { covered, state, macs, overlays };
}

/** Storage: blob rows (for the FK) with the bytes in memory. */
export function fakeBlobs(t: TestDb) {
  const bytes = new Map<string, Uint8Array>();
  const blobs: ToolBlobs = {
    put(data) {
      const id = t.ids.next('blb');
      t.db.write(({ conn }) =>
        conn
          .prepare(
            `insert into blobs (id, size_bytes, mime, created_at) values (?, ?, 'text/plain', ?)`,
          )
          .run(id, data.length, t.clock.now()),
      );
      bytes.set(id, data.slice());
      return Promise.resolve({ id });
    },
    size: (id) => bytes.get(id)?.length ?? null,
    read: (id, offset, length) =>
      Promise.resolve((bytes.get(id) ?? new Uint8Array()).slice(offset, offset + length)),
  };
  return { blobs, bytes };
}

/**
 * M's sealing of replayable args over the real bound sealer with a test key: `locked` and `lost`
 * (the key gone, as after a vault reset) are switched by the test.
 */
export function fakeSealer() {
  const state = { locked: false, lost: false };
  const key = Buffer.alloc(32, 7);
  let n = 0;
  const bound = createBoundSealer(
    {
      state: () => (state.locked ? 'locked' : 'unlocked'),
      activeKey: () => ({ id: 'vk_test', key }),
      keyFor: (id) => (id === 'vk_test' && !state.lost ? key : undefined),
    },
    (size) => Buffer.alloc(size, (n += 1)),
  );
  const sealer: ToolArgsSealer = {
    seal(stepId, exactJson) {
      const sealed = bound.seal('tool-call-args', stepId, exactJson);
      return sealed === null ? null : { keyId: sealed.keyId, sealed: sealed.packed };
    },
    open(stepId, sealed) {
      const opened = bound.open('tool-call-args', stepId, {
        keyId: sealed.keyId,
        packed: sealed.sealed,
      });
      return opened.kind === 'ok' ? { kind: 'ok', json: opened.value } : opened;
    },
  };
  return { sealer, state };
}
