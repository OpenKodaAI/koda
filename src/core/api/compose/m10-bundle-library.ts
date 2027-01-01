import { MemoryTextSchema } from '@koda/contracts/entities/memory';
import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { Db } from '../../db';
import type { MemoryModule } from '../../memory';
import type { SkillsModule } from '../../skills';

const MemoryWords = MemoryTextSchema.pick({ title: true, content: true });

/** The skills that a run may load on a host and the memories that are always with it (R4887). */
export function bundleLibrary(deps: {
  skills: Pick<SkillsModule, 'carried'>;
  memory: Pick<MemoryModule, 'pins'>;
  db: Db;
}) {
  const words = deps.db.conn.prepare('select title, content from memories where id = ?');
  return {
    async skills(
      agentId: string,
      external: boolean,
      keep: (bytes: Uint8Array) => Promise<string>,
    ): Promise<RunBundleV1['skills']> {
      const out: RunBundleV1['skills'] = [];
      for (const { skill, files } of deps.skills.carried(agentId, external ? { external } : {})) {
        const { id, name, title, description, tools, version, scriptsTrusted: trusted } = skill;
        out.push({
          ...{ id, name, title, description, tools, version, trusted },
          scope: skill.scope === 'agent' ? 'agent' : 'library',
          instructions: await keep(Buffer.from(skill.instructions, 'utf8')),
          files: files.map(({ path, blobId, sizeBytes, executable, script }) => ({
            ...{ path, blobId, sizeBytes, executable, script },
          })),
        });
      }
      return out;
    },
    /**
     * The ones the desktop itself would put before this run, in the words of the person. Without a
     * run they are those of the agent, and the host hides what the request may not see.
     */
    memory: (agentId: string, runId?: string): RunBundleV1['memory'] =>
      deps.memory
        .pins(agentId, runId === undefined ? undefined : { runId })
        .map(({ id, scope, kind, tainted, reviewedAt }) => ({
          ...{ id, scope, kind, ...MemoryWords.parse(words.get(id)) },
          // The host marks it as untrusted, as this Core does.
          tainted: tainted && reviewedAt === null,
        })),
  };
}
