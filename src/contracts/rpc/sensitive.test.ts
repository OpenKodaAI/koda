import {
  getEventIteratorSchemaDetails,
  isContractProcedure,
  type AnyContractProcedure,
} from '@orpc/contract';
import { describe, expect, it } from 'vitest';
import type * as z from 'zod';
import { carriesSecretValue } from '../entities/vault';
import { resolveMeta, type ProcedureMeta } from '../procedure-meta';
import { contract } from './index';
import { meta } from './meta';

/** L03 §3: the procedures whose input or output carries a secret value or a passphrase. */
const L03_SENSITIVE = [
  'vault.setup',
  'vault.unlock',
  'vault.setRecoveryPassphrase',
  'vault.rekey',
  'secrets.set',
  'secrets.reveal',
  'secrets.copy',
  'secrets.submitRequested',
  'agents.importReviews',
  'agents.importStage',
  'app.pickGrants',
  'artifacts.content',
  'artifacts.frameUrl',
  'blobs.read',
  'frames.register',
  'knowledge.addFolder',
  'knowledge.addRepo',
  'mcp.scanImports',
  'mcp.createServer',
  'mcp.updateServer',
  'mcp.testDraft',
  'mcp.startAuth',
  'mcp.provideAuthClient',
  'mcp.readResource',
  'mcp.getPrompt',
  'mcp.applyImport',
  'mcp.respondElicitation',
  'mcp.appAvailable',
  'mcp.appToolCall',
  'mcp.authFlow',
  'integrations.takeCopied',
  'integrations.startConnect',
  'integrations.setApiCredential',
  'integrations.setAllowOnHosts',
  'integrations.connectFlow',
  'skills.file',
  'skills.importStage',
  'uploads.append',
  'uploads.fromPaths',
  'code.getRepo',
  'code.addProject',
  'code.createGitProfile',
  'code.updateGitProfile',
  'code.removeGitProfile',
  'code.restoreGitProfiles',
  'code.dispatchWorkflow',
  'code.createTerminal',
  'code.restartTerminal',
  'code.writeTerminal',
  'code.attachTerminal',
  'code.jobLog',
  'code.explanation',
  'runtimes.setPath',
  'runtimes.addAcpAgent',
  'runtimes.trustAcpAgent',
  'runtimes.signIn',
  // M7: webhook addresses and secrets, run payloads, pairing codes, words of messages
  'automations.get',
  'automations.runNow',
  'automations.revealWebhookSecret',
  'automations.rotateWebhookSecret',
  'automations.setWebhookSecret',
  'eventSubscriptions.list',
  'eventSubscriptions.register',
  'eventSubscriptions.setSecret',
  'eventSubscriptions.verify',
  'bridge.startPairing',
  'workers.continue',
  'search.inConversation',
  // M9: pictures of a page or of the screen, and what the person types in a take-over
  'computer.live',
  'computer.sessions.frames',
  'computer.takeover.input',
  'computer.takeover.view',
  // M10: the pairing code, digits and proofs of a device, push addresses, host variables
  'remote.verify',
  'remote.pairing.start',
  'remote.pairing.claim',
  'remote.pairing.result',
  'remote.push.subscribe',
  'hosts.get',
  'hosts.create',
  'hosts.update',
  'hosts.test',
];

function procedures(router: object, prefix = ''): [string, AnyContractProcedure][] {
  return Object.entries(router).flatMap(([key, value]: [string, unknown]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isContractProcedure(value)) return [[path, value] as [string, AnyContractProcedure]];
    return typeof value === 'object' && value !== null ? procedures(value, path) : [];
  });
}

/** A Zod schema, or an event iterator's yield and return schemas (streams). */
function carries(schema: unknown): boolean {
  if (schema === undefined) return false;
  if (typeof schema === 'object' && schema !== null && '_zod' in schema)
    return carriesSecretValue(schema as z.core.$ZodType);
  const stream = getEventIteratorSchemaDetails(
    schema as Parameters<typeof getEventIteratorSchemaDetails>[0],
  );
  if (!stream) throw new Error('unknown schema kind');
  return carries(stream.yields) || carries(stream.returns);
}

const all: Record<string, ProcedureMeta> = meta;

describe('sensitive procedures (L03 §3, AC 46)', () => {
  const list = procedures(contract);

  it('marks every procedure whose input or output carries a secret value or passphrase', () => {
    const unmarked = list
      .filter(([, p]) => carries(p['~orpc'].inputSchema) || carries(p['~orpc'].outputSchema))
      .map(([path]) => path)
      .filter(
        (path) =>
          !resolveMeta(all[path] ?? { kind: 'query', access: 'local-only', since: '0' }).sensitive,
      );
    expect(unmarked).toEqual([]);
  });

  it('finds the secret fields it checks for (the walk is not vacuous)', () => {
    const carrying = list
      .filter(([, p]) => carries(p['~orpc'].inputSchema) || carries(p['~orpc'].outputSchema))
      .map(([path]) => path);
    expect(carrying).toEqual(
      expect.arrayContaining(['vault.setup', 'secrets.set', 'secrets.reveal']),
    );
  });

  it('marks exactly the L03 §3 list as sensitive', () => {
    const marked = Object.entries(all)
      .filter(([, m]) => resolveMeta(m).sensitive)
      .map(([path]) => path);
    expect(marked.sort()).toEqual([...L03_SENSITIVE].sort());
  });
});
