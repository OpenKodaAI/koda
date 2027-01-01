import type { TerminalDeps } from './ports';

/** Calls `changed` after each change of a background job of a shell. */
export function onJobs(d: Pick<TerminalDeps, 'db' | 'bus'>, changed: () => void): () => void {
  const news = d.db.conn.prepare(
    "select 1 from change_feed where change_seq>? and topic='jobs' limit 1",
  );
  let last = Number(d.db.conn.prepare('select max(change_seq) from change_feed').pluck().get());
  return d.bus.on('feed.appended', ({ head }) => {
    const previous = last;
    last = head;
    if (news.get(previous)) changed();
  });
}
