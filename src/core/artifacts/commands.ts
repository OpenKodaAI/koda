import { basename, dirname, join } from 'node:path';
import { isOpenableExternalUrl } from '@koda/contracts/security/external-url';
import { KodaError } from '../kernel';
import { fingerprintOf, sha256Hex } from '../workspace';
import type { ArtifactCatalog } from './catalog';
import { classify, openAction, safeName } from './file-types';
import { existing, renameFile } from './io';
import {
  readBytes,
  checkRegisteredFile,
  fileKey,
  forbidden,
  recheck,
  rootFor,
  withFile,
} from './paths';
import type { ArtifactBridge, ArtifactDeps } from './ports';
import { inspectFile } from './office';
import type { Row } from './rows';
import { tree } from './tree';

async function ask(bridge: ArtifactBridge, path: string, action: 'confirm' | 'workbook') {
  if (action === 'workbook') return bridge.confirmWorkbook(path);
  return (await bridge.confirmPage(path)) ? 'open' : 'cancel';
}
function shortcut(data: Buffer) {
  const parsed = JSON.parse(data.toString('utf8')) as { url?: unknown };
  const value = parsed.url;
  if (typeof value !== 'string' || !isOpenableExternalUrl(value, 'link')) forbidden();
  const target = new URL(value);
  if (
    target.protocol !== 'https:' ||
    !['drive.google.com', 'docs.google.com'].includes(target.hostname)
  )
    forbidden();
  return target.href;
}

export function localFiles(deps: ArtifactDeps, app: ArtifactCatalog) {
  async function locate(row: Row, access: 'read' | 'write', renamed?: string, limit?: number) {
    if (row.state !== 'present') throw new KodaError('artifact.missing');
    const root = await rootFor(deps, row.agent_id, row);
    if (!(await tree(deps, root.path).allowed(row.path))) forbidden();
    const details = await withFile(
      deps,
      root.path,
      row.path,
      async (file) => {
        checkRegisteredFile(deps, row, root, file.stat);
        if (limit !== undefined && file.stat.size > limit) forbidden();
        const bytes = limit === undefined ? undefined : await readBytes(file, limit);
        const hash = bytes ? sha256Hex(bytes) : await fingerprintOf(file.fh);
        const name = renamed ?? basename(row.path);
        const { mime, flags, header } = await inspectFile(deps, file, name);
        await recheck(deps, file, hash);
        return {
          bytes,
          hash,
          stat: file.stat,
          header,
          name,
          mime,
          executable: Boolean(flags.executable),
        };
      },
      access,
    );
    return { ...details, root };
  }
  async function reconcile(row: Row, check: () => void) {
    const root = await rootFor(deps, row.agent_id, row);
    const current = await existing(deps, root.path, row.path);
    if (!current) {
      app.scans.missing(row);
      return;
    }
    if (root.path !== deps.agents.output(row.agent_id)) forbidden();
    await deps.accounting.ensureMeasured(row.agent_id);
    const updated = await app.tracked.observe({
      root,
      input: { agentId: row.agent_id, path: row.path, author: 'external' },
      previous: row,
      scan: true,
      liveDelta: current.stat.size - row.size_bytes,
      check,
    });
    if (!updated) app.scans.missing(row);
  }
  async function confirm(
    row: Row,
    action: 'confirm' | 'workbook',
    bridge: ArtifactBridge,
    info: Awaited<ReturnType<typeof locate>>,
    check: () => void,
  ) {
    const choice = await ask(bridge, row.path, action);
    if (choice === 'cancel') return;
    const fresh = await locate(row, 'read');
    if (
      fresh.hash !== info.hash ||
      fileKey(fresh.stat) !== fileKey(info.stat) ||
      openAction(fresh.name, fresh.mime, fresh.executable) !== action
    )
      forbidden();
    check();
    if (choice === 'reveal') return bridge.reveal(row.path);
    return bridge.open(row.path);
  }
  async function show(row: Row, reveal: boolean, check: () => void) {
    const bridge = deps.bridge;
    if (!bridge) throw new KodaError('rpc.forbidden');
    const info = await locate(row, 'read');
    if (info.hash !== row.content_hash) {
      await reconcile(row, check);
      return;
    }
    const action = reveal ? 'reveal' : openAction(info.name, info.mime, info.executable);
    check();
    if (action === 'reveal') return bridge.reveal(row.path);
    if (action === 'url') return bridge.openUrl(shortcut(info.header));
    if (action === 'confirm' || action === 'workbook')
      return confirm(row, action, bridge, info, check);
    await bridge.open(row.path);
  }

  async function rename(row: Row, title: string, check: () => void) {
    if (!safeName(title)) throw new KodaError('artifact.name_invalid');
    const info = await locate(row, 'write', title);
    if (info.hash !== row.content_hash) throw new KodaError('artifact.restore_conflict');
    if (!classify(title, info.mime)) throw new KodaError('artifact.name_invalid');
    const target = join(dirname(row.path), title);
    if (!(await tree(deps, info.root.path).allowed(target))) forbidden();
    await deps.accounting.ensureMeasured(row.agent_id);
    check();
    await renameFile(deps, info.root.path, row, target, info);
    return app.tracked.required({
      root: info.root,
      previous: row,
      input: { agentId: row.agent_id, path: target, author: 'user', summary: row.summary },
      check,
    });
  }
  return { show, rename, locate };
}
