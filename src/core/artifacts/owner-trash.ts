import type { ArtifactCatalog } from './catalog';
import type { ArtifactDeps } from './ports';
import type { Row } from './rows';
import { existing, type Existing } from './io';
import { fileKey, forbidden, proof, rootFor } from './paths';
import { tree } from './tree';

type Move = (
  row: Row,
  root: string,
  file: Existing,
  check: () => void,
  cascade: boolean,
) => Promise<void>;

export function ownerTrash(deps: ArtifactDeps, app: ArtifactCatalog, move: Move) {
  const { conn } = deps.db;
  const deleting = conn.prepare("select 1 from agents where id=? and state='deleting'");
  const present = conn.prepare(
    "select * from artifacts where agent_id=? and state='present' and host_id is null",
  );

  async function one(row: Row) {
    const root = await rootFor(deps, row.agent_id, row);
    if (!root.key || root.path !== row.registered_root || root.key !== row.registered_root_key)
      forbidden();
    const binding = proof(row, root);
    const check = () => {
      const current = app.db.get(row.id);
      if (
        !deleting.get(row.agent_id) ||
        current.agent_id !== row.agent_id ||
        current.state !== 'present' ||
        !current.registered_proof ||
        current.registered_proof !== row.registered_proof ||
        !deps.authority.accepts(binding, current.registered_proof)
      )
        forbidden();
    };
    check();
    if (!deps.bridge && !deps.authority.issue(binding)) forbidden();
    if (!(await tree(deps, root.path).allowed(row.path))) forbidden();
    const file = await existing(deps, root.path, row.path);
    if (!file) return;
    if (!row.file_key || fileKey(file.stat) !== row.file_key || file.hash !== row.content_hash)
      forbidden();
    await move(row, root.path, file, check, true);
  }
  return async (agentId: string) => {
    if (!deleting.get(agentId)) return;
    for (const row of present.all(agentId) as Row[]) {
      try {
        await one(row);
      } catch {
        deps.logger.warn('artifact left in place during agent deletion', {
          agentId,
          artifactId: row.id,
        });
      }
    }
  };
}
