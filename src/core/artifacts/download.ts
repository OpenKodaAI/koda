import { Readable } from 'node:stream';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import { fingerprintOf } from '../workspace';
import { stream } from './io';
import { checkRegisteredFile, forbidden, recheck, rootFor, withFile } from './paths';
import type { ArtifactDeps } from './ports';
import { inspectFile } from './office';
import type { Row, Version } from './rows';
import { tree } from './tree';

export async function temporaryDownload(
  deps: ArtifactDeps,
  row: Row,
  version: Version,
  principal: Principal,
  check: () => void,
) {
  if (row.state !== 'present' || version.version !== row.current_version)
    throw new KodaError('artifact.no_version_copy');
  const root = await rootFor(deps, row.agent_id, row);
  if (!(await tree(deps, root.path).allowed(row.path))) forbidden();
  return withFile(deps, root.path, row.path, async (file) => {
    checkRegisteredFile(deps, row, root, file.stat);
    const hash = await fingerprintOf(file.fh);
    if (hash !== version.content_hash || file.stat.size !== version.size_bytes) forbidden();
    const { mime } = await inspectFile(deps, file, row.title);
    const source = Readable.from(
      (async function* () {
        yield* stream(file);
        await recheck(deps, file, hash);
        check();
      })(),
      { objectMode: false },
    );
    try {
      check();
      const id = await deps.download({
        artifactId: row.id,
        version: version.version,
        principal,
        source,
        hash,
        size: file.stat.size,
        mime,
      });
      if (id !== 'blb_' + hash) forbidden();
      return id;
    } finally {
      source.destroy();
    }
  });
}
