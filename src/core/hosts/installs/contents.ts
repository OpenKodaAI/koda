import { createHash } from 'node:crypto';
import {
  blobsOfContent,
  InstallContentV1Schema,
  type InstallContentV1,
} from '@koda/contracts/link/automations';
import type { WriteTx } from '../../db';
import { asKodaError, canonicalJson } from '../../kernel';
import type { Built, InstallsDeps } from './ports';
import type { Facts, InstallRow, InstallRows } from './rows';

/**
 * What the installs of a host are made of (L24b §5.33.4). It is put together again at each link and
 * after every change that may be in it, and its digest says whether the host has to hear of it. A
 * digest and not a copy is kept here, because everything in it is in the tables of this desktop.
 */

export interface Made {
  sha256: string;
  content: InstallContentV1;
  /** What has to be on the host before it. */
  files: string[];
}

function factsOf({ content, wants }: Built, before: Facts | undefined): Facts {
  const { spec, delegateTemplates } = content;
  const main = { agentId: content.template.agent.id, template: content.template };
  const given = [main, ...delegateTemplates].map(({ agentId, template }) => [
    agentId,
    {
      homeGrants: template.home,
      modelIds: template.models.map(({ modelId }) => modelId),
      runCapMicroUsd: template.budget.runCapMicroUsd,
      capBasis: template.budget.basis === 'billable' ? 'billed' : 'equivalent',
    } as const,
  ]);
  const agents = [spec.agentId, ...delegateTemplates.map(({ agentId }) => agentId)];
  return {
    refs: wants,
    agentIds: [...new Set(agents.filter((id) => id !== null))],
    given: { ...before?.given, ...Object.fromEntries(given) },
  };
}

export function createContents(
  deps: Pick<InstallsDeps, 'db' | 'clock' | 'logger' | 'blobs' | 'build'>,
  rows: InstallRows,
) {
  const { db, clock, blobs } = deps;
  /** The version that each install was looked at for, since something may have changed. */
  const looked = new Map<string, number>();
  const problems = new Map<string, string>();
  /** Only while one of its hosts is served. */
  const made = new Map<string, Made>();

  async function make(row: InstallRow): Promise<Made> {
    const { install_id: installId, automation_id: automationId, host_id: hostId } = row;
    const owner = rows.ownerOf(installId);
    const kept = new Set<string>();
    const built = await deps.build(
      { installId, automationId, hostId },
      {
        async keep(bytes) {
          const { id } = await blobs.put(bytes, owner);
          kept.add(id);
          return id;
        },
        again(id) {
          const isHere = rows.keeps(installId, id) && blobs.info(id)?.status === 'ok';
          if (isHere) kept.add(id);
          return isHere;
        },
      },
    );
    const content = InstallContentV1Schema.parse(built.content);
    const sha256 = createHash('sha256').update(canonicalJson(content)).digest('hex');
    const one = { sha256, content, files: blobsOfContent(content) };
    db.write((tx) => {
      const now = rows.get(installId);
      if (!now || now.desired === 'removed') return rows.keepFiles(tx, installId, new Set());
      if (now.rev_wanted !== content.spec.rev) return;
      rows.keepFiles(tx, installId, kept);
      const other = now.template_sha256 !== sha256;
      rows.patch(tx, installId, {
        ...{
          template_sha256: sha256,
          facts_json: JSON.stringify(factsOf(built, rows.factsOf(now))),
        },
        // Before the first call nothing has to be told apart from it.
        ...(other && now.install_sent_at !== null
          ? { generation: now.generation + 1, owed_at: now.owed_at ?? clock.now() }
          : {}),
      });
      made.set(installId, one);
      looked.set(installId, now.rev_wanted);
      problems.delete(installId);
    });
    return one;
  }

  return {
    /** What is in them may be another thing now. */
    changed: () => looked.clear(),
    problem: (installId: string) => problems.get(installId) ?? null,
    /**
     * Every install of the host that was not looked at since. One that fails keeps what it had.
     * True when there was one.
     */
    async refresh(hostId: string): Promise<boolean> {
      let any = false;
      for (const { install_id: id } of rows.ofHost(hostId)) {
        const row = rows.get(id);
        if (!row || row.desired === 'removed' || looked.get(id) === row.rev_wanted) continue;
        any = true;
        try {
          await make(row);
        } catch (error) {
          const { code } = asKodaError(error);
          deps.logger.warn('an install could not be made', { hostId, installId: id, code });
          looked.set(id, row.rev_wanted);
          problems.set(id, code);
          db.write((tx) => {
            if (rows.get(id))
              rows.patch(tx, id, { last_error: code, owed_at: row.owed_at ?? clock.now() });
          });
        }
      }
      return any;
    },
    /** For the host that asked for it. Undefined when it became another one in between. */
    async of(row: InstallRow): Promise<Made | undefined> {
      const one = made.get(row.install_id) ?? (await make(row));
      return one.sha256 === rows.get(row.install_id)?.template_sha256 ? one : undefined;
    },
    /** They can be large, and the next link makes them again. */
    release: () => made.clear(),
    forget(tx: WriteTx, installId: string): void {
      rows.keepFiles(tx, installId, new Set());
      tx.afterCommit(() => {
        for (const known of [looked, problems, made]) known.delete(installId);
      });
    },
  };
}
export type Contents = ReturnType<typeof createContents>;
