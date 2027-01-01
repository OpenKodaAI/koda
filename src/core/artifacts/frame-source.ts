import { dirname, relative, sep } from 'node:path';
import { KodaError } from '../kernel';
import type { ArtifactDeps, ArtifactSnapshot, ArtifactFile, FrameFile } from './ports';
import { forbidden, readBytes, recheck, rootFor, sameFile, withFile } from './paths';
import type { Row, Version } from './rows';
import { tree } from './tree';
import { stream } from './io';

/** Only the entry blob comes from history. Enumerate allowed siblings at mint time. */
export function snapshot(
  deps: ArtifactDeps,
  row: Row,
  version: Version,
  view: ArtifactSnapshot['artifact'],
  check: () => void,
): ArtifactSnapshot {
  if (row.type !== 'page') throw new KodaError('artifact.not_page');
  if (!version.blob_id) throw new KodaError('artifact.no_version_copy');
  const visible = deps.db.conn.prepare(
    "select 1 from artifacts where id=? and agent_id=? and state!='deleted' and type='page'",
  );
  function active() {
    check();
    if (!visible.get(row.id, row.agent_id)) forbidden();
  }
  return {
    check: active,
    artifact: view,
    version: version.version,
    blobId: version.blob_id,
    async *files() {
      if (row.host_id) return;
      const { path: root } = await rootFor(deps, row.agent_id, row);
      const dir = dirname(row.path);
      const output = tree(deps, root);
      if (!(await output.allowed(row.path))) forbidden();
      let count = 1;
      for await (const path of output.walk(dir, Infinity, true)) {
        if (path === row.path) continue;
        if (count >= 2000) return;
        const stat = await output.statOf(path);
        if (!stat) continue;
        check();
        count++;
        async function use<T>(run: (file: ArtifactFile) => Promise<T>) {
          active();
          if (!stat || !(await tree(deps, root).allowed(path))) forbidden();
          return withFile(deps, root, path, async (file) => {
            if (!sameFile(stat, file.stat)) forbidden();
            const data = await run(file);
            await recheck(deps, file);
            active();
            return data;
          });
        }
        yield {
          name: relative(dir, path).split(sep).join('/'),
          size: stat.size,
          async read(limit) {
            if (stat.size > limit) forbidden();
            return use((file) => readBytes(file, limit));
          },
          copy(append) {
            return use(async (file) => {
              for await (const chunk of stream(file)) {
                if (!(chunk instanceof Uint8Array)) forbidden();
                active();
                await append(chunk);
              }
            });
          },
        } satisfies FrameFile;
      }
    },
  };
}
