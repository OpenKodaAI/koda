import { idSchema } from '@koda/contracts/schemas/ids';
import { DiffNoteSchema } from '@koda/contracts/entities/code';
import { KodaError, toIso } from '../../kernel';
import type { ProjectService } from '../ports';
import type { Catalog } from './catalog';
import type { ProjectsDeps } from './ports';
import { commands, exclusive } from './shared';
export function listNotes(d: ProjectsDeps, scope: string) {
  const rows = d.db.conn
    .prepare(
      'select n.*,a.name as agent from review_notes n left join agents a on n.author_agent_id=a.id where scope=? order by n.created_at,n.id limit 10000',
    )
    .all(scope) as Record<string, string | number | null>[];
  return rows.map((r) =>
    DiffNoteSchema.parse({
      scope,
      id: r.id,
      body: d.redact(String(r.body)),
      path: r.path,
      line: r.line,
      side: r.side,
      at: toIso(Number(r.created_at)),
      commitSha: r.commit_sha ?? undefined,
      author: {
        kind: r.author_kind,
        name: r.agent ?? r.author_agent_id ?? d.userName(),
        agentId: r.author_agent_id ?? undefined,
      },
      sentToAgent: r.sent_at !== null,
    }),
  );
}
export function notes(
  d: ProjectsDeps,
  c: Catalog,
): Pick<ProjectService, 'listNotes' | 'addNote' | 'deleteNote' | 'sendNotes'> {
  const sends = exclusive();
  function target(scope: string) {
    if (!scope.startsWith('pr:')) return { repo: c.row(c.tree(scope).repo_id), tree: scope };
    return { repo: c.row(scope.slice(3, scope.indexOf('#'))), tree: undefined };
  }
  return {
    listNotes({ scope }) {
      target(scope);
      return listNotes(d, scope);
    },
    async addNote({ scope, path, line, side, body }, { signal }) {
      const { repo, tree } = target(scope);
      d.git.validate(path, 'path');
      const id = d.ids.next('rvn');
      let sha: string | null = null;
      if (tree) {
        const head = await commands(
          d,
          c.checkout(tree).root,
          signal,
        )(['rev-parse', '--verify', '--quiet', 'HEAD'], { acceptExit: [0, 1] });
        if (!head.exitCode) sha = d.git.oid(head.text, repo.object_format);
      } else {
        const account = d.forge.cacheScope(repo.id);
        if (account) {
          const cached = d.db.conn
            .prepare("select head_sha from forge_objects where repo_id=? and kind='pull' and key=?")
            .pluck()
            .get(repo.id, account + ':' + scope.split('#')[1]);
          if (typeof cached === 'string') sha = d.git.oid(cached, repo.object_format);
        }
      }
      return d.db.write((tx) => {
        target(scope);
        if (listNotes(d, scope).length >= 10000) throw new KodaError('rpc.invalid_input');
        tx.conn
          .prepare(
            "insert into review_notes(id,scope,path,line,side,body,author_kind,created_at,commit_sha) values(?,?,?,?,?,?,'human',?,?)",
          )
          .run(id, scope, path, line, side, d.redact(body), d.clock.now(), sha);
        return {
          value: DiffNoteSchema.parse(listNotes(d, scope).find((n) => n.id === id)),
          changeSeq: c.feed(tx, repo.id, tree),
        };
      });
    },
    deleteNote({ id }) {
      return d.db.write((tx) => {
        const scope = tx.conn.prepare('select scope from review_notes where id=?').pluck().get(id);
        if (typeof scope !== 'string') throw new KodaError('rpc.invalid_input');
        const { repo, tree } = target(scope);
        tx.conn.prepare('delete from review_notes where id=?').run(id);
        return { value: { ok: true as const }, changeSeq: c.feed(tx, repo.id, tree) };
      });
    },
    sendNotes({ scope, noteIds }, caller) {
      return sends.run(scope, async () => {
        const { repo, tree } = target(scope);
        const ids = new Set(noteIds);
        const selected = listNotes(d, scope).filter((n) => ids.has(n.id));
        if (ids.size !== selected.length) throw new KodaError('rpc.invalid_input');
        d.db.writeDurable(() => {});
        const sessionId = idSchema('ses').parse(await d.sendNotes(scope, selected, caller));
        return d.db.write((tx) => {
          const mark = tx.conn.prepare(
            'update review_notes set sent_at=?,sent_session_id=? where id=? and scope=?',
          );
          for (const id of ids) mark.run(d.clock.now(), sessionId, id, scope);
          return { value: { sessionId }, changeSeq: c.feed(tx, repo.id, tree) };
        });
      });
    },
  };
}
