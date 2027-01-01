import type { Download } from 'playwright-core';
import * as z from 'zod';
import { KodaError } from '../../kernel';
import { ACTION_MS, DOWNLOAD_MS, within } from './limits';
import type { Env } from './operation';
import type { Performing } from './plan';

const tooLarge = (limit: number) =>
  new KodaError('browser.download_too_large', {
    detail: `The file has more than ${String(limit)} bytes. Nothing was saved.`,
  });

const Progress = z.object({ receivedBytes: z.number(), totalBytes: z.number() });

/** The bytes of a download that stops as soon as it is over the limit. No file stays behind. */
export async function receive(
  env: Env,
  run: Performing,
  pageId: string,
  begin: () => Promise<void>,
  accept: (download: Download) => Promise<boolean>,
): Promise<{
  download: Download;
  bytes: Uint8Array;
}> {
  const { runId } = run.ctx;
  const signal = AbortSignal.any([run.ctx.signal, run.step.signal]);
  const limit = env.maxFileBytes;
  const cdp = await env.pages.cdp(runId, pageId);
  let over = false;
  let download: Download | undefined;
  const stop = () => void download?.cancel().catch(() => undefined);
  const progress = (event: unknown) => {
    const { data } = Progress.safeParse(event);
    if (!data || (data.receivedBytes <= limit && data.totalBytes <= limit)) return;
    over = true;
    stop();
  };
  cdp.on('Page.downloadProgress', progress);
  signal.addEventListener('abort', stop, { once: true });
  try {
    await cdp.send('Page.enable');
    download = await env.pages.takeDownload(runId, pageId, begin, {
      timeoutMs: ACTION_MS,
      signal,
      accept,
    });
    const from = download;
    if (over) stop();
    return await within(env.clock, DOWNLOAD_MS, [signal], async () => {
      if ((await from.failure()) !== null)
        throw over ? tooLarge(limit) : new KodaError('browser.download_failed');
      const parts: Buffer[] = [];
      let size = 0;
      for await (const part of await from.createReadStream()) {
        size += (part as Buffer).length;
        if (size > limit) throw tooLarge(limit);
        parts.push(part as Buffer);
      }
      return { download: from, bytes: Buffer.concat(parts) };
    });
  } finally {
    stop();
    void download?.delete().catch(() => undefined);
    cdp.off('Page.downloadProgress', progress);
    signal.removeEventListener('abort', stop);
  }
}
