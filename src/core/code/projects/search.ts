import * as z from 'zod';
import { idSchema } from '@koda/contracts/schemas/ids';
import { CodeLabelSchema } from '@koda/contracts/entities/code';
import type { Db } from '../../db';
import type { SearchSource } from '../../search';

const repo = z.strictObject({
  name: CodeLabelSchema,
  owner: CodeLabelSchema,
  git: z.int(),
  updatedAt: z.int(),
});

export function projectSearch(db: Pick<Db, 'conn'>): SearchSource {
  const ids = db.conn.prepare('select id from repos order by id').pluck();
  const lookup = db.conn.prepare(
    'select name,owner,git,updated_at as updatedAt from repos where id=?',
  );
  const branches = db.conn
    .prepare(
      "select distinct branch from worktrees where repo_id=? and state='ready' order by branch limit 50",
    )
    .pluck();
  return {
    kind: 'repo',
    topic: 'repos',
    *entityIds() {
      for (const id of ids.all()) yield idSchema('rep').parse(id);
    },
    document(id) {
      const row = lookup.get(id);
      if (!row) return null;
      const { name, owner, git, updatedAt } = repo.parse(row);
      return {
        title: git ? owner + '/' + name : name,
        keywords: git ? z.array(CodeLabelSchema).parse(branches.all(id)).join(' ') : '',
        body: '',
        hidden: false,
        parentId: null,
        updatedAt,
      };
    },
  };
}
