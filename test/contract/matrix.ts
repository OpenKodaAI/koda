import { codeMeta } from '../../src/contracts/code-meta';
import { connectionMeta } from '../../src/contracts/connection-meta';
import type { TaskMeta } from 'vitest';
import type { KodaErrorCode } from '@koda/contracts/errors';

export type Leg = 'mock' | 'real';
export interface Observation {
  leg: Leg;
  path: string;
  result: 'missing' | 'pending' | 'output' | 'open' | 'frame' | 'empty' | 'error';
  code?: KodaErrorCode;
  /** `rpc.not_found` from a backend that offers the procedure: it means the row, not the procedure. */
  offered?: true;
}
export interface ContractMeta extends TaskMeta {
  rpcCalls?: Observation[];
  rpcPaths?: string[];
}
export interface RunCase {
  file: string;
  state: 'passed' | 'failed' | 'pending' | 'skipped' | 'setup';
  calls: Observation[];
}

/** What only a phone calls. The mock is the window of the computer, so it does not serve these. */
export const PHONE_ONLY =
  /^remote\.(verify|pairing\.(claim|registerWebauthn)|devices\.registerWebauthn|push\.(subscribe|unsubscribe))$/;

export const m6 = new Set([...Object.keys(codeMeta), 'providers.subscriptionOptions']);
export const m5 = new Set(Object.keys(connectionMeta));

// L28 §5.4. Keep both storage commands in the M4 report, including recount covered by M1.
export const m4 = new Set([
  'storage.recount',
  'storage.importAgents',
  'agents.export',
  'agents.importCommit',
  'agents.importDiscard',
  'agents.importReviews',
  'agents.importStage',
  'agents.storage',
  'app.pickGrants',
  'artifacts.content',
  'artifacts.delete',
  'artifacts.download',
  'artifacts.frameUrl',
  'artifacts.get',
  'artifacts.list',
  'artifacts.ofConversation',
  'artifacts.open',
  'artifacts.rename',
  'artifacts.rescan',
  'artifacts.restore',
  'artifacts.restoreVersion',
  'artifacts.reveal',
  'artifacts.track',
  'blobs.read',
  'blobs.url',
  'context.compact',
  'context.compactions',
  'context.inspect',
  'context.summary',
  'context.usage',
  'frames.register',
  'knowledge.acceptOcrDownload',
  'knowledge.addFiles',
  'knowledge.addFolder',
  'knowledge.addLink',
  'knowledge.addRepo',
  'knowledge.chunk',
  'knowledge.connect',
  'knowledge.docs',
  'knowledge.get',
  'knowledge.list',
  'knowledge.remove',
  'knowledge.resume',
  'knowledge.retry',
  'knowledge.setHostCopy',
  'knowledge.setMediaReading',
  'knowledge.setUntrusted',
  'knowledge.sourceBrowse',
  'knowledge.sources',
  'knowledge.syncNow',
  'knowledge.updateSelection',
  'memory.acceptModelDownload',
  'memory.clear',
  'memory.consolidateNow',
  'memory.counts',
  'memory.create',
  'memory.delete',
  'memory.embeddingStatus',
  'memory.get',
  'memory.list',
  'memory.restoreRevision',
  'memory.resumeEmbedding',
  'memory.reviewImported',
  'memory.setEmbeddingModel',
  'memory.update',
  'profile.setAvatar',
  'skills.copy',
  'skills.create',
  'skills.delete',
  'skills.duplicate',
  'skills.effective',
  'skills.export',
  'skills.file',
  'skills.get',
  'skills.importCommit',
  'skills.importStage',
  'skills.list',
  'skills.move',
  'skills.resolveExternalEdit',
  'skills.restore',
  'skills.restoreVersion',
  'skills.setEnabled',
  'skills.trustScripts',
  'skills.update',
  'skills.usage',
  'uploads.append',
  'uploads.begin',
  'uploads.cancel',
  'uploads.commit',
  'uploads.fromPaths',
  'voice.allowMicrophone',
  'voice.capabilities',
  'voice.downloadModel',
  'voice.microphone',
  'voice.removeModel',
  'voice.setup',
  'voice.speak',
  'voice.transcribe',
]);

function cell(cases: RunCase[], path: string, leg: Leg) {
  const files = new Set<string>();
  const errors = new Set<string>();
  const counts = {
    called: 0,
    validated: 0,
    frames: 0,
    open: 0,
    empty: 0,
    unknownRow: 0,
    setup: 0,
    ignored: 0,
  };
  const applies = (call: Observation) =>
    call.leg === leg && call.path === path && call.result !== 'missing';
  for (const row of cases) {
    for (const call of row.calls) {
      if (!applies(call)) continue;
      if (row.state !== 'passed') {
        if (row.state === 'setup') counts.setup++;
        else counts.ignored++;
        continue;
      }
      files.add(row.file);
      counts.called++;
      if (call.result === 'output' || call.result === 'frame') counts.validated++;
      if (call.result === 'frame') counts.frames++;
      if (call.result === 'open') counts.open++;
      if (call.result === 'empty') counts.empty++;
      if (call.offered) counts.unknownRow++;
      if (call.code) errors.add(call.code);
    }
  }
  return {
    ...counts,
    m4: m4.has(path),
    m5: m5.has(path),
    m6: m6.has(path),
    files: [...files].sort(),
    errors: [...errors].sort(),
  };
}

export function coverageRows(paths: Iterable<string>, cases: RunCase[]) {
  return [...paths].sort().map((path) => ({
    path,
    mock: cell(cases, path, 'mock'),
    real: cell(cases, path, 'real'),
  }));
}

type Cell = ReturnType<typeof cell>;
type Row = ReturnType<typeof coverageRows>[number];

/**
 * A domain rejection is a case. A connection failure or an unread stream proves no shape, and
 * `rpc.not_found` counts only from a backend that offers the procedure (then the row is unknown).
 */
export function answered(data: Cell): boolean {
  return (
    data.validated > 0 ||
    data.unknownRow > 0 ||
    data.errors.some(
      (code) => code !== 'core.internal' && code !== 'core.unavailable' && code !== 'rpc.not_found',
    )
  );
}

/** The procedures without an answer on a leg that serves them. */
export const unanswered = (rows: Row[]): string[] =>
  rows
    .filter(({ path, real, mock }) => !answered(real) || !(answered(mock) || PHONE_ONLY.test(path)))
    .map(({ path }) => path);
