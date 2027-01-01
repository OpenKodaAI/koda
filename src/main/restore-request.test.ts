import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RESTORE_REQUEST_FILE, RestoreRequestSchema } from '@koda/contracts/restore-request';
import { mainStrings } from './strings';
import { writeRestoreRequest } from './restore-request';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('writeRestoreRequest (L01 §4.1, §6)', () => {
  it('L02 AC 34: the native dialog warns that permissions will have to be granted again', () => {
    const detail = 'storage.confirm.restore.detail';
    expect(mainStrings('en').t(detail)).toMatch(/grant .*permissions again/i);
    expect(mainStrings('pt-BR').t(detail)).toMatch(/conceder .*permissões novamente/i);
  });

  it('L02 AC 38: the confirmation says how many devices have to be paired again', () => {
    const key = 'remote.restore_revokes';
    const [en, pt] = [mainStrings('en'), mainStrings('pt-BR')];
    expect(en.t(key, { count: 1 })).toMatch(/permissions again.* 1 device will have to be paired/i);
    expect(en.t(key, { count: 3 })).toMatch(/ 3 devices will have to be paired again\.$/);
    expect(pt.t(key, { count: 1 })).toMatch(/novamente.* 1 dispositivo precisará ser pareado/);
    expect(pt.t(key, { count: 3 })).toMatch(/ 3 dispositivos precisarão ser pareados novamente\.$/);
    expect(en.t('no.such.key', { count: 1 })).toBe('no.such.key');
  });

  it('leaves a request the Core accepts, with no temp file behind', () => {
    const dir = mkdtempSync(join(tmpdir(), 'koda-restore-'));
    dirs.push(dir);
    writeRestoreRequest(dir, new Date(Date.UTC(2026, 11, 11, 10)));
    const file = join(dir, RESTORE_REQUEST_FILE);
    const parsed = RestoreRequestSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    expect(parsed.success && parsed.data).toEqual({
      op: 'restore-latest',
      requestedAt: '2026-12-11T10:00:00.000Z',
    });
    expect(existsSync(`${file}.tmp`)).toBe(false);
  });
});
