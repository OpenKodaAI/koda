import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { ElectronApplication, Page } from '@playwright/test';
import { seedCachedPng } from '../../src/core/media/testing';

/** Offline bytes only. A warm cache still needs the Core's permission on every proxy request. */
export async function prepareImage(page: Page, dataDir: string) {
  const fixture = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 3;
    canvas.height = 2;
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((value) => (value ? resolve(value) : reject(new Error('missing PNG'))));
    });
    const image = new Image();
    image.src = URL.createObjectURL(blob);
    try {
      await image.decode();
      return { width: image.naturalWidth, bytes: [...new Uint8Array(await blob.arrayBuffer())] };
    } finally {
      URL.revokeObjectURL(image.src);
    }
  });

  const host = 'images.example.invalid';
  const remote = 'https://' + host + '/sample.png';
  seedCachedPng(dataDir, remote, Uint8Array.from(fixture.bytes), Date.now());
  return { host, remote, width: fixture.width, byteLength: fixture.bytes.length };
}

/** Count completed proxy requests without retaining any URL or token or replacing the egress guard. */
export async function observeImages(app: ElectronApplication) {
  await app.evaluate(({ session }) => {
    const state = globalThis as { kodaImageRequests?: number };
    state.kodaImageRequests = 0;
    session.defaultSession.webRequest.onCompleted(({ url }) => {
      if (url.startsWith('koda-img://proxy/'))
        state.kodaImageRequests = (state.kodaImageRequests ?? 0) + 1;
    });
  });
  return () => app.evaluate(() => (globalThis as { kodaImageRequests?: number }).kodaImageRequests);
}

/** Only after the disposable desktop and Core exit. Simulate a prior untrusted tool read offline. */
export function seedTaintedSession(dataDir: string, sessionId: string) {
  const db = new Database(join(dataDir, 'koda.db'), { fileMustExist: true });
  try {
    db.prepare(
      `insert into session_taint (session_id, state, exposed_at, tainted_at, sources)
       values (?, 'tainted', 0, 0, '["read_file"]')`,
    ).run(sessionId);
  } finally {
    db.close();
  }
}
