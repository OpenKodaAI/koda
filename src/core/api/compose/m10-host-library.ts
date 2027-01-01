import type { RunBundleV1 } from '@koda/contracts/link/run-bundle';
import type { WriteTx } from '../../db';
import type { Clock } from '../../kernel';
import { contentHash } from '../../memory';
import type { Blobs } from '../../storage';

/**
 * The skills and the pinned memories that a run takes with it (L24b §5.15, R4887). They are copies
 * to read. What an agent wants to keep goes to the desktop.
 */

type Skill = RunBundleV1['skills'][number];
type Owners = Pick<Blobs, 'addRef'>;

/** The files of one version never change, so a version that is here stays as it is. */
function writeSkill(
  tx: WriteTx,
  blobs: Owners,
  skill: Skill,
  agentId: string | null,
  text: string,
  now: number,
) {
  const { id, name, version, title, description, tools, files } = skill;
  tx.conn
    .prepare(
      `insert into skills (id, name, scope, agent_id, source, current_version, scripts_trusted,
         state, created_at, updated_at)
         values (@id, @name, @scope, @agentId, 'custom', @version, @trusted, 'active', @now, @now)
       on conflict (id) do update set name = @name, scope = @scope, agent_id = @agentId,
         source = 'custom', current_version = @version, scripts_trusted = @trusted,
         state = 'active', deleted_at = null, updated_at = @now`,
    )
    .run({
      ...{ id, name, version, agentId, now, trusted: skill.trusted ? 1 : 0 },
      scope: agentId === null ? 'global' : 'agent',
    });
  const added = tx.conn
    .prepare(
      `insert or ignore into skill_versions (skill_id, version, title, description, instructions,
         tools, files, author, created_at) values (?, ?, ?, ?, ?, ?, ?, 'user', ?)`,
    )
    .run(id, version, title, description, text, JSON.stringify(tools), JSON.stringify(files), now);
  if (added.changes)
    files.forEach(({ blobId }, i) =>
      blobs.addRef(tx, blobId, { kind: 'skill_file', id: `${id}:${version}:${i}` }),
    );
}

export function writeLibrary(
  { clock, blobs }: { clock: Clock; blobs: Owners },
  tx: WriteTx,
  { agent, skills, memory }: RunBundleV1,
  textOf: (blobId: string) => string,
): void {
  const now = clock.now();
  const names = JSON.stringify(skills.map(({ id }) => id));
  const { conn } = tx;
  conn
    .prepare('delete from skills where agent_id = ? and id not in (select value from json_each(?))')
    .run(agent.id, names);
  const others = conn.prepare(
    `insert or ignore into agent_disabled_skills (agent_id, skill_id)
       select id, ? from agents where id <> ?`,
  );
  for (const skill of skills) {
    const mine = skill.scope === 'agent';
    const known = conn.prepare('select 1 from skills where id = ?').get(skill.id) !== undefined;
    writeSkill(tx, blobs, skill, mine ? agent.id : null, textOf(skill.instructions), now);
    // An agent that was here before has not been given this one.
    if (!known && !mine) others.run(skill.id, agent.id);
  }
  conn.prepare('delete from agent_disabled_skills where agent_id = ?').run(agent.id);
  conn
    .prepare(
      `insert into agent_disabled_skills (agent_id, skill_id) select ?, id from skills
        where agent_id is null and id not in (select value from json_each(?))`,
    )
    .run(agent.id, names);

  conn.prepare("delete from memories where agent_id = ? or scope = 'workspace'").run(agent.id);
  const note = conn.prepare(
    `insert or replace into memories (id, scope, agent_id, kind, title, content, source, pinned,
       status, content_hash, tainted, created_at, updated_at)
     values (?, ?, ?, ?, ?, ?, 'user', 1, 'active', ?, ?, ?, ?)`,
  );
  for (const m of memory) {
    const owner = m.scope === 'agent' ? agent.id : null;
    const { id, scope, kind, title, content } = m;
    note.run(id, scope, owner, kind, title, content, contentHash(m), m.tainted ? 1 : 0, now, now);
  }
}
