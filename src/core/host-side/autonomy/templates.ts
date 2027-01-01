import { createHash } from 'node:crypto';
import type { Id } from '@koda/contracts/ids';
import type { BundleModel, RunBundleV1, RunTemplateV1 } from '@koda/contracts/link/run-bundle';
import type { WriteTx } from '../../db';
import { canonicalJson, KodaError } from '../../kernel';
import { chainRows } from '../runs';
import type { AutonomyDeps } from './ports';
import { underPolicy } from './policy';
import type { AutonomyState } from './state';

/**
 * An installed template is a bundle without a run (L24b §5.33.2). It gets the run, the conversation
 * and the newest policy here, and then takes the same way as a bundle that the desktop sent.
 */

const CHAIN: ReadonlySet<BundleModel['role']> = new Set(['primary', 'fallback']);

export interface Prepared {
  chain: BundleModel[];
  /** Models of the template that do not answer from this computer. */
  unreachable: string[];
  write(tx: WriteTx): void;
}

export function createTemplates(
  deps: Pick<AutonomyDeps, 'ids' | 'snapshot'>,
  state: AutonomyState,
) {
  const { ids, snapshot } = deps;

  /** Undefined when the policy does not know the agent. */
  function bundleOf(
    template: RunTemplateV1,
    conversationId: string,
    run: RunBundleV1['run'],
  ): RunBundleV1 | undefined {
    const policy = state.get('policy');
    const session: RunBundleV1['session'] = {
      conversationId: conversationId as Id<'cnv'>,
      ...{ hostSessionId: null, seed: 'none', nextOrd: 1, autoCompact: 'inherit' },
    };
    return policy && underPolicy(template, { run, session }, policy);
  }

  return {
    bundleOf,
    /**
     * Everything that a transaction cannot ask. Undefined when none of its models answers. The
     * run is not known yet, and nothing that is written here is about it.
     */
    async prepare(template: RunTemplateV1, conversationId: string): Promise<Prepared | undefined> {
      const asked = template.models.filter(({ role }) => CHAIN.has(role));
      const reached = await snapshot.reach(asked, template.logins);
      const chain = asked.filter(({ modelId }) => reached.has(modelId));
      if (!chain.length) return undefined;
      const bundle = bundleOf(template, conversationId, {
        ...{ id: ids.next('run'), trigger: 'automation', unattended: true },
        ...{ principal: 'system', instructionSource: 'owner' },
        input: { messageId: ids.next('msg'), author: 'system', blocks: [], attachments: [] },
      });
      if (!bundle) throw new KodaError('agent.not_found', { params: { id: template.agent.id } });
      const lost = asked.filter(({ modelId }) => !reached.has(modelId));
      return {
        chain,
        unreachable: [...new Set(lost.map(({ modelId }) => modelId))],
        write: await snapshot.prepare(bundle, chain),
      };
    },
    /** What the run works with, in the row that `onQueued` made for it. */
    keep(tx: WriteTx, runId: string, bundle: RunBundleV1, chain: readonly BundleModel[]): void {
      const text = canonicalJson(bundle);
      tx.conn
        .prepare(
          'update link_runs set bundle_json = ?, bundle_sha256 = ?, models_json = ? where run_id = ?',
        )
        .run(
          ...[text, createHash('sha256').update(text).digest('hex')],
          ...[JSON.stringify(chainRows(chain, bundle.logins)), runId],
        );
    },
  };
}
export type Templates = ReturnType<typeof createTemplates>;
