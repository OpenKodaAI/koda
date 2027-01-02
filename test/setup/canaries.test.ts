import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, writeFileSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { describe, expect, it, onTestFinished } from 'vitest';
import { tempDir } from '../../src/core/kernel/testing';
import { writeZip } from '../../src/core/storage/zip-write';
import { assertCanaryFree, makeCanary } from '../canaries';

describe('L28 I2: synthetic secrets in a scenario', () => {
  it('generates independent 120-bit markers', () => {
    const marker = makeCanary();
    expect(marker).toMatch(/^KODA-CANARY-[A-Z2-7]{24}$/);
    expect(makeCanary()).not.toBe(marker);
  });

  it('finds raw, UTF-16, three base64 alignments and a digest without echoing the marker', async () => {
    const marker = makeCanary();
    const markers = [marker];
    const variants = [
      marker,
      Buffer.from(marker, 'utf16le'),
      createHash('sha256').update(marker).digest('hex'),
      ...['', 'a', 'ab'].map((prefix) => Buffer.from(prefix + marker + 'tail').toString('base64')),
    ];
    for (const payload of variants) {
      await expect(assertCanaryFree({ markers, payloads: [payload] })).rejects.toThrow(
        /^L28 I2: synthetic marker in payload$/,
      );
    }
    await assertCanaryFree({ markers, payloads: [{ ref: 'secret://synthetic' }] });
  });

  it('allows only the exact authentication value in the fake provider, including native key headers', async () => {
    const key = makeCanary();
    const marker = makeCanary();
    const check = (headers: Record<string, string>, body = '', path = '/') =>
      assertCanaryFree({
        markers: [marker],
        providerKeys: [key],
        requests: [{ method: 'POST', headers, body, path }],
      });
    for (const name of ['authorization', 'x-api-key', 'x-goog-api-key']) {
      const auth = name === 'authorization' ? 'Bearer ' + key : key;
      await check({ [name]: auth });
      await expect(check({ [name]: auth + ' extra' })).rejects.toThrow(/request/);
      await expect(check({ [name]: auth }, JSON.stringify({ prompt: key }))).rejects.toThrow(
        /request/,
      );
    }
    await expect(check({ 'x-other': key })).rejects.toThrow(/request/);
    await expect(check({ authorization: 'Bearer ' + marker })).rejects.toThrow(/request/);
    await expect(check({}, '', '/' + marker)).rejects.toThrow(/request/);
  });

  it('finds planted child dumps, Git metadata, host process captures, logs and ZIP exports', async () => {
    const dir = tempDir();
    onTestFinished(dir.cleanup);
    const marker = makeCanary();
    for (const folder of ['child-dump', '.git', 'ssh', 'logs', 'blobs', 'crash']) {
      const root = join(dir.path, folder);
      mkdirSync(root);
      writeFileSync(join(root, folder === '.git' ? 'config' : 'output'), marker);
      await expect(assertCanaryFree({ markers: [marker], roots: [root] })).rejects.toThrow(/file/);
    }
    const zip = join(dir.path, 'export.koda.zip');
    await writeZip(zip, [{ name: 'diagnostic', bytes: Buffer.from(marker) }]);
    await expect(assertCanaryFree({ markers: [marker], roots: [zip] })).rejects.toThrow(/file/);
  });

  it('leaves out only the folder that a scenario names as memory, and says which file it is', async () => {
    const dir = tempDir();
    onTestFinished(dir.cleanup);
    const marker = makeCanary();
    const scan = (memory: string[]) =>
      assertCanaryFree({ markers: [marker], roots: [dir.path], memory });
    mkdirSync(join(dir.path, 'Crashpad'));
    writeFileSync(join(dir.path, 'Crashpad', 'a.dmp'), marker);
    await scan(['Crashpad']);
    await expect(scan([])).rejects.toThrow(/^L28 I2: synthetic marker in file Crashpad\/a\.dmp$/);
    mkdirSync(join(dir.path, 'crash'));
    writeFileSync(join(dir.path, 'crash', 'state.json'), marker);
    await expect(scan(['Crashpad'])).rejects.toThrow(/in file crash\/state\.json$/);
  });

  // On Windows a lock of SQLite keeps everybody from the bytes under it, the same process too.
  it('reads a file that another thread has locked when that one lets it go', async () => {
    const dir = tempDir();
    onTestFinished(dir.cleanup);
    const marker = makeCanary();
    const db = new Database(join(dir.path, 'other.db'));
    db.pragma('journal_mode = WAL');
    db.exec('create table notes (text text) strict');
    const writer = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads');
       const db = new (require(workerData.sqlite))(workerData.path);
       db.exec('begin immediate');
       parentPort.postMessage('locked');
       setTimeout(() => { db.exec('commit'); db.close(); }, 500);`,
      {
        eval: true,
        workerData: {
          sqlite: createRequire(import.meta.url).resolve('better-sqlite3'),
          path: join(dir.path, 'other.db'),
        },
      },
    );
    const ended = once(writer, 'exit');
    await once(writer, 'message');
    await assertCanaryFree({ markers: [marker], roots: [dir.path] });
    await ended;
    db.close();
  });

  it('checks TEXT and BLOB contents across SQLite overflow pages and file chunk boundaries', async () => {
    const dir = tempDir();
    onTestFinished(dir.cleanup);
    const marker = makeCanary();
    const root = join(dir.path, 'koda.db');
    const db = new Database(root);
    db.exec('CREATE TABLE probes(value TEXT, raw BLOB) STRICT');
    const insert = db.prepare('INSERT INTO probes VALUES (?, ?)');
    try {
      for (const binary of [false, true]) {
        const large = 'a'.repeat(8192) + marker;
        insert.run(binary ? null : large, binary ? Buffer.from(large) : null);
        await expect(assertCanaryFree({ markers: [marker], roots: [root] })).rejects.toThrow(
          /database/,
        );
        db.exec('DELETE FROM probes');
      }
    } finally {
      db.close();
    }
    const log = join(dir.path, 'child');
    writeFileSync(log, 'x'.repeat(65530) + marker);
    await expect(assertCanaryFree({ markers: [marker], roots: [log] })).rejects.toThrow(/file/);
  });

  it.skipIf(process.platform === 'win32')(
    'never follows links out of a disposable root',
    async () => {
      const dir = tempDir();
      onTestFinished(dir.cleanup);
      const marker = makeCanary();
      const root = join(dir.path, 'home');
      mkdirSync(root);
      writeFileSync(join(dir.path, 'elsewhere'), marker);
      symlinkSync('../elsewhere', join(root, 'link'));
      await assertCanaryFree({ markers: [marker], roots: [root] });
    },
  );
});
