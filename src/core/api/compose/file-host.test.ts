import { exactDropIdentity } from '@koda/contracts/host-bridge';
import {
  mkdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  lstatSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { tempDir } from '../../kernel/testing';
import { fakeHostBridge } from '../testing';
import { fileHost } from './file-host';

const client = { clientId: 'sender', kind: 'desktop', principal: 'local-desktop' } as const;
function setup() {
  const deps = {
    paths: { grant: vi.fn(() => ['a'.repeat(22)]) },
    allowed: vi.fn(() => true),
    resolveBlob: vi.fn(async () => null),
    resolveFrame: vi.fn(async () => null),
    resolveMcp: vi.fn(async () => null),
  };
  return { ...fileHost(deps), deps };
}

it('L28 AC 12 / L03 AC 27: bind the temporary Git fixture only to a live attach client', async ({
  onTestFinished,
}) => {
  const { deps } = setup();
  const home = tempDir();
  onTestFinished(home.cleanup);
  const path = join(realpathSync(home.path), 'contract-repo');
  mkdirSync(path);
  const attach = { ...client, kind: 'dev-attach' } as const;
  const revokeClient = vi.fn();
  const app = fileHost({
    ...deps,
    paths: { ...deps.paths, revokeClient },
    testCodeHome: home.path,
  });
  const { pickGrants } = app.picker(undefined, () => 27);
  const pick = () => pickGrants({ kind: 'directory' }, attach);
  const absent = { code: 'core.no_host' };
  await expect(pick()).rejects.toMatchObject(absent);
  app.recordClient('connected', attach);
  await expect(pickGrants({ kind: 'file' }, attach)).rejects.toMatchObject(absent);
  await expect(
    pickGrants({ kind: 'directory' }, { ...attach, principal: 'device:unrelated' }),
  ).rejects.toMatchObject({ code: 'rpc.forbidden' });
  await expect(
    app.call('frames.resolve', { clientId: client.clientId, id: 'b'.repeat(32) }),
  ).resolves.toBeNull();
  expect(deps.resolveMcp).not.toHaveBeenCalled();
  const stale = pick();
  app.recordClient('disconnected', attach);
  app.recordClient('connected', attach);
  await expect(stale).rejects.toMatchObject({ code: 'path.grant_invalid' });
  expect(deps.paths.grant).not.toHaveBeenCalled();
  expect(await pick()).toEqual({ value: { grants: ['a'.repeat(22)] }, changeSeq: 27 });
  expect(deps.paths.grant).toHaveBeenCalledWith(
    [expect.objectContaining({ path, kind: 'directory' })],
    client.clientId,
  );
  app.recordClient('disconnected', attach);
  expect(revokeClient).toHaveBeenCalledWith(client.clientId);
  await expect(pick()).rejects.toMatchObject(absent);
  app.recordClient('connected', attach);
  renameSync(path, path + '-moved');
  symlinkSync(path + '-moved', path, 'junction');
  await expect(pick()).rejects.toMatchObject({ code: 'path.grant_invalid' });
  expect(deps.paths.grant).toHaveBeenCalledTimes(1);
});
it('L03 AC 27: accepts the complete live desktop drop or issues no grants', async ({
  onTestFinished,
}) => {
  const { call, recordClient, deps } = setup();
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const file = join(dir.path, 'attach.md');
  writeFileSync(file, 'text');
  const identity = exactDropIdentity(lstatSync(file, { bigint: true }));
  const { size } = identity;
  const request = { paths: [file], clientId: client.clientId };
  const grant = () => call('paths.grant', { ...request, identities: [identity] });
  const error = { code: 'path.grant_invalid' };
  recordClient('connected', { ...client, kind: 'dev-attach' });
  await expect(grant()).rejects.toMatchObject(error);
  recordClient('connected', client);
  await expect(call('paths.grant', request)).rejects.toMatchObject(error);
  await expect(
    call('paths.grant', {
      ...request,
      paths: [file, file],
      identities: [identity, { ...identity, size: size + 1 }],
    }),
  ).rejects.toMatchObject(error);
  deps.allowed.mockReturnValueOnce(false);
  await expect(grant()).rejects.toMatchObject(error);
  const stale = grant();
  recordClient('disconnected', client);
  recordClient('connected', client);
  await expect(stale).rejects.toMatchObject(error);
  expect(deps.paths.grant).not.toHaveBeenCalled();
  await expect(grant()).resolves.toEqual({ tokens: ['a'.repeat(22)] });
  expect(deps.paths.grant).toHaveBeenCalledWith(
    [{ path: file, kind: 'file', identity }],
    client.clientId,
  );
});
it('only an active desktop port may resolve a frame and an obsolete reader gets no bytes', async () => {
  const { call, recordClient, deps } = setup();
  const id = 'b'.repeat(32);
  const clientId = client.clientId;
  await expect(call('frames.resolve', { id, clientId })).resolves.toBeNull();
  recordClient('connected', client);
  await expect(call('frames.resolve', { id })).resolves.toBeNull();
  expect(deps.resolveMcp).not.toHaveBeenCalled();
  await expect(call('frames.resolve', { id, clientId })).resolves.toBeNull();
  expect(deps.resolveMcp).toHaveBeenCalledWith({ id, clientId });
  await expect(call('blobs.resolve', { id })).rejects.toMatchObject({ code: 'rpc.invalid_input' });
  expect(deps.resolveBlob).not.toHaveBeenCalled();
  const frame = vi.fn(async () => ({ size: 1, mime: 'text/plain', data: 'YQ==' }));
  const host = fileHost({ ...deps, resolveFrame: frame });
  host.recordClient('connected', client);
  const reading = host.call('artifacts.resolveFrame', { token: id, clientId, path: 'index.html' });
  host.clear();
  await expect(reading).resolves.toBeNull();
  expect(frame).toHaveBeenCalledOnce();
});

it('L26 §3: the picker returns only grants, respects cancellation and verifies the selected kind', async ({
  onTestFinished,
}) => {
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const path = join(dir.path, 'memo.txt');
  writeFileSync(path, 'memo');
  const { deps, picker, recordClient } = setup();
  const select = vi.fn(() => ({ paths: [path] }));
  const host = fakeHostBridge({
    'os.pickFiles': select,
    'os.pickFolder': () => ({ path: dir.path }),
  });
  const app = picker(host, () => 42);
  const pick = () => app.pickGrants({ kind: 'file', multiple: true }, client);
  await expect(
    picker(undefined, () => 42).pickGrants({ kind: 'directory' }, client),
  ).rejects.toMatchObject({ code: 'core.no_host' });
  await expect(pick()).rejects.toMatchObject({ code: 'path.grant_invalid' });
  expect(select).not.toHaveBeenCalled();
  recordClient('connected', client);
  expect(await pick()).toEqual({ value: { grants: ['a'.repeat(22)] }, changeSeq: 42 });
  expect(select).toHaveBeenCalledWith({ multiple: true });
  expect(deps.paths.grant).toHaveBeenCalledWith(
    [{ path, kind: 'file', identity: exactDropIdentity(lstatSync(path, { bigint: true })) }],
    client.clientId,
  );
  await app.pickGrants({ kind: 'directory' }, client);
  expect(deps.paths.grant).toHaveBeenLastCalledWith(
    [expect.objectContaining({ path: dir.path, kind: 'directory' })],
    client.clientId,
  );
  select.mockReturnValueOnce({ paths: [] });
  expect(await pick()).toEqual({ value: { grants: [] }, changeSeq: 42 });
  select.mockReturnValueOnce({ paths: [path, dir.path] });
  await expect(pick()).rejects.toMatchObject({ code: 'path.grant_invalid' });
  deps.allowed.mockReturnValueOnce(false);
  await expect(pick()).rejects.toMatchObject({ code: 'path.grant_invalid' });
  expect(deps.paths.grant).toHaveBeenCalledTimes(2);
});
it('L03 §5.8: replacing the port during a native dialog never grants to the next client', async ({
  onTestFinished,
}) => {
  const dir = tempDir();
  onTestFinished(dir.cleanup);
  const { deps, picker, recordClient } = setup();
  const host = fakeHostBridge({
    'os.pickFolder': () => {
      recordClient('disconnected', client);
      recordClient('connected', client);
      return { path: dir.path };
    },
  });
  recordClient('connected', client);
  await expect(
    picker(host, () => 0).pickGrants({ kind: 'directory' }, client),
  ).rejects.toMatchObject({ code: 'path.grant_invalid' });
  expect(deps.paths.grant).not.toHaveBeenCalled();
});
